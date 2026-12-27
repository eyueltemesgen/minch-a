/**
 * R2 client tests.
 *
 * The signing algorithm is checked against AWS's published SigV4 test vector
 * (`get-vanilla`), so a regression in canonicalisation fails here rather than
 * in production. A local fake S3 server then verifies the wire format:
 * headers, URL shape, and that the signature covers the actual request.
 *
 * Run: npm test --workspace @minch/backend
 */

import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import {
  R2Error,
  R2KeyError,
  buildCanonicalRequest,
  createR2PresignedGetUrl,
  deleteR2Object,
  describeR2,
  encodeRfc3986,
  getR2Object,
  listR2Objects,
  pathFor,
  putR2Object,
  sanitizeR2Key,
  sha256Hex,
  signRequest,
} from "../src/lib/r2-storage.ts";

// AWS documentation vector: "Example: Signature calculation for GET vanilla".
const AWS_VECTOR = {
  accessKeyId: "AKIDEXAMPLE",
  secretAccessKey: "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY",
  amzDate: "20150830T123600Z",
  region: "us-east-1",
  service: "service",
  expectedSignature: "5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31",
};

test("signRequest reproduces the AWS SigV4 get-vanilla signature", () => {
  const result = signRequest({
    method: "GET",
    canonicalUri: "/",
    headers: { host: "example.amazonaws.com", "x-amz-date": AWS_VECTOR.amzDate },
    payloadHash: sha256Hex(""),
    credentials: {
      accessKeyId: AWS_VECTOR.accessKeyId,
      secretAccessKey: AWS_VECTOR.secretAccessKey,
      region: AWS_VECTOR.region,
      service: AWS_VECTOR.service,
    },
    amzDate: AWS_VECTOR.amzDate,
  });

  assert.equal(result.signature, AWS_VECTOR.expectedSignature);
  assert.equal(result.signedHeaders, "host;x-amz-date");
  assert.equal(
    result.canonicalRequest,
    [
      "GET",
      "/",
      "",
      "host:example.amazonaws.com",
      `x-amz-date:${AWS_VECTOR.amzDate}`,
      "",
      "host;x-amz-date",
      sha256Hex(""),
    ].join("\n"),
  );
  assert.match(
    result.authorization,
    /^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\/20150830\/us-east-1\/service\/aws4_request, SignedHeaders=host;x-amz-date, Signature=[0-9a-f]{64}$/,
  );
});

test("signRequest changes when the payload changes", () => {
  const base = {
    method: "PUT",
    canonicalUri: "/bucket/packs/a.jsonl.gz",
    headers: { host: "example.r2.cloudflarestorage.com", "x-amz-date": AWS_VECTOR.amzDate },
    credentials: { accessKeyId: "AK", secretAccessKey: "SK" },
    amzDate: AWS_VECTOR.amzDate,
  };
  const first = signRequest({ ...base, payloadHash: sha256Hex("one") });
  const second = signRequest({ ...base, payloadHash: sha256Hex("two") });
  assert.notEqual(first.signature, second.signature);
});

test("sanitizeR2Key rejects traversal and hostile keys", () => {
  const rejected = [
    "",
    "   ",
    "/packs/a.jsonl",
    "packs/a.jsonl/",
    "packs/../../etc/passwd",
    "..",
    "packs/./a.jsonl",
    "packs//a.jsonl",
    "packs\\a.jsonl",
    "packs/a.jsonl\n",
    "packs/a b.jsonl",
    "packs/ምንጭ.jsonl",
    "x".repeat(600),
  ];
  for (const key of rejected) {
    assert.throws(
      () => sanitizeR2Key(key),
      R2KeyError,
      `expected rejection for ${JSON.stringify(key)}`,
    );
  }
  assert.throws(() => sanitizeR2Key(undefined), R2KeyError);
  assert.throws(() => sanitizeR2Key({ key: "packs/a" }), R2KeyError);
});

test("sanitizeR2Key accepts normal pack keys", () => {
  assert.equal(sanitizeR2Key("packs/manifest.json"), "packs/manifest.json");
  assert.equal(sanitizeR2Key(" packs/amharic-1.jsonl.gz "), "packs/amharic-1.jsonl.gz");
  assert.equal(sanitizeR2Key("packs/2024_01.entries.json"), "packs/2024_01.entries.json");
});

test("pathFor encodes each key segment but keeps separators", () => {
  assert.equal(pathFor("minch", "packs/manifest.json"), "/minch/packs/manifest.json");
  assert.equal(encodeRfc3986("a b/c"), "a%20b%2Fc");
});

test("createR2PresignedGetUrl builds a valid presigned URL", () => {
  withR2Env();
  const now = new Date("2024-01-15T10:30:00Z");
  const url = new URL(createR2PresignedGetUrl("packs/manifest.json", 3600, now));

  assert.equal(url.searchParams.get("X-Amz-Algorithm"), "AWS4-HMAC-SHA256");
  assert.equal(url.searchParams.get("X-Amz-Expires"), "3600");
  assert.equal(url.searchParams.get("X-Amz-SignedHeaders"), "host");
  assert.equal(url.searchParams.get("X-Amz-Date"), "20240115T103000Z");
  assert.equal(
    url.searchParams.get("X-Amz-Credential"),
    "test-key/20240115/auto/s3/aws4_request",
  );
  assert.match(url.searchParams.get("X-Amz-Signature") ?? "", /^[0-9a-f]{64}$/);
  assert.equal(url.pathname, "/test-bucket/packs/manifest.json");

  const other = new URL(createR2PresignedGetUrl("packs/other.jsonl.gz", 3600, now));
  assert.notEqual(
    other.searchParams.get("X-Amz-Signature"),
    url.searchParams.get("X-Amz-Signature"),
  );
});

test("createR2PresignedGetUrl clamps expiry to the S3 maximum", () => {
  withR2Env();
  const url = new URL(createR2PresignedGetUrl("packs/manifest.json", 10_000_000));
  assert.equal(url.searchParams.get("X-Amz-Expires"), "604800");
  const shortUrl = new URL(createR2PresignedGetUrl("packs/manifest.json", 0));
  assert.equal(shortUrl.searchParams.get("X-Amz-Expires"), "1");
});

test("describeR2 hides secrets and reports configuration", () => {
  withR2Env();
  const description = describeR2();
  assert.equal(description.configured, true);
  assert.equal(description.bucket, "test-bucket");
  assert.equal(JSON.stringify(description).includes("test-secret"), false);

  delete process.env.R2_ACCOUNT_ID;
  assert.deepEqual(describeR2(), { configured: false });
});

// --------------------------------------------------------------------------- //
// Fake S3 server
// --------------------------------------------------------------------------- //
interface FakeS3 {
  server: Server;
  baseUrl: string;
  requests: { method: string; url: string; signature: string; signedHeaders: string }[];
  signatureMismatches: string[];
  objects: Map<string, { body: Buffer; contentType: string }>;
  close: () => Promise<void>;
}

function startFakeS3(): Promise<FakeS3> {
  const objects = new Map<string, { body: Buffer; contentType: string }>();
  const requests: FakeS3["requests"] = [];
  const signatureMismatches: string[] = [];

  const server = createServer((req: IncomingMessage, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const body = Buffer.concat(chunks);
      const [rawPath = "/", rawQuery = ""] = (req.url ?? "/").split("?");
      const authorization = String(req.headers.authorization ?? "");
      const signedHeaders = /SignedHeaders=([^,]+)/.exec(authorization)?.[1] ?? "";
      const signature = /Signature=([0-9a-f]{64})/.exec(authorization)?.[1] ?? "";
      requests.push({ method: req.method ?? "", url: req.url ?? "", signature, signedHeaders });

      // Independently rebuild the canonical request from what actually arrived.
      const canonicalQuery = rawQuery
        ? rawQuery
            .split("&")
            .sort((a, b) => (a.split("=")[0] ?? "").localeCompare(b.split("=")[0] ?? ""))
            .join("&")
        : "";
      const headerMap: Record<string, string> = {};
      for (const name of signedHeaders.split(";").filter(Boolean)) {
        headerMap[name] = String(req.headers[name] ?? "");
      }
      if (signature) {
        const expected = signRequest({
          method: req.method ?? "GET",
          canonicalUri: rawPath,
          canonicalQuery,
          headers: headerMap,
          payloadHash: String(req.headers["x-amz-content-sha256"] ?? ""),
          credentials: { accessKeyId: "test-key", secretAccessKey: "test-secret" },
          amzDate: String(req.headers["x-amz-date"] ?? ""),
        }).signature;
        if (expected !== signature) {
          signatureMismatches.push(`${req.method} ${req.url}`);
        }
      }

      const key = decodeURIComponent(rawPath.replace(/^\/test-bucket\/?/, ""));
      const isList = (req.url ?? "").includes("list-type=2");

      if (isList) {
        const contents = Array.from(objects.entries())
          .map(
            ([name, value]) =>
              `<Contents><Key>${name}</Key><Size>${value.body.byteLength}</Size>` +
              `<ETag>&quot;etag-${value.body.byteLength}&quot;</ETag>` +
              `<LastModified>2024-01-15T10:30:00.000Z</LastModified></Contents>`,
          )
          .join("");
        res.writeHead(200, { "content-type": "application/xml" });
        res.end(
          `<?xml version="1.0"?><ListBucketResult>${contents}` +
            `<IsTruncated>false</IsTruncated></ListBucketResult>`,
        );
        return;
      }

      if (req.method === "PUT") {
        objects.set(key, {
          body,
          contentType: String(req.headers["content-type"] ?? "application/octet-stream"),
        });
        res.writeHead(200, { etag: `"etag-${body.byteLength}"` });
        res.end();
        return;
      }
      if (req.method === "DELETE") {
        objects.delete(key);
        res.writeHead(204);
        res.end();
        return;
      }
      const stored = objects.get(key);
      if (!stored) {
        res.writeHead(404, { "content-type": "application/xml" });
        res.end('<?xml version="1.0"?><Error><Code>NoSuchKey</Code></Error>');
        return;
      }
      res.writeHead(200, {
        "content-type": stored.contentType,
        etag: `"etag-${stored.body.byteLength}"`,
      });
      res.end(stored.body);
    });
  });

  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      resolve({
        server,
        baseUrl: `http://127.0.0.1:${port}`,
        requests,
        signatureMismatches,
        objects,
        close: () =>
          new Promise<void>((done) => {
            server.close(() => done());
          }),
      });
    });
  });
}

function withR2Env(endpoint?: string): void {
  process.env.R2_ACCOUNT_ID = "test-account";
  process.env.R2_ACCESS_KEY_ID = "test-key";
  process.env.R2_SECRET_ACCESS_KEY = "test-secret";
  process.env.R2_BUCKET = "test-bucket";
  if (endpoint) {
    process.env.R2_ENDPOINT = endpoint;
  } else {
    delete process.env.R2_ENDPOINT;
  }
  delete process.env.R2_PUBLIC_BASE_URL;
}

test("round-trips objects through a fake S3 endpoint with valid signatures", async () => {
  const fake = await startFakeS3();
  withR2Env(fake.baseUrl);
  try {
    const payload = Buffer.from('{"id":"a","content":"ሰላም"}\n', "utf8");
    const put = await putR2Object("packs/amharic-1.jsonl.gz", payload, "application/gzip");
    assert.equal(put.size, payload.byteLength);
    assert.equal(put.etag, `"etag-${payload.byteLength}"`);

    const fetched = await getR2Object("packs/amharic-1.jsonl.gz");
    assert.ok(fetched);
    assert.equal(fetched.body.toString("utf8"), payload.toString("utf8"));
    assert.equal(fetched.contentType, "application/gzip");

    const listed = await listR2Objects("packs");
    assert.deepEqual(
      listed.map((entry) => entry.key),
      ["packs/amharic-1.jsonl.gz"],
    );
    assert.equal(listed[0]?.size, payload.byteLength);

    const missing = await getR2Object("packs/absent.jsonl.gz");
    assert.equal(missing, null);

    await deleteR2Object("packs/amharic-1.jsonl.gz");
    assert.equal(await getR2Object("packs/amharic-1.jsonl.gz"), null);

    assert.deepEqual(fake.signatureMismatches, [], "every request signature must verify");
    assert.ok(fake.requests.length >= 5);
    assert.ok(
      fake.requests.every((request) => request.signedHeaders.includes("host")),
      "host must always be signed",
    );
    assert.ok(
      fake.requests.every((request) => request.signedHeaders.includes("x-amz-content-sha256")),
      "payload hash must always be signed",
    );
  } finally {
    await fake.close();
  }
});

test("a tampered signature is detected by the fake verifier", async () => {
  const fake = await startFakeS3();
  withR2Env(fake.baseUrl);
  try {
    // Wrong secret: the client signs with a key the server does not know.
    process.env.R2_SECRET_ACCESS_KEY = "not-the-secret";
    await putR2Object("packs/x.jsonl.gz", Buffer.from("x"));
    assert.equal(fake.signatureMismatches.length, 1);
  } finally {
    await fake.close();
  }
});

test("getR2Object surfaces configuration and transport failures", async () => {
  process.env.R2_ACCOUNT_ID = "";
  withR2Env();
  process.env.R2_ACCOUNT_ID = "";
  await assert.rejects(() => getR2Object("packs/manifest.json"), R2Error);
});

test("buildCanonicalRequest sorts and trims signed headers", () => {
  const { canonicalRequest, signedHeaders } = buildCanonicalRequest({
    method: "get",
    canonicalUri: "/b/k",
    canonicalQuery: "a=1&b=2",
    headers: { Host: "h.example", "X-Amz-Date": "  20240115T103000Z  " },
    payloadHash: "hash",
  });
  assert.equal(signedHeaders, "host;x-amz-date");
  assert.equal(
    canonicalRequest,
    [
      "GET",
      "/b/k",
      "a=1&b=2",
      "host:h.example",
      "x-amz-date:20240115T103000Z",
      "",
      "host;x-amz-date",
      "hash",
    ].join("\n"),
  );
});
