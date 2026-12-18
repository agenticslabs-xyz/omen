// Scores the whole pipeline on the held-out sets: route the question, write the answer from the routed topic
// with Omen's mind carried from reply to reply, then check both.
//   routed: the topic is one the question should reach (A, B, L) or beyond the chain (C, D)
//   intact: the written answer is word for word one of that topic's answers
// usage: node scripts/score-model.mjs build/<name>/weights.bin [runs] --topics build/<name>/topics.json
//        --heldout characters/<name>/heldout [--show] [--sets heldout4]
// Each set is a .txt of questions in buckets and a -labels.json naming the topics each question should reach.
import fs from "node:fs";
import path from "node:path";
import * as gru from "../web/gru.js";
import * as omen from "../web/omen.js";
import { classify, toBytes } from "../web/router.js";

const m = gru.parseModel(new Uint8Array(fs.readFileSync(process.argv[2])));
const runs = Number(process.argv[3]) || 3;
const show = process.argv.includes("--show");
const si = process.argv.indexOf("--sets");
const ti = process.argv.indexOf("--topics"), hi = process.argv.indexOf("--heldout");
if (ti < 0 || hi < 0) throw new Error("usage: node scripts/score-model.mjs <weights.bin> [runs] --topics <topics.json> --heldout <folder>");
const heldDir = process.argv[hi + 1];
const sets = si > 0 ? process.argv[si + 1].split(",") : fs.readdirSync(heldDir).filter((f) => f.endsWith(".txt")).sort().map((f) => f.slice(0, -4));
const topics = JSON.parse(fs.readFileSync(process.argv[ti + 1], "utf8"));
if (topics.length !== m.router.topics) throw new Error("topics.json does not match the blob");

let mind = new Int8Array(m.H), index = 0;
const rec = (i) => ({ index: i, slot: 400_000_000 + i * 977, lettersBefore: 12345, age: 99999, epoch: 900, slotIndex: 123456, slotsInEpoch: 432000, unix: 1_797_000_000 + i * 61, hashSlot: 400_000_000 + i * 977 - 1, bankHash: new Uint8Array(32).fill(i % 251) });
let total = { written: 0, intact: 0 };
for (const set of sets) {
  const lines = fs.readFileSync(path.join(heldDir, `${set}.txt`), "utf8").split("\n").filter(Boolean);
  const labels = JSON.parse(fs.readFileSync(path.join(heldDir, `${set}-labels.json`), "utf8"));
  const tally = {};
  for (let run = 0; run < runs; run++) {
    let bucket = "";
    for (const q of lines) {
      if (q.startsWith("#")) { const b = q.match(/^# ([A-Z]):/); if (b) bucket = b[1]; continue; }
      const r = classify(m.router, toBytes(q));
      const key = topics[r.topic].key;
      const want = bucket === "C" || bucket === "D" ? ["UNKNOWN"] : labels[q] || [];
      const routed = want.includes(key) || (bucket === "C" && (labels[q] || []).includes(key));
      const w = omen.writeReply(m, rec(index++), mind, r.topic);
      mind = process.env.NOMIND ? new Int8Array(m.H) : w.h;
      const intact = topics[r.topic].answers.includes(w.raw);
      const t = (tally[bucket] ||= { n: 0, routed: 0, intact: 0 });
      t.n++; t.routed += routed; t.intact += intact;
      total.written++; total.intact += intact;
      if (show && run === 0 && (!routed || !intact)) console.log(`${set} ${bucket} ${routed ? "   " : "-- "}${intact ? "   " : "XX "}${q} -> ${key}: ${w.text}`);
    }
  }
  console.log(`${set.padEnd(9)} ` + Object.entries(tally).map(([b, t]) => `${b} routed ${Math.round((100 * t.routed) / t.n)}%`).join("  "));
}
console.log(`answers written word for word: ${total.intact} of ${total.written} (${((100 * total.intact) / total.written).toFixed(1)}%)`);
