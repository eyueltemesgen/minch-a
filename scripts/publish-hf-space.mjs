#!/usr/bin/env node
/**
 * Publishes `ml/serve/hf-space` as the `minch-inference` Hugging Face Space and
 * waits until it serves `/health` and `/v1/models`.
 *
 *   HF_TOKEN=hf_... node scripts/publish-hf-space.mjs
 *   HF_TOKEN=hf_... node scripts/publish-hf-space.mjs --name minch-inference --wait 900
 *
 * Uses only the documented REST API, so no `huggingface_hub` install is needed.
 * Creating the Space twice is harmless: the repo call is idempotent and the
 * commit simply adds a new revision.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const args = process.argv.slice(2);
const flag = (name, fallback = "") => {
  const index = args.indexOf(`--${name}`);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};

const TOKEN = process.env.HF_TOKEN || process.env.HUGGINGFACE_TOKEN || "";
const SPACE = flag("name", "minch-inference");
const DIR = flag("dir", "ml/serve/hf-space");
const WAIT_SECONDS = Number(flag("wait", "0")) || 0;

if (!TOKEN) {
  console.error(
    [
      "HF_TOKEN is not set.",
      "",
      "Create a token with write access at https://huggingface.co/settings/tokens,",
      "add it to the environment secrets as HF_TOKEN, then rerun:",
      "  node scripts/publish-hf-space.mjs --wait 900",
    ].join("\n"),
  );
  process.exit(1);
}

const API = "https://huggingface.co/api";
const auth = { Authorization: `Bearer ${TOKEN}` };

async function api(path, init = {}) {
  const response = await fetch(`${API}${path}`, {
    ...init,
    headers: { ...auth, ...(init.headers ?? {}) },
  });
  const text = await response.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { ok: response.ok, status: response.status, body };
}

function files(dir, found = []) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) files(path, found);
    else found.push(path);
  }
  return found;
}

async function main() {
  const who = await api("/whoami-v2");
  if (!who.ok) {
    console.error(`HF token rejected (${who.status}). Regenerate it with write scope.`);
    process.exit(1);
  }
  const owner = who.body?.name;
  if (!owner) {
    console.error("Could not read the account name from /whoami-v2.");
    process.exit(1);
  }
  const repoId = `${owner}/${SPACE}`;
  console.log(`publishing ${DIR} -> https://huggingface.co/spaces/${repoId}`);

  const created = await api("/repos/create", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ type: "space", name: SPACE, sdk: "docker", private: false, hardware: "cpu-basic" }),
  });
  if (created.ok) {
    console.log("space created (free CPU basic tier)");
  } else if (created.status === 409 || /already exist/i.test(JSON.stringify(created.body))) {
    console.log("space already exists; uploading a new revision");
  } else if (created.status === 402) {
    console.error(
      [
        "Hugging Face refused to create the Space:",
        "",
        "  Gradio and Docker Spaces on cpu-basic now require a paid plan",
        "  (PRO for personal accounts, Team/Enterprise for organizations).",
        "  Static Spaces remain free, but a static Space cannot run llama.cpp.",
        "",
        "Options:",
        "  1. Subscribe to PRO ($9/month) and rerun this script unchanged.",
        "  2. Run the same image on a free Docker host (docker run -p 7860:7860)",
        "     and point SELF_HOSTED_LLM_URL at it; start.sh downloads the model",
        "     when the image was built without build args.",
        "  3. Use the Kaggle T4 tunnel in ml/kaggle/serve_minch_kaggle.ipynb.",
      ].join("\n"),
    );
    process.exit(2);
  } else {
    console.error(`create failed (${created.status}):`, created.body);
    process.exit(1);
  }

  const header = {
    key: "header",
    value: { summary: "Deploy Minch inference (llama.cpp server)", description: "Self-hosted OpenAI-compatible inference for Minch AI." },
  };
  const lines = [JSON.stringify(header)];
  for (const path of files(DIR)) {
    const key = relative(DIR, path).split("\\").join("/");
    lines.push(
      JSON.stringify({
        key: "file",
        value: { path: key, content: readFileSync(path).toString("base64"), encoding: "base64" },
      }),
    );
    console.log(`  + ${key}`);
  }
  const commit = await fetch(`${API}/spaces/${repoId}/commit/main`, {
    method: "POST",
    headers: { ...auth, "Content-Type": "application/x-ndjson" },
    body: lines.join("\n") + "\n",
  });
  if (!commit.ok) {
    console.error(`commit failed (${commit.status}):`, (await commit.text()).slice(0, 400));
    process.exit(1);
  }
  console.log("commit accepted; the Space is building");

  const url = `https://${owner.toLowerCase()}-${SPACE}.hf.space`;
  console.log(`space URL: ${url}`);

  if (WAIT_SECONDS > 0) {
    await waitForHealth(repoId, url, WAIT_SECONDS);
  } else {
    console.log(`next: node scripts/publish-hf-space.mjs --wait 900   # then check ${url}/health`);
  }
  console.log(
    [
      "",
      "Wire it into Vercel (both names are read; MINCH_* is the older alias):",
      `  SELF_HOSTED_LLM_URL=${url}/v1`,
      `  MINCH_INFERENCE_URL=${url}/v1`,
      "  SELF_HOSTED_LLM_MODEL=minch-ai-v1",
      "  MINCH_INFERENCE_MODEL=minch-ai-v1",
      "  MINCH_ENABLE_MOCK_PROVIDER=false",
      "  # no FALLBACK_API_KEY: there is no third-party provider to fall back to",
    ].join("\n"),
  );
}

async function runtimeStage(repoId) {
  const runtime = await api(`/spaces/${repoId}/runtime`);
  return runtime.body?.stage ?? "UNKNOWN";
}

async function waitForHealth(repoId, url, seconds) {
  const deadline = Date.now() + seconds * 1000;
  let stage = "";
  while (Date.now() < deadline) {
    stage = await runtimeStage(repoId);
    process.stdout.write(`\r[${new Date().toISOString().slice(11, 19)}] stage=${stage} `);
    if (stage === "RUNNING") {
      const health = await fetch(`${url}/health`).catch(() => null);
      if (health?.ok) {
        const models = await fetch(`${url}/v1/models`).then((response) => response.json()).catch(() => null);
        console.log(`\nhealthy. /v1/models -> ${JSON.stringify(models?.data ?? models)}`);
        return true;
      }
    }
    if (stage === "BUILD_ERROR" || stage === "RUNTIME_ERROR" || stage === "CONFIG_ERROR") {
      console.error(`\nbuild failed (stage=${stage}); open https://huggingface.co/spaces/${repoId}/logs`);
      process.exit(1);
    }
    await new Promise((resolve) => setTimeout(resolve, 15_000));
  }
  console.warn(`\nstill ${stage} after ${seconds}s; check the Space logs`);
  return false;
}

main().catch((error) => {
  console.error("publish failed:", error.message);
  process.exit(1);
});
