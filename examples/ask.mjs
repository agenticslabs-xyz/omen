// A complete client for a model on the Omen engine, in one file. It asks a question through the relayer, watches the
// answer being written on chain, then recomputes the answer from the absorb transaction's logs to prove the published
// weights wrote it. A front end does the same steps, with the text drawn on a page instead of printed.
//
// usage: RELAYER=http://127.0.0.1:8787 node examples/ask.mjs what slot is it
//        CLAIM=<public key> also asks for the right to mint the reply's art with that key
//
// docs/front-end.md explains each step and the relayer's endpoints.
import { Rpc } from "../web/sol.js";
import * as omen from "../web/omen.js";

const R = process.env.RELAYER || "http://127.0.0.1:8787";
const q = process.argv.slice(2).join(" ") || "where do you live";
const post = async (path, body) => (await fetch(`${R}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })).json();

// 1. The relayer says which program, model and RPC it uses. Everything after this reads the chain directly.
const cfg = await (await fetch(`${R}/config`)).json();
const rpc = new Rpc(cfg.rpc);
const t0 = Date.now();

// 2. Ask. The relayer sends the ask transaction and returns the reply account the answer will be written into.
const a = await post("/ask", process.env.CLAIM ? { q, claim: process.env.CLAIM } : { q });
if (a.error) { console.log("ask failed", a); process.exit(1); }
console.log(`> ${q}  (reply #${a.index} ${a.reply})`);

// 3. Keep asking the relayer to step the reply, and read the reply account to show the text so far. When the text is
// done the relayer absorbs the reply, which folds it into the mind, logs the evidence and closes the account.
const m = omen.parseModelAccount((await rpc.getAccount(cfg.model)).data).model;
let r, steps = 0, finished = false;
const absorbs = [];
for (let i = 0; i < 600; i++) {
  const s = await post("/step", { reply: a.reply });
  if (s.absorbing) absorbs.push(...s.signatures); else steps += (s.signatures || []).length;
  await new Promise((ok) => setTimeout(ok, 800));
  const acc = await rpc.getAccount(a.reply);
  if (acc) { r = omen.parseReply(acc.data, m.H); finished ||= r.phase === omen.DONE; process.stdout.write(`\r${r.text}`); }
  else if (finished) break; // seen done, now closed
}

// 4. Read the evidence from the absorb transaction's logs and recompute the answer with the weights from the chain.
let ev = null, sig = null;
for (const s of absorbs) {
  const tx = await rpc.call("getTransaction", [s, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }]).catch(() => null);
  if (tx && !tx.meta.err) { ev = omen.parseEvidence(tx.meta.logMessages); sig = s; break; }
}
// Art is made before the text and the text can say its names, so an art reply is checked with the art account.
const art = ev?.art ? omen.parseModelAccount((await rpc.getAccount(ev.art.account)).data).art : null;
const ref = ev && omen.referenceReply(m, ev, art, cfg.program);
if (art) console.log(`\nart checks out ${omen.checkArt(art, ev).ok}, picture ${JSON.stringify(ev.art.picName)}, song ${JSON.stringify(ev.art.songName)}`);
console.log(`\nheard ${ref && m.router.labels[ref.topic]}, raw ${JSON.stringify(ref?.raw)}`);
console.log(`${ev?.text.length} letters, ${steps} step transactions, ${((Date.now() - t0) / 1000).toFixed(1)}s`);
console.log(`absorb ${sig}\nclosed ${!(await rpc.getAccount(a.reply))}, evidence matches account text ${ev?.text === r?.text}, recomputed from logs matches ${ref?.text === ev?.text}`);
