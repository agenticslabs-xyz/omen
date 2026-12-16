// Survey of the CRÉ tunes: time signatures, grid fit and pitch range relative to each tune's root.
// usage: node model/song/stats.mjs <cre_corpus folder>
import fs from "node:fs";
import path from "node:path";
import { readMidi } from "./midi.mjs";

const dir = process.argv[2];
const roots = new Map(fs.readFileSync(path.join(dir, "roots.csv"), "utf8").trim().split(/\r?\n/).slice(1).map((l) => { const [n, r] = l.split(","); return [n, +r]; }));
const sigs = {};
let offGrid = 0, total = 0, noRoot = 0, multi = 0;
const rel = {};
for (const f of fs.readdirSync(path.join(dir, "MIDI"))) {
  const m = readMidi(fs.readFileSync(path.join(dir, "MIDI", f)));
  const ts = m.timeSigs.map((t) => `${t.num}/${t.den}`);
  const key = [...new Set(ts)].join(",") || "none";
  sigs[key] = (sigs[key] || 0) + 1;
  if (new Set(ts).size > 1) multi++;
  const root = roots.get(f.replace(/\.mid$/, ""));
  if (root == null) noRoot++;
  const eighth = m.tpq / 2;
  for (const n of m.notes) {
    total++;
    if (n.on % eighth) offGrid++;
    if (root != null) {
      // Root-relative pitch, with the root placed in the octave starting at MIDI 60.
      const r = n.pitch - (60 + root);
      rel[r] = (rel[r] || 0) + 1;
    }
  }
}
console.log("time signatures", sigs, "tunes with several", multi, "without a root", noRoot);
console.log("notes", total, "off the eighth grid", offGrid, `${((100 * offGrid) / total).toFixed(1)}%`);
console.log("root-relative pitch counts", Object.entries(rel).sort((a, b) => a[0] - b[0]).map(([k, v]) => `${k}:${v}`).join(" "));
