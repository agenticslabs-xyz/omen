// Test vectors for program/tests/art.rs: model minds and the picture, song and names the reference gives.
// One line per case, fields split by "|":
// mind hex | slot | index | epoch | input hex | pixels hex | notes hex | mode | tonic | seed | picture name | song name
// usage: node model/song/vectors.mjs <art.bin> <states.json> <out.txt>
import fs from "node:fs";
import { parseArt, draw, sing, artInput, pictureName, songName } from "../../web/art.js";

const [bin, statesFile, out] = process.argv.slice(2);
const art = parseArt(new Uint8Array(fs.readFileSync(bin)));
const hex = (a) => Array.from(a, (v) => (v & 0xff).toString(16).padStart(2, "0")).join("");
const states = JSON.parse(fs.readFileSync(statesFile, "utf8"));
const lines = [];
for (let i = 0; i < 60; i++) {
  const H = states[0].h.length;
  const mind = Int8Array.from(i === 0 ? new Array(H).fill(0) : i === 1 ? new Array(H).fill(127) : i === 2 ? new Array(H).fill(-127) : states[(i * 61) % states.length].h);
  // Slots across the range, the largest included.
  const slot = i % 10 === 3 ? 18446744073709551615n : BigInt(400_000_000 + i * 7_919_993);
  const epoch = i % 10 === 4 || i % 10 === 3 ? 18446744073709551615n : BigInt(900 + i * 37);
  const index = i * 13 + 1;
  const h = artInput(mind, slot, index);
  const px = draw(art.pic, h);
  const s = sing(art, h);
  const pn = pictureName(art.names, px, art.pic.size);
  const sn = songName(art.names, s.notes, art.song.vocab, s.cls, art.sng.C);
  lines.push([hex(mind), slot, index, epoch, hex(h), hex(px), hex(s.notes), s.cls, s.tonic, s.seed, pn, sn].join("|"));
}
fs.writeFileSync(out, lines.join("\n") + "\n");
console.log(`${lines.length} vectors`);
for (const l of lines.slice(0, 8)) console.log(l.split("|").slice(10).join("  /  "));
