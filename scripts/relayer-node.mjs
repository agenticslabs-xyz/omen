// Runs the relayer under Node instead of the Workers runtime, for local tests against public RPC endpoints.
// The public Solana RPC refuses requests from Cloudflare Workers (they carry a CF-Worker header), so a deployed
// relayer needs a provider RPC URL. This wrapper reads the same settings as wrangler:
//   node scripts/relayer-node.mjs [env]      env = a [env.X.vars] section of wrangler.toml, secrets from .dev.vars.X
import fs from "node:fs";
import http from "node:http";
import worker from "../worker/src/index.js";

const envName = process.argv[2] || "";
const toml = fs.readFileSync(new URL("../worker/wrangler.toml", import.meta.url), "utf8");
const section = envName ? `[env.${envName}.vars]` : "[vars]";
const start = toml.indexOf(section);
if (start < 0) throw new Error(`no ${section} in wrangler.toml`);
const env = {};
for (const line of toml.slice(start + section.length).split("\n")) {
  if (line.startsWith("[")) break;
  const m = line.match(/^(\w+)\s*=\s*"(.*)"\s*$/);
  if (m) env[m[1]] = m[2];
}
const secrets = new URL(`../worker/.dev.vars${envName ? "." + envName : ""}`, import.meta.url);
for (const line of fs.readFileSync(secrets, "utf8").split("\n")) {
  const i = line.indexOf("=");
  if (i > 0) env[line.slice(0, i).trim()] = line.slice(i + 1).trim();
}

const port = Number(process.env.PORT || 8787);
http
  .createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = chunks.length ? Buffer.concat(chunks) : undefined;
    const request = new Request(`http://127.0.0.1:${port}${req.url}`, {
      method: req.method,
      headers: { ...req.headers, "cf-connecting-ip": req.socket.remoteAddress },
      body: req.method === "GET" || req.method === "HEAD" ? undefined : body,
    });
    const out = await worker.fetch(request, env);
    res.writeHead(out.status, Object.fromEntries(out.headers));
    res.end(Buffer.from(await out.arrayBuffer()));
    console.log(`${req.method} ${req.url} ${out.status}`);
  })
  .listen(port, "127.0.0.1", () => console.log(`relayer (${envName || "local"}) on http://127.0.0.1:${port}`));
