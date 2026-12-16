// Omen-1 relayer. Pays the fees so visitors never need a wallet.
//
// It only ever signs Omen's own instructions: ask, step (writing, drawing and singing) and absorb. Absorb closes the reply and the rent comes back here. Each request makes a few RPC calls,
// which keeps it inside the Workers subrequest limit. The browser watches the reply account itself.
//
// Secrets and settings (wrangler.toml [vars] and .dev.vars):
//   RELAYER_KEY   JSON keypair array of the fee payer
//   RPC_URL       Solana RPC the relayer sends to
//   PROGRAM_ID    Omen's program
//   MODEL_ID      Omen's frozen weights account
//   ART_ID        Omen's frozen art account, the picture and song heads (optional; replies then stop at the text)
//   CLUSTER       devnet, localnet ...
//   PUBLIC_RPC    RPC the site should read from (optional, defaults to RPC_URL)
//   PUBLIC_WS     websocket the site streams Omen's logs from (optional, derived from PUBLIC_RPC by the site)
//   ASKS_PER_HOUR per visitor (optional, default 10)
//   LETTERS_PER_STEP characters each step transaction writes (optional, default 1). Must fit 1,400,000 units.
//   ALLOWED_ORIGIN the site origin allowed to call the relayer from a browser (optional, any origin when unset)
//   ASK_LIMIT, STEP_LIMIT Cloudflare rate limit bindings, per visitor (optional, see wrangler.toml)

import { Rpc, b58decode, b58encode } from "../../web/sol.js";
import { signerFromKeypair, signTx } from "../../web/signer.js";
import * as omen from "../../web/omen.js";

const STEP_BATCH = 8;
const STEP_COOLDOWN_MS = 600;
const lastStep = new Map(); // reply -> time of the last batch, per isolate
let cached; // per isolate

async function setup(env) {
  if (cached?.envKey === env.RELAYER_KEY) return cached;
  const program = b58decode(env.PROGRAM_ID);
  const model = b58decode(env.MODEL_ID);
  const [mind] = await omen.mindAddress(program, model);
  const payer = await signerFromKeypair(JSON.parse(env.RELAYER_KEY));
  // The hidden size comes from the frozen weights: model header, then "GRU1", then H as u16.
  const acc = await new Rpc(env.RPC_URL).getAccount(env.MODEL_ID);
  const H = acc.data[omen.HDR + 4] | (acc.data[omen.HDR + 5] << 8);
  const art = env.ART_ID ? b58decode(env.ART_ID) : null;
  cached = { envKey: env.RELAYER_KEY, program, model, art, mind, payer, H, per: Number(env.LETTERS_PER_STEP || 1), seq: Math.floor(Math.random() * 65536) };
  return cached;
}

// Fixed window rate limit per isolate, for the hourly cap. The ASK_LIMIT and STEP_LIMIT bindings hold across Cloudflare.
const windows = new Map();
function allow(ip, limit) {
  const hour = Math.floor(Date.now() / 3_600_000);
  const k = `${ip}:${hour}`;
  const n = (windows.get(k) || 0) + 1;
  windows.set(k, n);
  if (windows.size > 10_000) windows.clear();
  return n <= limit;
}

let cors = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "content-type",
};
// True when the visitor is under the binding's limit, or when no binding is set (local runs).
async function underLimit(binding, key) {
  if (!binding) return true;
  const { success } = await binding.limit({ key });
  return success;
}

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...cors } });

async function send(rpc, s, ixs, blockhash) {
  const { tx, signature } = await signTx(s.payer, ixs, blockhash);
  await rpc.call("sendTransaction", [tx, { encoding: "base64", skipPreflight: true, maxRetries: 3 }]);
  return signature;
}

async function handleAsk(req, env, s, rpc) {
  const ip = req.headers.get("cf-connecting-ip") || "local";
  if (!(await underLimit(env.ASK_LIMIT, ip))) return json({ error: "Too many questions at once. Try again in a minute." }, 429);
  if (!allow(ip, Number(env.ASKS_PER_HOUR || 10))) return json({ error: "Too many questions this hour. Omen will still be here later." }, 429);
  const body = await req.json().catch(() => ({}));
  const q = String(body.q || "").replace(/\s+/g, " ").trim().slice(0, omen.MAX_QUERY);
  if (!q) return json({ error: "Ask Omen something." }, 400);
  for (let attempt = 0; attempt < 3; attempt++) {
    const acc = await rpc.getAccount(b58encode(s.mind));
    const mind = omen.parseMind(acc.data, s.H);
    const [reply, bump] = await omen.replyAddress(s.program, s.mind, mind.asks);
    const blockhash = await rpc.blockhash();
    const { tx, signature } = await signTx(s.payer, omen.withBudget(omen.askIx(s.program, s.mind, reply, bump, s.model, s.payer.pubkey, q), omen.ASK_UNITS), blockhash);
    try {
      // With preflight, a lost race for the reply number fails here and we retry with the next one.
      await rpc.call("sendTransaction", [tx, { encoding: "base64", preflightCommitment: "confirmed" }]);
      return json({ reply: b58encode(reply), index: mind.asks, signature });
    } catch (e) {
      if (attempt === 2) return json({ error: "Omen is busy. Try again in a moment." }, 503);
      await new Promise((r) => setTimeout(r, 400));
    }
  }
}

async function handleStep(req, env, s, rpc) {
  if (!(await underLimit(env.STEP_LIMIT, req.headers.get("cf-connecting-ip") || "local"))) return json({ done: false, wait: true, signatures: [] });
  const body = await req.json().catch(() => ({}));
  let reply;
  try { reply = b58decode(String(body.reply || "")); } catch { return json({ error: "bad reply address" }, 400); }
  const key = b58encode(reply);
  const now = Date.now();
  if (now - (lastStep.get(key) || 0) < STEP_COOLDOWN_MS) return json({ done: false, wait: true, signatures: [] });
  lastStep.set(key, now);
  if (lastStep.size > 5_000) lastStep.clear();
  const acc = await rpc.getAccount(key);
  // Missing means either not visible to this RPC yet, right after /ask, or already absorbed and closed.
  // The page knows which: it has seen the reply finish or it has not.
  if (!acc) return json({ done: false, wait: true, missing: true, signatures: [] });
  if (acc.owner !== b58encode(s.program)) return json({ error: "not an Omen reply" }, 404);
  const r = omen.parseReply(acc.data, s.H);
  if (r.mind !== b58encode(s.mind)) return json({ error: "not an Omen reply" }, 404);
  const blockhash = await rpc.blockhash();
  if (r.phase === 2) {
    // Absorb folds the reply into the mind, logs the evidence, closes the account and refunds the rent to us.
    const sig = await send(rpc, s, [omen.absorbIx(s.program, s.mind, reply, s.model, s.payer.pubkey)], blockhash);
    return json({ done: true, absorbing: true, signatures: [sig] });
  }
  // A reply with an art region draws and sings after the text, which needs the art account.
  if (r.art && !s.art) return json({ error: "this reply draws and sings, and the relayer has no art account" }, 500);
  const k = Math.min(STEP_BATCH, omen.stepsLeft(r, s.per));
  const sigs = await Promise.all(Array.from({ length: k }, () =>
    send(rpc, s, omen.withBudget(omen.stepIx(s.program, reply, s.model, s.per, s.seq++, r.art ? s.art : null)), blockhash).catch(() => null)));
  return json({ done: false, signatures: sigs.filter(Boolean) });
}

// Closes replies we paid for that nobody finished, so their rent comes back. Runs on the cron in wrangler.toml.
// The program only allows it once a reply is EXPIRE_SLOTS old.
const EXPIRE_SLOTS = 4_500;
async function sweep(env) {
  const s = await setup(env);
  const rpc = new Rpc(env.RPC_URL);
  const rply = b58encode(new TextEncoder().encode("RPLY"));
  const [accs, slot] = await Promise.all([
    rpc.call("getProgramAccounts", [env.PROGRAM_ID, { encoding: "base64", commitment: "confirmed", dataSlice: { offset: 48, length: 8 },
      filters: [{ memcmp: { offset: 0, bytes: rply } }, { memcmp: { offset: 88, bytes: s.payer.address } }] }]),
    rpc.call("getSlot", [{ commitment: "confirmed" }]),
  ]);
  const old = accs.filter((a) => {
    const d = Uint8Array.from(atob(a.account.data[0]), (c) => c.charCodeAt(0));
    return slot >= Number(new DataView(d.buffer).getBigUint64(0, true)) + EXPIRE_SLOTS;
  }).slice(0, 20);
  if (!old.length) return 0;
  const blockhash = await rpc.blockhash();
  await Promise.all(old.map((a) => send(rpc, s, [omen.expireIx(s.program, b58decode(a.pubkey), s.payer.pubkey)], blockhash).catch(() => null)));
  return old.length;
}

export default {
  async scheduled(event, env, ctx) {
    ctx.waitUntil(sweep(env));
  },
  async fetch(req, env) {
    if (env.ALLOWED_ORIGIN) cors = { ...cors, "access-control-allow-origin": env.ALLOWED_ORIGIN, vary: "origin" };
    if (req.method === "OPTIONS") return new Response(null, { headers: cors });
    const url = new URL(req.url);
    try {
      const s = await setup(env);
      const rpc = new Rpc(env.RPC_URL);
      if (url.pathname === "/config") {
        return json({
          cluster: env.CLUSTER || "devnet",
          rpc: env.PUBLIC_RPC || env.RPC_URL,
          ws: env.PUBLIC_WS || null,
          program: env.PROGRAM_ID,
          model: env.MODEL_ID,
          art: env.ART_ID || null,
          mind: b58encode(s.mind),
          relayer: s.payer.address,
          lettersPerStep: s.per,
        });
      }
      if (url.pathname === "/ask" && req.method === "POST") return await handleAsk(req, env, s, rpc);
      if (url.pathname === "/step" && req.method === "POST") return await handleStep(req, env, s, rpc);
      return json({ error: "not found" }, 404);
    } catch (e) {
      return json({ error: "relayer error", detail: String(e.message || e).replace(/https?:\/\/\S+/g, "[rpc]").slice(0, 300) }, 500);
    }
  },
};
