// Sings from real states with the integer reference and compares the songs to the training tunes.
// usage: node model/song/check.mjs <art.bin> <states.json> <phrases.json>
import fs from "node:fs";
import { parseArt, sing, draw } from "../../web/art.js";

const [bin, statesFile, phrasesFile] = process.argv.slice(2);
const art = parseArt(new Uint8Array(fs.readFileSync(bin)));
const states = JSON.parse(fs.readFileSync(statesFile, "utf8")).slice(0, 300).map((s) => Int8Array.from(s.h));
const data = JSON.parse(fs.readFileSync(phrasesFile, "utf8"));
const SCALES = [[0, 2, 4, 5, 7, 9, 11], [0, 2, 4, 5, 7, 9, 10], [0, 2, 3, 5, 7, 9, 10], [0, 2, 3, 5, 7, 8, 10]];

function stats(seqs) {
  let notes = 0, holds = 0, inScale = 0, leap = 0, steps = 0, ends = 0;
  for (const { s, mode } of seqs) {
    let prev = null;
    for (const ch of s) {
      if (ch === "-") { holds++; continue; }
      const r = ch.charCodeAt(0) - 65 - 5;
      notes++;
      if (SCALES[mode].includes(((r % 12) + 12) % 12)) inScale++;
      if (prev != null) { steps++; if (Math.abs(r - prev) > 7) leap++; }
      prev = r;
    }
    if ([0, 7, 12].includes(prev)) ends++;
  }
  return { holdShare: (holds / (holds + notes)).toFixed(2), inScale: (inScale / notes).toFixed(3), bigLeaps: (leap / steps).toFixed(3), endOnRootOrFifth: (ends / seqs.length).toFixed(2) };
}

const sung = states.map((h) => { const r = sing(art, h); return { s: r.notes.map((c) => art.song.vocab[c]).join(""), mode: r.cls, tonic: r.tonic }; });
const real = data.phrases.map((p) => ({ s: p.s, mode: Math.floor(p.cls / 3) }));
console.log("real tunes ", stats(real));
console.log("model sings ", stats(sung));
console.log("modes", art.sng.labels.map((l, i) => `${l} ${sung.filter((x) => x.mode === i).length}`).join(", "), "distinct", new Set(sung.map((x) => x.s)).size, "of", sung.length);
for (const x of sung.slice(0, 6)) console.log(art.sng.labels[x.mode].padEnd(10), x.s);
// Close states should still differ: the same answer from a slightly different mind.
const a = Int8Array.from(states[0]), b = Int8Array.from(states[0]); b[3] = Math.max(-127, b[3] - 8);
const pa = draw(art.pic, a), pb = draw(art.pic, b);
let diff = 0; for (let i = 0; i < pa.length; i++) diff += pa[i] !== pb[i];
console.log("one number nudged by 8: pixels changed", diff, "song changed", sing(art, a).notes.join() !== sing(art, b).notes.join());
