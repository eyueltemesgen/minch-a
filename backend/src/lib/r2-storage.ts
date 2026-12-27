/**
 * Cloudflare R2 (S3-compatible) client built on Node's crypto — no SDK.
 *
 * Requests are signed with AWS Signature Version 4 (AWS4-HMAC-SHA256) against
 * `https://<account>.r2.cloudflarestorage.com/<bucket>`, region `auto`, service
 * `s3`. Path-style addressing is used because R2 does not support virtual-host
 * style buckets on the storage endpoint.
 *
 * Secrets stay in this process: nothing here is ever shipped to the Android
 * client, which only receives manifest and pack URLs.
 */

import { createHash, createHmac, randomUUID } from "node:crypto";

export const R2_REGION = "auto";
export const R2_SERVICE = "s3";
export const MANIFEST_KEY = "packs/manifest.json";
export const PACK_PREFIX = "packs/";

export interface R2Config {
  accountId: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucket: string;
  publicBaseUrl: string;
  /** Overrides the Cloudflare endpoint; used by tests and S3-compatible mirrors. */
  endpoint: string;
}

export interface R2Credentials {
  accessKeyId: string;
  secretAccessKey: string;
  region?: string;
  service?: string;
}

export interface R2ObjectBody {
  body: Buffer;
  contentType: string;
  etag: string;
  contentLength: number;
  lastModified?: string;
}

export interface R2ListedObject {
  key: string;
  size: number;
  etag: string;
  lastModified?: string;
}

export class R2Error extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "R2Error";
    this.status = status;
  }
}

export class R2KeyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "R2KeyError";
  }
}

function envValue(source: NodeJS.ProcessEnv, name: string): string {
  return (source[name] ?? "").trim();
}

/** Returns null when the bucket is not fully configured, so callers can degrade. */
export function readR2Config(source: NodeJS.ProcessEnv = process.env): R2Config | null {
  const accountId = envValue(source, "R2_ACCOUNT_ID");
  const accessKeyId = envValue(source, "R2_ACCESS_KEY_ID");
  const secretAccessKey = envValue(source, "R2_SECRET_ACCESS_KEY");
  const bucket = envValue(source, "R2_BUCKET");
  if (!accountId || !accessKeyId || !secretAccessKey || !bucket) {
    return null;
  }
  return {
    accountId,
    accessKeyId,
    secretAccessKey,
    bucket,
    publicBaseUrl: envValue(source, "R2_PUBLIC_BASE_URL").replace(/\/+$/, ""),
    endpoint: envValue(source, "R2_ENDPOINT") || `https://${accountId}.r2.cloudflarestorage.com`,
  };
}

export function r2Configured(source: NodeJS.ProcessEnv = process.env): boolean {
  return readR2Config(source) !== null;
}

function requireConfig(): R2Config {
  const config = readR2Config();
  if (!config) {
    throw new R2Error(
      "R2 is not configured. Set R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY and R2_BUCKET.",
      503,
    );
  }
  return config;
}

const KEY_SEGMENT = /^[A-Za-z0-9._-]+$/;

/**
 * Rejects traversal, absolute paths, control characters and anything that is
 * not a plain object key. Everything reaching R2 or a URL goes through here.
 */
export function sanitizeR2Key(raw: unknown): string {
  if (typeof raw !== "string") {
    throw new R2KeyError("Object key must be a string");
  }
  // Control characters are rejected before trimming: a trailing "\n" must fail
  // loudly rather than be normalised into a valid key.
  if (/[\u0000-\u001f\u007f]/.test(raw)) {
    throw new R2KeyError("Object key must not contain control characters");
  }
  const key = raw.trim();
  if (!key) {
    throw new R2KeyError("Object key is empty");
  }
  if (key.length > 512) {
    throw new R2KeyError("Object key is too long");
  }
  if (key.startsWith("/") || key.endsWith("/")) {
    throw new R2KeyError("Object key must not start or end with a slash");
  }
  if (key.includes("\\")) {
    throw new R2KeyError("Object key must not contain backslashes");
  }
  const segments = key.split("/");
  for (const segment of segments) {
    if (segment === "" || segment === "." || segment === "..") {
      throw new R2KeyError("Object key must not contain empty or relative path segments");
    }
    if (!KEY_SEGMENT.test(segment)) {
      throw new R2KeyError(
        "Object key segments may only contain letters, digits, dot, dash and underscore",
      );
    }
  }
  return key;
}

/** RFC 3986 encoding as required by SigV4 (encode everything but unreserved). */
export function encodeRfc3986(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

export function sha256Hex(payload: string | Buffer): string {
  return createHash("sha256").update(payload).digest("hex");
}

export function hmac(key: Buffer | string, data: string): Buffer {
  return createHmac("sha256", key).update(data, "utf8").digest();
}

/** `20240115T103000Z` */
export function amzDate(now: Date = new Date()): string {
  return `${now.toISOString().replace(/[-:]/g, "").split(".")[0]}Z`;
}

export function shortDate(zulu: string): string {
  return zulu.slice(0, 8);
}

export function pathFor(bucket: string, key: string): string {
  const encodedKey = key
    .split("/")
    .map((segment) => encodeRfc3986(segment))
    .join("/");
  return `/${encodeRfc3986(bucket)}/${encodedKey}`;
}

export interface CanonicalRequestInput {
  method: string;
  canonicalUri: string;
  canonicalQuery: string;
  headers: Record<string, string>;
  signedHeaders?: string[];
  payloadHash: string;
}

export function buildCanonicalRequest(input: CanonicalRequestInput): {
  canonicalRequest: string;
  signedHeaders: string;
} {
  const names = (input.signedHeaders ?? Object.keys(input.headers))
    .map((name) => name.toLowerCase())
    .sort();
  const canonicalHeaders = names
    .map((name) => {
      const value = input.headers[name] ?? findHeader(input.headers, name) ?? "";
      return `${name}:${value.trim().replace(/\s+/g, " ")}\n`;
    })
    .join("");
  const signedHeaders = names.join(";");
  const canonicalRequest = [
    input.method.toUpperCase(),
    input.canonicalUri,
    input.canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    input.payloadHash,
  ].join("\n");
  return { canonicalRequest, signedHeaders };
}

function findHeader(headers: Record<string, string>, name: string): string | undefined {
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === name) {
      return value;
    }
  }
  return undefined;
}

export function buildStringToSign(amz: string, scope: string, canonicalRequest: string): string {
  return ["AWS4-HMAC-SHA256", amz, scope, sha256Hex(canonicalRequest)].join("\n");
}

export function signingKey(
  secretAccessKey: string,
  date: string,
  region: string,
  service: string,
): Buffer {
  const kDate = hmac(`AWS4${secretAccessKey}`, date);
  const kRegion = hmac(kDate, region);
  const kService = hmac(kRegion, service);
  return hmac(kService, "aws4_request");
}

export function credentialScope(date: string, region: string, service: string): string {
  return `${date}/${region}/${service}/aws4_request`;
}

export interface SignRequestInput {
  method: string;
  canonicalUri: string;
  canonicalQuery?: string;
  headers: Record<string, string>;
  payloadHash: string;
  credentials: R2Credentials;
  amzDate: string;
}

export interface SignRequestResult {
  authorization: string;
  canonicalRequest: string;
  stringToSign: string;
  signature: string;
  signedHeaders: string;
}

/** Header-based SigV4 signing. Pure, so it can be tested against AWS vectors. */
export function signRequest(input: SignRequestInput): SignRequestResult {
  const region = input.credentials.region ?? R2_REGION;
  const service = input.credentials.service ?? R2_SERVICE;
  const date = shortDate(input.amzDate);
  const scope = credentialScope(date, region, service);
  const { canonicalRequest, signedHeaders } = buildCanonicalRequest({
    method: input.method,
    canonicalUri: input.canonicalUri,
    canonicalQuery: input.canonicalQuery ?? "",
    headers: input.headers,
    payloadHash: input.payloadHash,
  });
  const stringToSign = buildStringToSign(input.amzDate, scope, canonicalRequest);
  const signature = createHmac(
    "sha256",
    signingKey(input.credentials.secretAccessKey, date, region, service),
  )
    .update(stringToSign, "utf8")
    .digest("hex");
  const authorization =
    `AWS4-HMAC-SHA256 Credential=${input.credentials.accessKeyId}/${scope}, ` +
    `SignedHeaders=${signedHeaders}, Signature=${signature}`;
  return { authorization, canonicalRequest, stringToSign, signature, signedHeaders };
}

function baseHeaders(host: string, amz: string, payloadHash: string): Record<string, string> {
  return {
    host,
    "x-amz-content-sha256": payloadHash,
    "x-amz-date": amz,
  };
}

interface SignedFetchResult {
  response: Response;
  url: string;
}

async function signedFetch(
  method: string,
  key: string,
  options: {
    body?: Buffer | string;
    contentType?: string;
    query?: Record<string, string>;
    payloadHash?: string;
  } = {},
): Promise<SignedFetchResult> {
  const config = requireConfig();
  const safeKey = key === "" ? "" : sanitizeR2Key(key);
  const canonicalUri = safeKey ? pathFor(config.bucket, safeKey) : `/${encodeRfc3986(config.bucket)}`;
  const host = new URL(config.endpoint).host;
  const amz = amzDate();
  const payload = options.body ?? "";
  const payloadHash = options.payloadHash ?? sha256Hex(payload);

  const queryEntries = Object.entries(options.query ?? {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const canonicalQuery = queryEntries
    .map(([name, value]) => `${encodeRfc3986(name)}=${encodeRfc3986(value)}`)
    .join("&");

  const headers: Record<string, string> = baseHeaders(host, amz, payloadHash);
  if (options.contentType) {
    headers["content-type"] = options.contentType;
  }

  const signed = signRequest({
    method,
    canonicalUri,
    canonicalQuery,
    headers,
    payloadHash,
    credentials: {
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
    },
    amzDate: amz,
  });

  const url = `${config.endpoint}${canonicalUri}${canonicalQuery ? `?${canonicalQuery}` : ""}`;
  const requestHeaders: Record<string, string> = {
    ...headers,
    authorization: signed.authorization,
  };
  delete requestHeaders.host;

  const response = await fetch(url, {
    method,
    headers: requestHeaders,
    body: method === "GET" || method === "HEAD" ? undefined : (options.body as BodyInit | undefined),
  });
  return { response, url };
}

export async function getR2Object(rawKey: string): Promise<R2ObjectBody | null> {
  const key = sanitizeR2Key(rawKey);
  const { response } = await signedFetch("GET", key);
  if (response.status === 404) {
    return null;
  }
  if (!response.ok) {
    throw new R2Error(`R2 GET ${key} failed with ${response.status}`, response.status);
  }
  const buffer = Buffer.from(await response.arrayBuffer());
  return {
    body: buffer,
    contentType: response.headers.get("content-type") ?? "application/octet-stream",
    etag: response.headers.get("etag") ?? "",
    contentLength: buffer.byteLength,
    lastModified: response.headers.get("last-modified") ?? undefined,
  };
}

export interface PutResult {
  etag: string;
  size: number;
}

export async function putR2Object(
  rawKey: string,
  body: Buffer,
  contentType = "application/octet-stream",
): Promise<PutResult> {
  const key = sanitizeR2Key(rawKey);
  const { response } = await signedFetch("PUT", key, { body, contentType });
  if (!response.ok) {
    throw new R2Error(`R2 PUT ${key} failed with ${response.status}`, response.status);
  }
  return { etag: response.headers.get("etag") ?? "", size: body.byteLength };
}

export async function deleteR2Object(rawKey: string): Promise<void> {
  const key = sanitizeR2Key(rawKey);
  const { response } = await signedFetch("DELETE", key);
  if (!response.ok && response.status !== 404) {
    throw new R2Error(`R2 DELETE ${key} failed with ${response.status}`, response.status);
  }
}

function xmlTags(xml: string, tag: string): string[] {
  const matches = xml.matchAll(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, "g"));
  return Array.from(matches, (match) => match[1] ?? "");
}

function unescapeXml(value: string): string {
  return value
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

/** Lists every object under `prefix`, following continuation tokens. */
export async function listR2Objects(prefix = PACK_PREFIX): Promise<R2ListedObject[]> {
  const safePrefix = prefix === "" ? "" : sanitizeR2Key(prefix.replace(/\/+$/, ""));
  const objects: R2ListedObject[] = [];
  let token: string | undefined;

  for (let page = 0; page < 50; page += 1) {
    const query: Record<string, string> = { "list-type": "2" };
    if (safePrefix) {
      query.prefix = safePrefix;
    }
    if (token) {
      query["continuation-token"] = token;
    }
    const { response } = await signedFetch("GET", "", { query });
    if (!response.ok) {
      throw new R2Error(`R2 LIST failed with ${response.status}`, response.status);
    }
    const xml = await response.text();
    const contents = xmlTags(xml, "Contents");
    for (const block of contents) {
      const key = unescapeXml(xmlTags(block, "Key")[0] ?? "");
      if (!key) {
        continue;
      }
      objects.push({
        key,
        size: Number(xmlTags(block, "Size")[0] ?? "0"),
        etag: (xmlTags(block, "ETag")[0] ?? "").replace(/&quot;/g, "").replace(/"/g, ""),
        lastModified: xmlTags(block, "LastModified")[0],
      });
    }
    const truncated = (xmlTags(xml, "IsTruncated")[0] ?? "").trim() === "true";
    const next = xmlTags(xml, "NextContinuationToken")[0];
    if (!truncated || !next) {
      break;
    }
    token = unescapeXml(next);
  }
  return objects;
}

/**
 * Query-parameter SigV4 presign. Only useful when the bucket has no public
 * base URL; the default path is the CDN URL plus backend proxy.
 */
export function createR2PresignedGetUrl(
  rawKey: string,
  expiresInSeconds = 3600,
  now: Date = new Date(),
): string {
  const config = requireConfig();
  const key = sanitizeR2Key(rawKey);
  const host = new URL(config.endpoint).host;
  const canonicalUri = pathFor(config.bucket, key);
  const amz = amzDate(now);
  const date = shortDate(amz);
  const expires = Math.min(Math.max(Math.trunc(expiresInSeconds), 1), 604_800);
  const scope = credentialScope(date, R2_REGION, R2_SERVICE);

  const query: Record<string, string> = {
    "X-Amz-Algorithm": "AWS4-HMAC-SHA256",
    "X-Amz-Credential": `${config.accessKeyId}/${scope}`,
    "X-Amz-Date": amz,
    "X-Amz-Expires": String(expires),
    "X-Amz-SignedHeaders": "host",
  };
  const canonicalQuery = Object.keys(query)
    .sort()
    .map((name) => `${encodeRfc3986(name)}=${encodeRfc3986(query[name] as string)}`)
    .join("&");

  const { canonicalRequest } = buildCanonicalRequest({
    method: "GET",
    canonicalUri,
    canonicalQuery,
    headers: { host },
    signedHeaders: ["host"],
    payloadHash: "UNSIGNED-PAYLOAD",
  });
  const stringToSign = buildStringToSign(amz, scope, canonicalRequest);
  const signature = createHmac(
    "sha256",
    signingKey(config.secretAccessKey, date, R2_REGION, R2_SERVICE),
  )
    .update(stringToSign, "utf8")
    .digest("hex");

  return `${config.endpoint}${canonicalUri}?${canonicalQuery}&X-Amz-Signature=${signature}`;
}

/** Public CDN URL for a key, when a custom domain is configured. */
export function publicUrlFor(key: string): string | null {
  const config = readR2Config();
  if (!config?.publicBaseUrl) {
    return null;
  }
  const safeKey = sanitizeR2Key(key);
  return `${config.publicBaseUrl}/${safeKey.split("/").map(encodeRfc3986).join("/")}`;
}

export function describeR2(): Record<string, unknown> {
  const config = readR2Config();
  if (!config) {
    return { configured: false };
  }
  return {
    configured: true,
    accountId: config.accountId,
    bucket: config.bucket,
    endpoint: config.endpoint,
    publicBaseUrl: config.publicBaseUrl || null,
    hasPublicBaseUrl: Boolean(config.publicBaseUrl),
  };
}

/** Request id helper so log lines can be correlated with R2 access logs. */
export function newRequestId(): string {
  return randomUUID();
}
