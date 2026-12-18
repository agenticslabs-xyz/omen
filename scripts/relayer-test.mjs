// Drives the relayer the way the site does, then recomputes the reply from the absorb transaction's logs alone.
import { Rpc } from "../web/sol.js";
import * as omen from "../web/omen.js";
const R = process.env.RELAYER || "http://127.0.0.1:8787";
const q = process.argv.slice(2).join(" ") || "where do you live";
const post = async (path, body) => (await fetch(`${R}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })).json();
const cfg = await (await fetch(`${R}/config`)).json();
const rpc = new Rpc(cfg.rpc);
const t0 = Date.now();
// CLAIM=<pubkey> asks the way the site does for art, so the reply can be minted with that key.
const a = await post("/ask", process.env.CLAIM ? { q, claim: process.env.CLAIM } : { q });
if (a.error) { console.log("ask failed", a); process.exit(1); }
console.log(`> ${q}  (reply #${a.index} ${a.reply})`);
const m = omen.parseModelAccount((await rpc.getAccount(cfg.model)).data).model;
let r, steps = 0, finished = false;
const absorbs = [];
for (let i = 0; i < 600; i++) {
  const s = await post("/step", { reply: a.reply });
  if (s.absorbing) absorbs.push(...s.signatures); else steps += (s.signatures || []).length;
  await new Promise((ok) => setTimeout(ok, 800));
  const acc = await rpc.getAccount(a.reply);
  if (acc) { r = omen.parseReply(acc.data, m.H); finished ||= r.phase === 2; process.stdout.write(`\r${r.text}`); }
  else if (finished) break; // seen done, now closed
}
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
