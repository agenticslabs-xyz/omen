// Trains a model's router on the corpus questions and quantizes it to int8. Deterministic: the same corpus gives the
// same router. With --heldout it scores each held-out set in that folder, and without --margin it scores a range of
// margins so you can pick one.
// usage: node scripts/router-train.mjs build/<name>/topics.json build/<name>/router.json [--margin N] [--seed N]
//        [--buckets 4096] [--heldout characters/<name>/heldout] [--show]
import fs from "node:fs";
import path from "node:path";
import { features, classify, toBytes } from "../web/router.js";

const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const topicsPath = process.argv[2], outPath = process.argv[3];
const BUCKETS = Number(arg("--buckets", 4096));
const EPOCHS = Number(arg("--epochs", 5));
const topics = JSON.parse(fs.readFileSync(topicsPath, "utf8"));
const T = topics.length;
const UNKNOWN = topics.findIndex((t) => t.key === "UNKNOWN");
const key2i = new Map(topics.map((t, i) => [t.key, i]));
const data = fs.readFileSync(topicsPath.replace(/\.json$/, ".router.tsv"), "utf8").split("\n").filter(Boolean)
  .map((l) => { const [t, q] = l.split("\t"); return [features(toBytes(q), BUCKETS), Number(t)]; });

let seed = Number(arg("--seed", 12345)) >>> 0;
const rand = () => {
  seed = (seed + 0x6d2b79f5) >>> 0;
  let t = seed;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

// Plain softmax regression with SGD.
const W = new Float64Array(BUCKETS * T);
const b = new Float64Array(T);
let lr = 0.5;
const z = new Float64Array(T);
for (let ep = 0; ep < EPOCHS; ep++) {
  for (let i = data.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [data[i], data[j]] = [data[j], data[i]]; }
  for (const [f, y] of data) {
    if (!f.length) continue;
    z.set(b);
    for (const k of f) for (let c = 0; c < T; c++) z[c] += W[k * T + c];
    let m = -Infinity;
    for (let c = 0; c < T; c++) if (z[c] > m) m = z[c];
    let sum = 0;
    for (let c = 0; c < T; c++) { z[c] = Math.exp(z[c] - m); sum += z[c]; }
    const scale = lr / Math.sqrt(f.length);
    for (let c = 0; c < T; c++) {
      const g = z[c] / sum - (c === y ? 1 : 0);
      b[c] -= lr * g * 0.1;
      for (const k of f) W[k * T + c] -= scale * g;
    }
  }
  lr *= 0.6;
  console.error(`epoch ${ep + 1}`);
}

// int8 weights with one scale for the whole layer; the bias keeps the same scale in int32.
let mx = 0;
for (const w of W) mx = Math.max(mx, Math.abs(w));
const s = 127 / mx;
const router = {
  buckets: BUCKETS, topics: T, unknown: UNKNOWN, margin: 0, labels: topics.map((t) => t.label),
  W: Int8Array.from(W, (w) => Math.max(-127, Math.min(127, Math.round(w * s)))),
  b: Int32Array.from(b, (v) => Math.round(v * s)),
};

// Score a held-out set for a given margin. A and B: right topic, C and D: unknown, L: right live topic.
function score(set, margin) {
  const lines = fs.readFileSync(path.join(heldDir, `${set}.txt`), "utf8").split("\n").filter(Boolean);
  const labels = JSON.parse(fs.readFileSync(path.join(heldDir, `${set}-labels.json`), "utf8"));
  const tally = {}, miss = [];
  let bucket = "";
  for (const q of lines) {
    if (q.startsWith("#")) { const m = q.match(/^# ([A-Z]):/); if (m) bucket = m[1]; continue; }
    const r = classify({ ...router, margin }, toBytes(q));
    const want = bucket === "C" || bucket === "D" ? ["UNKNOWN"] : labels[q] || [];
    const ok = want.includes(topics[r.topic].key);
    const t = (tally[bucket] ||= { ok: 0, n: 0 });
    t.n++; if (ok) t.ok++; else miss.push(`${set} ${bucket} ${q} -> ${topics[r.topic].key} (${r.margin})`);
    for (const k of want) if (k !== "UNKNOWN" && !key2i.has(k)) throw new Error(`label ${k} is not a topic`);
  }
  return { tally, miss };
}
const fmt = (tally) => Object.entries(tally).map(([k, v]) => `${k} ${Math.round((100 * v.ok) / v.n)}%`).join(" ");

const heldDir = arg("--heldout", null);
const tuning = heldDir ? fs.readdirSync(heldDir).filter((f) => f.endsWith(".txt")).sort().map((f) => f.slice(0, -4)) : [];
const margins = arg("--margin", null) !== null ? [Number(arg("--margin"))] : [0, 20, 40, 60, 80, 100, 120, 150, 180, 220];
if (tuning.length) for (const m of margins) console.log(`margin ${m}: ` + tuning.map((set) => `${set} ${fmt(score(set, m).tally)}`).join("  "));
router.margin = Number(arg("--margin", 0));
if (process.argv.includes("--show")) for (const set of tuning) for (const l of score(set, router.margin).miss) console.log(l);

if (outPath) {
  fs.writeFileSync(outPath, JSON.stringify({
    buckets: BUCKETS, topics: T, unknown: UNKNOWN, margin: router.margin,
    labels: topics.map((t) => t.label), keys: topics.map((t) => t.key),
    W: Buffer.from(router.W.buffer).toString("base64"), b: Array.from(router.b),
  }));
  console.error(`wrote ${outPath}, ${BUCKETS * T} weights`);
}
