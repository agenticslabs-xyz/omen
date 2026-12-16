// Turns the CRÉ tunes into training phrases for Omen's song head.
//
// Only tunes in duple time (4/4, 2/2, 2/4) are used, on an eighth-note grid. Each step is either a new note,
// written as its pitch relative to the tune's root, or "-" when the previous note carries on. Tunes are moved by
// whole octaves so their middle sits on the root. Phrases are 64 steps, 8 bars of 4/4, starting on a bar line.
//
// Every phrase also gets a class, the tune's mode and kind, which the song head learns a start state for.
//
// usage: node model/song/prep.mjs <cre_corpus folder> <out.json>
import fs from "node:fs";
import path from "node:path";
import { readMidi } from "./midi.mjs";

export const LOW = -5;    // lowest note, a fourth below the root
export const HIGH = 19;   // highest, an octave and a fifth above
export const HOLD = "-";
// Note tokens as letters, low to high, then the hold mark. The order is the vocabulary order on chain.
export const NOTE_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXY";
export const STEPS = 64;
export const MODES = ["MAJOR", "MIXOLYDIAN", "DORIAN", "MINOR"];
export const KINDS = ["REEL", "HORNPIPE", "POLKA"];

const [dir, outFile] = process.argv.slice(2);
if (!dir || !outFile) {
  console.error("usage: node model/song/prep.mjs <cre_corpus folder> <out.json>");
  process.exit(1);
}

const roots = new Map(fs.readFileSync(path.join(dir, "roots.csv"), "utf8").trim().split(/\r?\n/).slice(1).map((l) => { const [n, r] = l.split(","); return [n, +r]; }));

function mode(rel) {
  // Pitch class weights by duration decide the third and the seventh.
  const pc = new Array(12).fill(0);
  for (const { r, len } of rel) pc[((r % 12) + 12) % 12] += len;
  const major = pc[4] >= pc[3];
  const flat7 = pc[10] > pc[11];
  if (major) return flat7 ? 1 : 0;
  return pc[8] > pc[9] ? 3 : 2;
}

function kind(name, num, den) {
  const n = name.toLowerCase();
  if (n.includes("hornpipe")) return 1;
  if (n.includes("polka") || (num === 2 && den === 4)) return 2;
  return 0;
}

const out = { notes: NOTE_CHARS, hold: HOLD, low: LOW, steps: STEPS, modes: MODES, kinds: KINDS, phrases: [] };
const skipped = { meter: 0, offgrid: 0, short: 0 };
const classCount = {};
for (const f of fs.readdirSync(path.join(dir, "MIDI")).sort()) {
  const name = f.replace(/\.mid$/, "");
  const m = readMidi(fs.readFileSync(path.join(dir, "MIDI", f)));
  const ts = m.timeSigs[0] || { num: 4, den: 4 };
  const duple = (ts.num === 4 && ts.den === 4) || (ts.num === 2 && ts.den === 2) || (ts.num === 2 && ts.den === 4);
  if (!duple) { skipped.meter++; continue; }
  const eighth = m.tpq / 2;
  const barSteps = ts.num * (8 / ts.den);
  const notes = m.notes.map((n) => ({ ...n, on: n.on - 1, off: n.off - 1 }));
  const off = notes.filter((n) => n.on % eighth).length;
  if (off / notes.length > 0.15) { skipped.offgrid++; continue; }
  const grid = notes.filter((n) => n.on % eighth === 0);
  const root = roots.get(name);
  // Octave: move the tune so its median note is in the octave above the root.
  const sorted = grid.map((n) => n.pitch - (60 + root)).sort((a, b) => a - b);
  const shift = -12 * Math.floor(sorted[Math.floor(sorted.length / 2)] / 12);
  const total = Math.round(Math.max(...notes.map((n) => n.off)) / eighth);
  const seq = new Array(total).fill(HOLD);
  const rel = [];
  for (const n of grid) {
    let r = n.pitch - (60 + root) + shift;
    while (r < LOW) r += 12;
    while (r > HIGH) r -= 12;
    const s = n.on / eighth;
    if (s < total) seq[s] = NOTE_CHARS[r - LOW];
    rel.push({ r, len: n.off - n.on });
  }
  // Bar lines: ABC tunes end on a bar line, so the pickup is whatever is left over at the start.
  const phase = total % barSteps;
  const cls = mode(rel) * KINDS.length + kind(name, ts.num, ts.den);
  let n = 0;
  for (let s = phase; s + STEPS <= total; s += STEPS / 2) {
    const ph = seq.slice(s, s + STEPS).join("");
    if (ph[0] === HOLD) continue; // a phrase starts on a note
    out.phrases.push({ tune: name, cls, s: ph });
    n++;
  }
  if (!n) skipped.short++;
  classCount[cls] = (classCount[cls] || 0) + n;
}
fs.writeFileSync(outFile, JSON.stringify(out));
const tunes = new Set(out.phrases.map((p) => p.tune)).size;
console.log(`phrases ${out.phrases.length} from ${tunes} tunes, skipped`, skipped);
console.log("phrases per class", Object.entries(classCount).map(([c, v]) => `${MODES[Math.floor(c / 3)]}/${KINDS[c % 3]}:${v}`).join(" "));
console.log("examples\n" + out.phrases.slice(0, 4).map((p) => `${p.tune.padEnd(28)} ${p.s}`).join("\n"));
