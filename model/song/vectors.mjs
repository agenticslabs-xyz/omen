// Test vectors for program/tests/art.rs: Omen states and the picture, song, mode and key the reference gives.
// One line per state: state hex | pixels hex | notes hex | mode tonic seed.
// usage: node model/song/vectors.mjs <art.bin> <states.json> <out.txt>
import fs from "node:fs";
import { parseArt, draw, sing } from "../../web/art.js";

const [bin, statesFile, out] = process.argv.slice(2);
const art = parseArt(new Uint8Array(fs.readFileSync(bin)));
const hex = (a) => Array.from(a, (v) => (v & 0xff).toString(16).padStart(2, "0")).join("");
const states = JSON.parse(fs.readFileSync(statesFile, "utf8"));
const lines = [];
for (let i = 0; i < 40; i++) {
  const h = Int8Array.from(i === 0 ? new Array(states[0].h.length).fill(0) : i === 1 ? states[0].h.map(() => 127) : i === 2 ? states[0].h.map(() => -127) : states[(i * 61) % states.length].h);
  const s = sing(art, h);
  lines.push(`${hex(h)} ${hex(draw(art.pic, h))} ${hex(s.notes)} ${s.cls} ${s.tonic} ${s.seed}`);
}
fs.writeFileSync(out, lines.join("\n") + "\n");
console.log(`${lines.length} vectors`);
