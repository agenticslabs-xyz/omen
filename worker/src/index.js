// The relayer. Pays the fees so visitors never need a wallet. Omen-1 runs on this, and so can any model built with the
// engine: everything about the model comes from the settings below.
//
// It only ever signs the program's own instructions: ask, step (writing, drawing and singing), absorb, expire, the journal's
// and mint. A mint also needs the claim key the visitor's browser made when it asked, so the relayer cannot mint on
// its own and nobody else can mint someone's art.
// Absorb closes the reply and the rent comes back here. Each request makes a few RPC calls, which keeps it inside the
// Workers subrequest limit. The browser watches the reply account itself.
//
// The cron runs every minute. It writes the model's journal: when the program allows the next entry it opens one, then
// steps it in batches over the next runs until it can absorb it. Every 30 minutes it also closes abandoned replies.
//
// Secrets and settings (wrangler.toml [vars] and .dev.vars):
//   RELAYER_KEY   JSON keypair array of the fee payer
//   RPC_URL       Solana RPC the relayer sends to
//   PROGRAM_ID    the engine's program
//   MODEL_ID      the model's frozen weights account
//   ART_ID        the model's frozen art account, the picture and song heads (optional; replies then stop at the text)
//   CLUSTER       devnet, localnet ...
//   PUBLIC_RPC    RPC the site should read from (optional, defaults to RPC_URL)
//   PUBLIC_WS     websocket the site streams the program's logs from (optional, derived from PUBLIC_RPC by the site)
//   ASKS_PER_HOUR per visitor (optional, default 10)
//   LETTERS_PER_STEP characters each step transaction writes (optional, default 1). Must fit 1,400,000 units.
//   ALLOWED_ORIGIN the site origin allowed to call the relayer from a browser (optional, any origin when unset)
//   JOURNAL_GAP_SECS the time between journal entries the relayer waits for (optional, the program's 4 hours by
//                 default). Only for a local validator running a test build with a shorter gap.
//   ASK_LIMIT, STEP_LIMIT, MINT_LIMIT Cloudflare rate limit bindings, per visitor (optional, see wrangler.toml)
//   MINTS_PER_HOUR per visitor (optional, default 6)
//   SITE_URL      the site's address, for NFT metadata (optional, defaults to the request's origin)
//   NAME          the model's name, in messages and NFT metadata (optional, Omen-1)
//   COLLECTION_NAME, SYMBOL the collection's name and symbol in NFT metadata (optional, OMEN-1 and OMEN). The name
//                 must match COLLECTION_NAME in program/src/gallery.rs.
//
// The collection's files are served from /nft: collection.json and collection.png, then {mind}/{reply index} for a
// piece's metadata and {mind}/{reply index}.png and .wav for its picture or score and its song.

import { Rpc, b58decode, b58encode, b64decode, b64encode, compileMessage, serializeTx, setComputeLimit } from "../../web/sol.js";
import { signerFromKeypair, signTx } from "../../web/signer.js";
import * as omen from "../../web/omen.js";
import * as nft from "../../web/nft.js";

const STEP_BATCH = 8;
const brand = (env) => ({ name: env.NAME || nft.BRAND.name, collection: env.COLLECTION_NAME || nft.BRAND.collection, symbol: env.SYMBOL || nft.BRAND.symbol });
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
  const [journal] = await omen.journalAddress(program, mind);
  const [gallery] = await omen.galleryAddress(program);
  const [collection] = await omen.collectionAddress(program);
  cached = { envKey: env.RELAYER_KEY, program, model, art, mind, journal, gallery, collection, payer, H, per: Number(env.LETTERS_PER_STEP || 1), seq: Math.floor(Math.random() * 65536) };
  return cached;
}

// Fixed window rate limit per isolate, for the hourly cap. The ASK_LIMIT and STEP_LIMIT bindings hold across Cloudflare.
const windows = new Map();
function allow(ip, limit, what = "ask") {
  const hour = Math.floor(Date.now() / 3_600_000);
  const k = `${what}:${ip}:${hour}`;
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

// Signs each list of instructions and sends them all in one request. Returns the signatures that were accepted.
async function sendAll(rpc, s, ixLists, blockhash) {
  const signed = await Promise.all(ixLists.map((ixs) => signTx(s.payer, ixs, blockhash)));
  const res = await rpc.batch(signed.map(({ tx }) => ["sendTransaction", [tx, { encoding: "base64", skipPreflight: true, maxRetries: 3 }]]));
  return signed.filter((_, i) => res[i]).map(({ signature }) => signature);
}

async function handleAsk(req, env, s, rpc) {
  const ip = req.headers.get("cf-connecting-ip") || "local";
  if (!(await underLimit(env.ASK_LIMIT, ip))) return json({ error: "Too many questions at once. Try again in a minute." }, 429);
  if (!allow(ip, Number(env.ASKS_PER_HOUR || 10))) return json({ error: `Too many questions this hour. ${brand(env).name} will still be here later.` }, 429);
  const body = await req.json().catch(() => ({}));
  const q = String(body.q || "").replace(/\s+/g, " ").trim().slice(0, omen.MAX_QUERY);
  if (!q) return json({ error: `Ask ${brand(env).name} something.` }, 400);
  // The public key the browser made, which may mint the reply's art later. Optional.
  let claim = null;
  try { if (body.claim) claim = b58decode(String(body.claim)); } catch { claim = null; }
  if (claim && claim.length !== 32) claim = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    const acc = await rpc.getAccount(b58encode(s.mind));
    const mind = omen.parseMind(acc.data, s.H);
    const [reply, bump] = await omen.replyAddress(s.program, s.mind, mind.asks);
    const blockhash = await rpc.blockhash();
    // The journal lets the model say how it last felt and the gallery what its collection holds. An address in the question
    // is passed too, so the model can read it.
    const named = omen.findAddress(q);
    const extra = [s.journal, s.gallery, ...(named ? [b58decode(named)] : [])];
    const { tx, signature } = await signTx(s.payer, omen.withBudget(omen.askIx(s.program, s.mind, reply, bump, s.model, s.payer.pubkey, q, extra, claim), omen.ASK_UNITS), blockhash);
    try {
      // With preflight, a lost race for the reply number fails here and we retry with the next one.
      await rpc.call("sendTransaction", [tx, { encoding: "base64", preflightCommitment: "confirmed" }]);
      return json({ reply: b58encode(reply), index: mind.asks, signature });
    } catch (e) {
      if (attempt === 2) return json({ error: `${brand(env).name} is busy. Try again in a moment.` }, 503);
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
  if (acc.owner !== b58encode(s.program)) return json({ error: "not a reply from this model" }, 404);
  const r = omen.parseReply(acc.data, s.H);
  if (r.mind !== b58encode(s.mind)) return json({ error: "not a reply from this model" }, 404);
  const blockhash = await rpc.blockhash();
  if (r.phase === 2) {
    // Absorb folds the reply into the mind, logs the evidence, closes the account and refunds the rent to us.
    // A journal entry is kept in the journal, and art someone may mint in the gallery.
    const keepIn = r.kind === omen.KIND_ENTRY ? s.journal : r.art && r.claim ? s.gallery : null;
    const sig = await send(rpc, s, [omen.absorbIx(s.program, s.mind, reply, s.model, s.payer.pubkey, keepIn)], blockhash);
    return json({ done: true, absorbing: true, signatures: [sig] });
  }
  // A reply with an art region draws and sings before the text, which needs the art account.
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
  await sendAll(rpc, s, old.map((a) => [omen.expireIx(s.program, b58decode(a.pubkey), s.payer.pubkey)]), blockhash);
  return old.length;
}

// The model's journal. The program decides when an entry may open (journal.GAP_SECS after the last) and what mood it has;
// this only keeps it moving. One run opens an entry or moves the open one along for up to JOURNAL_RUN_MS, a batch of
// steps at a time, then absorbs it when it is done. A round makes at most 3 RPC requests, so a run stays far inside the
// Workers subrequest limit. An entry takes about 120 steps, so it is written within a few runs.
const JOURNAL_BATCH = 16;
const JOURNAL_RUN_MS = 20_000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const accountData = (v) => (v?.value ? b64decode(v.value.data[0]) : null);
async function journalTick(env) {
  const s = await setup(env);
  if (!s.art) return "no art account";
  const rpc = new Rpc(env.RPC_URL);
  const t0 = Date.now();
  while (Date.now() - t0 < JOURNAL_RUN_MS) {
    const [jv, bh, cv] = await rpc.batch([
      ["getAccountInfo", [b58encode(s.journal), { encoding: "base64", commitment: "confirmed" }]],
      ["getLatestBlockhash", [{ commitment: "confirmed" }]],
      ["getAccountInfo", [omen.journal.CLOCK, { encoding: "base64", commitment: "confirmed" }]],
    ]);
    const jd = accountData(jv);
    if (!jd || !bh) return "no journal";
    const j = omen.parseJournal(jd, s.H);
    const blockhash = bh.value.blockhash;
    // An entry is open when more were opened than finished and its account still exists. It is gone once absorbed
    // or expired.
    const [addr, bump] = await omen.entryAddress(s.program, s.mind, j.opened > j.finished ? j.opened - 1 : j.opened);
    const ev = j.opened > j.finished ? await rpc.call("getAccountInfo", [b58encode(addr), { encoding: "base64", commitment: "confirmed" }]) : null;
    const ed = accountData(ev);
    const cd = accountData(cv);
    const unix = cd ? omen.journal.clockUnix(cd) : null;
    if (!ed) {
      // The chain's clock decides. The program refuses an early open anyway, so this only saves fees.
      const gap = Number(env.JOURNAL_GAP_SECS || omen.journal.GAP_SECS);
      if (unix == null || (j.opened > 0 && unix < j.lastOpened + gap)) return `not yet (${unix == null ? "no clock" : j.lastOpened + gap - unix + " s"})`;
      const [next, nextBump] = j.opened > j.finished ? await omen.entryAddress(s.program, s.mind, j.opened) : [addr, bump];
      await send(rpc, s, omen.withBudget(omen.journalOpenIx(s.program, s.journal, s.mind, next, nextBump, s.model, s.payer.pubkey, s.gallery), omen.ASK_UNITS), blockhash);
      await sleep(2_000);
      continue;
    }
    const r = omen.parseReply(ed, s.H);
    if (r.phase === omen.DONE) {
      // Anyone may open an entry, so the rent goes back to whoever paid for it.
      await send(rpc, s, [omen.absorbIx(s.program, s.mind, addr, s.model, b58decode(r.payer), s.journal)], blockhash);
      return "absorbed";
    }
    const k = Math.min(JOURNAL_BATCH, omen.stepsLeft(r, s.per));
    await sendAll(rpc, s, Array.from({ length: k }, () => omen.withBudget(omen.stepIx(s.program, addr, s.model, s.per, s.seq++, s.art))), blockhash);
    await sleep(3_000);
  }
  return "stepping";
}

// ---- the collection ----

// The gallery's record of a reply's art, or null.
function galleryRecord(g, mind, index) {
  const keep = Math.min(new DataView(g.buffer, g.byteOffset).getUint32(44, true), Math.floor((g.length - 256) / 152));
  for (let n = 0; n < keep; n++) {
    const e = 256 + n * 152;
    if (b58encode(g.subarray(e, e + 32)) !== mind) continue;
    if (Number(new DataView(g.buffer, g.byteOffset).getBigUint64(e + 32, true)) !== index) continue;
    return { claim: b58encode(g.subarray(e + 40, e + 72)), minted: g[e + 145] === 1 };
  }
  return null;
}

// Two calls. The first, without a signature, checks the art can be minted and returns the transaction message for the
// visitor's claim key to sign. The second rebuilds the same message from the same blockhash, adds the claim key's
// signature and ours, and sends it. The relayer pays the fee and the piece's rent; the owner never signs or pays.
const MINT_UNITS = 200_000;
async function handleMint(req, env, s, rpc) {
  const ip = req.headers.get("cf-connecting-ip") || "local";
  const body = await req.json().catch(() => ({}));
  let mind, owner, claim;
  try {
    mind = b58decode(String(body.mind || b58encode(s.mind)));
    owner = b58decode(String(body.owner || ""));
    claim = b58decode(String(body.claim || ""));
  } catch { return json({ error: "bad address" }, 400); }
  const index = Number(body.index);
  if (mind.length !== 32 || owner.length !== 32 || claim.length !== 32 || !Number.isSafeInteger(index) || index < 0) return json({ error: "bad request" }, 400);
  const ix = await omen.mintIx(s.program, mind, index, owner, claim, s.payer.pubkey);
  const ixs = [setComputeLimit(MINT_UNITS), ix];
  if (!body.signature) {
    if (!(await underLimit(env.MINT_LIMIT, ip))) return json({ error: "Too many mints at once. Try again in a minute." }, 429);
    const g = await rpc.getAccount(b58encode(s.gallery));
    const rec = g && galleryRecord(g.data, b58encode(mind), index);
    if (!rec) return json({ error: `${brand(env).name} no longer keeps this one for minting.` }, 404);
    if (rec.minted) return json({ error: "This one has been minted already." }, 409);
    if (rec.claim !== b58encode(claim)) return json({ error: "Only the person who asked for this can mint it." }, 403);
    const blockhash = await rpc.blockhash();
    const { message } = compileMessage(s.payer.pubkey, ixs, blockhash);
    return json({ message: b64encode(message), blockhash });
  }
  if (!allow(ip, Number(env.MINTS_PER_HOUR || 6), "mint")) return json({ error: "That's a lot of minting for one hour. Try again later." }, 429);
  const { message, signers } = compileMessage(s.payer.pubkey, ixs, String(body.blockhash || ""));
  let sig;
  try { sig = b64decode(String(body.signature)); } catch { return json({ error: "bad signature" }, 400); }
  if (sig.length !== 64 || signers.length !== 2 || signers[1] !== b58encode(claim)) return json({ error: "bad signature" }, 400);
  const tx = serializeTx(message, [await s.payer.sign(message), sig]);
  try {
    const signature = await rpc.call("sendTransaction", [b64encode(tx), { encoding: "base64", preflightCommitment: "confirmed" }]);
    const [piece] = await omen.pieceAddress(s.program, mind, index);
    return json({ signature, piece: b58encode(piece) });
  } catch (e) {
    const m = String(e.message || e);
    if (/custom program error: 0x20\b|"Custom":32/.test(m)) return json({ error: "This one has been minted already." }, 409);
    return json({ error: "The mint did not go through. Try again in a moment." }, 502);
  }
}

// Per isolate: the art account, for song modes and tunes, and finished files, which never change once minted.
let artCache = null;
async function artModel(env, rpc) {
  if (artCache?.id === env.ART_ID) return artCache.art;
  const acc = await rpc.getAccount(env.ART_ID);
  artCache = { id: env.ART_ID, art: omen.parseModelAccount(acc.data).art };
  return artCache.art;
}

// The evidence for a reply, from its absorb transaction, and that transaction's signature.
async function evidenceFor(rpc, s, mind, index) {
  const [reply] = await omen.replyAddress(s.program, mind, index);
  const sigs = await rpc.call("getSignaturesForAddress", [b58encode(reply), { limit: 10, commitment: "confirmed" }]);
  for (const x of sigs) {
    if (x.err) continue;
    const tx = await rpc.call("getTransaction", [x.signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }]);
    const ev = tx && omen.parseEvidence(tx.meta.logMessages);
    if (ev) return { ev, signature: x.signature };
  }
  return null;
}

// A piece's name as it is on chain, from the NFT account: key, owner, update authority (kind and key), then the name.
async function pieceName(rpc, s, mind, index) {
  const [piece] = await omen.pieceAddress(s.program, mind, index);
  const acc = await rpc.getAccount(b58encode(piece));
  if (!acc || acc.data[0] !== 1) return null;
  const at = 1 + 32 + 1 + 32;
  const n = new DataView(acc.data.buffer, acc.data.byteOffset).getUint32(at, true);
  return new TextDecoder().decode(acc.data.subarray(at + 4, at + 4 + n));
}

async function handleNft(req, env, s, rpc, url) {
  const cache = typeof caches !== "undefined" ? caches.default : null;
  const hit = cache && (await cache.match(req));
  if (hit) return hit;
  const site = env.SITE_URL || url.origin;
  const base = `${site}/nft`;
  const cluster = env.CLUSTER || "devnet";
  const send = async (body, type, keep) => {
    const res = new Response(body, { headers: { "content-type": type, "cache-control": keep ? "public, max-age=31536000, immutable" : "public, max-age=300", "access-control-allow-origin": "*" } });
    if (cache && keep) await cache.put(req, res.clone());
    return res;
  };
  const path = url.pathname.slice(5);
  if (path === "collection.json") return send(JSON.stringify(nft.collectionMetadata({ base, site, cluster, brand: brand(env) })), "application/json", false);
  if (path === "collection.png") return send(await nft.png(nft.collectionRgb()), "image/png", true);
  const m = path.match(/^([1-9A-HJ-NP-Za-km-z]{32,44})\/(\d+)(\.png|\.wav)?$/);
  if (!m) return json({ error: "not found" }, 404);
  const mind = b58decode(m[1]), index = Number(m[2]);
  // Only minted pieces are served.
  const name = await pieceName(rpc, s, mind, index);
  if (!name) return json({ error: "not minted" }, 404);
  const found = await evidenceFor(rpc, s, mind, index);
  if (!found?.ev.art) return json({ error: "no evidence" }, 404);
  const { ev, signature } = found;
  const a = ev.art;
  const art = await artModel(env, rpc);
  if (m[3] === ".png") return send(await nft.png(a.draws ? nft.pictureRgb(a.px) : nft.songRgb(art.song.vocab, a.notes, art.sng.steps)), "image/png", true);
  if (m[3] === ".wav") return a.sings ? send(nft.wav(art, a.notes, a.tonic), "audio/wav", true) : json({ error: "not found" }, 404);
  return send(JSON.stringify(nft.metadata({ base, site, mind: m[1], index, ev, name, modes: art.sng.labels, evidence: signature, cluster, brand: brand(env) })), "application/json", true);
}

export default {
  async scheduled(event, env, ctx) {
    const minute = new Date(event.scheduledTime).getUTCMinutes();
    // Outcomes go to the Worker's logs, without the RPC URL, which holds a provider key.
    const log = (what) => (v) => console.log(`${what}: ${String(v?.message ?? v).replace(/https?:\/\/\S+/g, "[rpc]").slice(0, 300)}`);
    ctx.waitUntil(Promise.all([
      journalTick(env).then(log("journal"), log("journal error")),
      minute % 30 === 0 ? sweep(env).then(log("swept"), log("sweep error")) : null,
    ]));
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
          journal: b58encode(s.journal),
          gallery: b58encode(s.gallery),
          collection: b58encode(s.collection),
          relayer: s.payer.address,
          lettersPerStep: s.per,
        });
      }
      if (url.pathname === "/ask" && req.method === "POST") return await handleAsk(req, env, s, rpc);
      if (url.pathname === "/step" && req.method === "POST") return await handleStep(req, env, s, rpc);
      if (url.pathname === "/mint" && req.method === "POST") return await handleMint(req, env, s, rpc);
      if (url.pathname.startsWith("/nft/") && req.method === "GET") return await handleNft(req, env, s, rpc, url);
      return json({ error: "not found" }, 404);
    } catch (e) {
      return json({ error: "relayer error", detail: String(e.message || e).replace(/https?:\/\/\S+/g, "[rpc]").slice(0, 300) }, 500);
    }
  },
};
