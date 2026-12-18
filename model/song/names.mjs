// Sets the thresholds a model names its art by, from the pictures and songs real states give, so every adjective and
// noun group comes up. Then prints sample names. Rebuild the art blob after this (build_art.py reads names.json).
// usage: node model/song/names.mjs <art.bin> <states.json> [model/song/names.json]
import fs from "node:fs";
import { parseArt, draw, sing, pictureName, songName } from "../../web/art.js";

const [bin, statesFile, namesFile = new URL("./names.json", import.meta.url)] = process.argv.slice(2);
const art = parseArt(new Uint8Array(fs.readFileSync(bin)));
const states = JSON.parse(fs.readFileSync(statesFile, "utf8")).map((s) => Int8Array.from(s.h));
const size = art.pic.size, cells = size * size;

const pics = [], songs = [];
for (const h of states) {
  const px = draw(art.pic, h);
  let sb = 0, sk = 0, busy = 0;
  for (let i = 0; i < cells; i++) {
    sb += px[i] & 15;
    sk += px[i] >> 4;
    if (i % size !== 0 && Math.abs((px[i] & 15) - (px[i - 1] & 15)) >= 4) busy++;
  }
  pics.push({ px, b: Math.floor((sb * 16) / cells), k: Math.floor((sk * 16) / cells), busy });
  const s = sing(art, h);
  songs.push({ ...s, holds: s.notes.filter((c) => art.song.vocab[c] === "-").length });
}
const q = (xs, f) => { const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(f * s.length))]; };
const n = JSON.parse(fs.readFileSync(namesFile, "utf8"));
n.thresholds = {
  bright: [0.25, 0.5, 0.75].map((f) => q(pics.map((p) => p.b), f)),
  hue: [1 / 3, 2 / 3].map((f) => q(pics.map((p) => p.k), f)),
  busy: q(pics.map((p) => p.busy), 0.5),
  holds: q(songs.map((s) => s.holds), 0.5),
};
fs.writeFileSync(namesFile, JSON.stringify(n, null, 2) + "\n");
console.log("thresholds", JSON.stringify(n.thresholds));
// Sample names with the new thresholds.
const names = { ...art.names, ...n.thresholds, groups: art.names.groups };
const picNames = pics.map((p, i) => pictureName(names, p.px, size));
const songNames = songs.map((s, i) => songName(names, s.notes, art.song.vocab, s.cls, art.sng.C));
console.log("distinct picture names", new Set(picNames).size, "of", picNames.length, "| song names", new Set(songNames).size, "of", songNames.length);
console.log("pictures:", picNames.slice(0, 12).join(" / "));
console.log("songs:   ", songNames.slice(0, 12).join(" / "));
