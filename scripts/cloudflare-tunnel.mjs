#!/usr/bin/env node
// Creates (or reuses) the named Cloudflare Tunnel that front-ends the Kaggle
// llama.cpp server, so the inference URL outlives a Kaggle session.
//
// Needs a Cloudflare API token with, at account scope, "Cloudflare Tunnel: Edit"
// and at zone scope "DNS: Edit" + "Zone: Read", plus a zone the tunnel hostname
// belongs to. Env:
//   CF_API_TOKEN  CF_ACCOUNT_ID  CF_DOMAIN=example.com  [CF_HOSTNAME=inference.example.com]
//   [CF_TUNNEL_NAME=minch-inference] [CF_PORT=8000]
//
// Run it once; it prints the two Kaggle secrets to add (CF_TUNNEL_TOKEN,
// CF_PUBLIC_URL). Nothing is written to the repo.

const API = "https://api.cloudflare.com/client/v4";
const token = process.env.CF_API_TOKEN;
const account = process.env.CF_ACCOUNT_ID;
const domain = (process.env.CF_DOMAIN || "").replace(/^\.+|\.+$/g, "");
const hostname = process.env.CF_HOSTNAME || (domain ? `inference.${domain}` : "");
const tunnelName = process.env.CF_TUNNEL_NAME || "minch-inference";
const port = process.env.CF_PORT || "8000";

if (!token || !account || !hostname) {
  console.error(
    "Missing configuration. Set CF_API_TOKEN, CF_ACCOUNT_ID and CF_DOMAIN (e.g. example.com),\n" +
      "or pass CF_HOSTNAME explicitly. See the header of this file for required token permissions.",
  );
  process.exit(1);
}

async function cf(path, init = {}) {
  const response = await fetch(`${API}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      ...(init.headers ?? {}),
    },
  });
  const text = await response.text();
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    body = { raw: text.slice(0, 200) };
  }
  if (!response.ok || body.success === false) {
    throw new Error(
      `${init.method ?? "GET"} ${path} -> ${response.status} ${JSON.stringify(body.errors ?? body).slice(0, 300)}`,
    );
  }
  return body.result;
}

async function zoneId() {
  const zones = await cf(`/zones?name=${encodeURIComponent(domain)}`);
  if (!zones.length) throw new Error(`no Cloudflare zone named ${domain} on this account`);
  return zones[0].id;
}

async function ensureTunnel() {
  const existing = await cf(`/accounts/${account}/cfd_tunnel?name=${encodeURIComponent(tunnelName)}&is_deleted=false`);
  if (existing.length) return existing[0];
  return cf(`/accounts/${account}/cfd_tunnel`, {
    method: "POST",
    body: JSON.stringify({ name: tunnelName, config_src: "cloudflare" }),
  });
}

async function ensureDns(tunnel, zone) {
  const target = `${tunnel.id}.cfargotunnel.com`;
  const records = await cf(`/zones/${zone}/dns_records?name=${encodeURIComponent(hostname)}`);
  const body = JSON.stringify({ type: "CNAME", name: hostname, content: target, proxied: true, ttl: 1 });
  if (records.length) {
    return cf(`/zones/${zone}/dns_records/${records[0].id}`, { method: "PUT", body });
  }
  return cf(`/zones/${zone}/dns_records`, { method: "POST", body });
}

async function ensureConfig(tunnel) {
  // `cloudflared tunnel run --token` reads this remotely-managed config.
  return cf(`/accounts/${account}/cfd_tunnel/${tunnel.id}/configurations`, {
    method: "PUT",
    body: JSON.stringify({
      config: {
        ingress: [
          { hostname, service: `http://127.0.0.1:${port}` },
          { service: "http_status:404" },
        ],
      },
    }),
  });
}

try {
  const zone = await zoneId();
  const tunnel = await ensureTunnel();
  await ensureConfig(tunnel);
  const record = await ensureDns(tunnel, zone);
  const tunnelToken = await cf(`/accounts/${account}/cfd_tunnel/${tunnel.id}/token`);

  console.log(`tunnel ${tunnelName} (${tunnel.id}) -> ${record.name}`);
  console.log("");
  console.log("Add these two Kaggle secrets, then rerun the serve notebook:");
  console.log(`CF_PUBLIC_URL=https://${hostname}`);
  console.log(`CF_TUNNEL_TOKEN=${tunnelToken}`);
} catch (error) {
  console.error(`setup failed: ${error.message}`);
  process.exit(1);
}
