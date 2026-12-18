// Checks web/gru.js, web/router.js and web/omen.js against the vectors quant_topic.py wrote next to a weights blob,
// and routes a few questions. usage: node scripts/check-model.mjs build/<name>/weights.bin
import fs from "node:fs";
import * as gru from "../web/gru.js";
import * as omen from "../web/omen.js";
import { classify, toBytes } from "../web/router.js";

const file = process.argv[2];
const m = gru.parseModel(new Uint8Array(fs.readFileSync(file)));
const v = JSON.parse(fs.readFileSync(file.replace(/\.bin$/, ".vectors.json"), "utf8"));
let ok = true;
for (const t of v.vectors) {
  const r = omen.writeReply({ ...m, tauDefault: t.tau }, { index: 0, slot: 0, epoch: 0, slotIndex: 0, slotsInEpoch: 432000, unix: 0, hashSlot: 0, bankHash: new Uint8Array(32), lettersBefore: 0, age: 0 }, new Int8Array(m.H), t.topic, t.seed);
  const same = r.raw === t.out && r.h.every((x, i) => x === t.h[i]);
  ok &&= same;
  console.log(`topic ${t.topic} seed ${t.seed}: ${same ? "match" : "MISMATCH"}  ${r.raw.slice(0, 90)}`);
}
for (const q of ["who are you", "what slot is it", "how do i bake bread", "WHAT TIME IS IT??", "", "!!!"]) {
  const r = classify(m.router, toBytes(q));
  console.log(`${JSON.stringify(q)} -> ${m.router.labels[r.topic]} (lead ${r.margin})`);
}
console.log(ok ? "ALL MATCH" : "MISMATCH");
process.exitCode = ok ? 0 : 1;
