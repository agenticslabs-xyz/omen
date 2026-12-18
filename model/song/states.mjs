// States the art heads read, for training the song head and tuning the picture head: with ART=1, the mind a request
// to draw or sing finds (with the program's slot noise), otherwise the model's final states after real answers.
// Each answer starts from the state the previous one left, as the mind does on chain.
// The art only runs after a request to draw or sing, so with ART=1 about a third of the questions are such requests and
// only their states are kept. The mind still moves through every other answer in between.
// usage: [ART=1] node model/song/states.mjs <omen weights .bin> <count> <out.json>
import fs from "node:fs";
import * as gru from "../../web/gru.js";
import { writeReply } from "../../web/omen.js";
import { artInput } from "../../web/art.js";

const [bin, count = "2000", outFile] = process.argv.slice(2);
const m = gru.parseModel(new Uint8Array(fs.readFileSync(bin)));
let mind = new Int8Array(m.H);
const rec = { slot: 400_000_000, index: 0, lettersBefore: 0, age: 1000, epoch: 900, slotIndex: 1000, slotsInEpoch: 432000, unix: 1_780_000_000, hashSlot: 399_999_999, bankHash: new Uint8Array(32), lead: 50 };
const states = [];
const t0 = Date.now();
const artOnly = process.env.ART === "1";
const art = ["DRAW", "SING", "DRAW AND SING"].map((l) => m.router.labels.indexOf(l));
if (artOnly && art.includes(-1)) throw new Error("these weights have no DRAW or SING topic");
for (let i = 0; states.length < +count; i++) {
  rec.index = i;
  rec.slot += 37 + (i * 7919) % 500;
  const u = (i * 2654435761) >>> 0;
  const topic = artOnly && u % 3 === 0 ? art[(u >>> 8) % 3] : u % m.router.topics;
  const r = writeReply(m, rec, mind, topic);
  // The art heads read the mind the question finds, with the slot noise the program adds, before the model writes.
  if (!artOnly || art.includes(topic)) states.push({ topic, label: m.router.labels[topic], text: r.text.slice(0, 60), h: Array.from(artOnly ? artInput(mind, rec.slot, rec.index) : r.h) });
  mind = r.h;
  // Now and then the mind is fresh, as after a new model.
  if (i % 97 === 96) mind = new Int8Array(m.H);
}
fs.writeFileSync(outFile, JSON.stringify(states));
console.log(`${states.length} states in ${((Date.now() - t0) / 1000).toFixed(0)}s`, states.slice(0, 3).map((s) => s.text));
