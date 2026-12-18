// Omen's art heads: it draws a picture and sings a phrase from the mind a question finds, then names them.
// Integer maths only. Must match program/src/art.rs bit for bit.
//
// Art blob, every part padded to 8 bytes:
//   "ART2" song length u32, song settings length u32, picture length u32, names length u32, pad u32
//   song: a GRU1 blob whose characters are notes (see gru.js)
//   "SNG1" section: how the song starts from Omen's state
//   "PIC1" section: the picture network
//   "NAM1" section: the words Omen names its art with
//
// SNG1: "SNG1" classes u16, steps u16, song H u16, mix i16 (Q8), class shift u8, mix shift u8, tonics u16,
//       Omen's H u16, then class projection i8 [classes][H], class offset i32 [classes], mix projection i8 [song H][H],
//       class start states i8 [classes][song H], tonics u8 [tonics] (MIDI root notes), labels [classes][16] ASCII
// PIC1: "PIC1" size u8, z u8, n1 u8, n2 u8, z shift u8, layer shifts u8 x3, Omen's H u16, mirror u8, pad,
//       then projection i8 [z][H], W1 i8 [n1][z + 3], b1 i16 [n1], W2 i8 [n2][n1], b2 i16 [n2],
//       W3 i8 [2][n2], b3 i16 [2], activation per unit u8 [n1 + n2] (0 sine, 1 bell, 2 tanh),
//       sine, bell and tanh tables i8 [512] each
// NAM1: "NAM1" groups u16, holds u8, pad u8, brightness thresholds u8 x3, colour thresholds u8 x2, pad u8, busy u16,
//       pad [8], then the groups, each a count u8 and that many words of a length u8 and ASCII. Padded to 8.
//       Groups: picture adjectives by brightness (4), picture nouns by colour and busyness (3 x 2), song adjectives
//       by mode (one per class), song nouns by contour and pace (3 x 2).

import * as gru from "./gru.js";

const FNV0 = 2166136261, FNVP = 16777619;

const pad8 = (n) => (n + 7) & ~7;

export function parseArt(blob) {
  const dv = new DataView(blob.buffer, blob.byteOffset, blob.byteLength);
  const tag = (o) => String.fromCharCode(...blob.subarray(o, o + 4));
  if (tag(0) !== "ART2") throw new Error("not an ART2 blob");
  const songLen = dv.getUint32(4, true), sngLen = dv.getUint32(8, true), picLen = dv.getUint32(12, true), namLen = dv.getUint32(16, true);
  if (24 + songLen + sngLen + picLen + namLen !== blob.length) throw new Error("art blob length mismatch");
  const song = gru.parseModel(blob.subarray(24, 24 + songLen));

  let p = 24 + songLen;
  if (tag(p) !== "SNG1") throw new Error("missing SNG1");
  const C = dv.getUint16(p + 4, true), steps = dv.getUint16(p + 6, true), hs = dv.getUint16(p + 8, true);
  const mix = dv.getInt16(p + 10, true), shiftC = blob[p + 12], shiftM = blob[p + 13], nTonics = dv.getUint16(p + 14, true);
  const H = dv.getUint16(p + 16, true);
  if (hs !== song.H) throw new Error("song H mismatch");
  let q = p + 24;
  const take = (n) => { const s = q; q += pad8(n); return s; };
  const i8 = (o, n) => new Int8Array(blob.buffer, blob.byteOffset + o, n);
  const pc = i8(take(C * H), C * H);
  const pb0 = take(C * 4), pcBias = Int32Array.from({ length: C }, (_, i) => dv.getInt32(pb0 + 4 * i, true));
  const pm = i8(take(hs * H), hs * H), e = i8(take(C * hs), C * hs);
  const tonics = blob.slice(take(nTonics), q - pad8(nTonics) + nTonics);
  const lb = take(C * 16);
  const labels = Array.from({ length: C }, (_, i) => String.fromCharCode(...blob.subarray(lb + 16 * i, lb + 16 * i + 16)).replace(/\0+$/, ""));
  if (q !== p + sngLen) throw new Error("SNG1 length mismatch");
  const sng = { C, steps, hs, mix, shiftC, shiftM, H, pc, pcBias, pm, e, tonics, labels };

  p += sngLen;
  const pic = parsePic(blob, p, picLen);
  const names = parseNames(blob.subarray(p + picLen, p + picLen + namLen), C);
  return { song, sng, pic, names };
}

export function parseNames(b, classes) {
  if (String.fromCharCode(...b.subarray(0, 4)) !== "NAM1") throw new Error("missing NAM1");
  const n = b[4] | (b[5] << 8);
  if (n !== 16 + classes) throw new Error("NAM1 group count");
  const groups = [];
  let p = 24;
  for (let g = 0; g < n; g++) {
    const count = b[p++];
    const words = [];
    for (let i = 0; i < count; i++) { const len = b[p++]; words.push(String.fromCharCode(...b.subarray(p, p + len))); p += len; }
    if (!count) throw new Error("empty NAM1 group");
    groups.push(words);
  }
  if (pad8(p) !== b.length) throw new Error("NAM1 length mismatch");
  return { holds: b[6], bright: [b[8], b[9], b[10]], hue: [b[11], b[12]], busy: b[14] | (b[15] << 8), groups };
}

// The picture section at offset p, len bytes long.
export function parsePic(blob, p, len) {
  const dv = new DataView(blob.buffer, blob.byteOffset, blob.byteLength);
  const tag = (o) => String.fromCharCode(...blob.subarray(o, o + 4));
  if (tag(p) !== "PIC1") throw new Error("missing PIC1");
  const size = blob[p + 4], Z = blob[p + 5], n1 = blob[p + 6], n2 = blob[p + 7];
  const sz = blob[p + 8], s1 = blob[p + 9], s2 = blob[p + 10], s3 = blob[p + 11];
  const pH = dv.getUint16(p + 12, true), mirror = blob[p + 14];
  let q = p + 16;
  const take = (n) => { const s = q; q += pad8(n); return s; };
  const i8 = (o, n) => new Int8Array(blob.buffer, blob.byteOffset + o, n);
  const i16s = (o, n) => Int16Array.from({ length: n }, (_, i) => dv.getInt16(o + 2 * i, true));
  const P = i8(take(Z * pH), Z * pH);
  const W1 = i8(take(n1 * (Z + 3)), n1 * (Z + 3));
  const b1 = i16s(take(n1 * 2), n1);
  const W2 = i8(take(n2 * n1), n2 * n1);
  const b2 = i16s(take(n2 * 2), n2);
  const W3 = i8(take(2 * n2), 2 * n2);
  const b3 = i16s(take(4), 2);
  const act = blob.slice(take(n1 + n2), q - pad8(n1 + n2) + n1 + n2);
  const luts = [i8(take(512), 512), i8(take(512), 512), i8(take(512), 512)];
  if (q !== p + len) throw new Error("PIC1 length mismatch");
  return { size, Z, n1, n2, sz, s1, s2, s3, H: pH, mirror, P, W1, b1, W2, b2, W3, b3, act, luts };
}

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

// ---- the state the art reads ----

// The mind the question found, with a little noise from the slot and the reply number, so two questions asked of the
// same mind still get their own picture and song.
export function artInput(mind, slot, index) {
  let x = ((Number(BigInt(slot) & 0xffffffffn) ^ Math.imul(index >>> 0, 0x85ebca6b) ^ 0x27d4eb2f) >>> 0);
  const out = new Int8Array(mind.length);
  for (let k = 0; k < mind.length; k++) {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
    const noise = ((x >>> 24) << 24 >> 24) >> 3;
    out[k] = clamp(mind[k] + noise, -127, 127);
  }
  return out;
}

// ---- names ----

const NAME_MAX = 32;
const word = (g, k) => g[k % g.length];

// Names hold words only: a reply often gives the slot already, so a number in the name would repeat it.
function compose(adj, noun, form) {
  return `${form === 1 || form === 3 ? "THE " : ""}${form < 2 ? adj + " " : ""}${noun}`.slice(0, NAME_MAX);
}

// The picture's name, from how bright and busy it is, its colour and a hash of its dots.
export function pictureName(names, px, size) {
  let sb = 0, sk = 0, busy = 0, h = FNV0;
  for (let i = 0; i < size * size; i++) {
    const p = px[i];
    sb += p & 15;
    sk += p >> 4;
    if (i % size !== 0 && Math.abs((p & 15) - (px[i - 1] & 15)) >= 4) busy++;
    h = Math.imul(h ^ p, FNVP) >>> 0;
  }
  const cells = size * size;
  const b = Math.floor((sb * 16) / cells), k = Math.floor((sk * 16) / cells);
  const bright = names.bright.filter((t) => b >= t).length;
  const hue = names.hue.filter((t) => k >= t).length;
  const isBusy = busy >= names.busy ? 1 : 0;
  const adj = word(names.groups[bright], h >>> 8);
  const noun = word(names.groups[4 + hue * 2 + isBusy], h >>> 16);
  return compose(adj, noun, h >>> 30);
}

// The song's name, from its mode, whether it ends higher or lower than it starts, how many holds it has and a hash of
// its notes. Letters in the song's vocabulary are pitches and "-" holds the note before.
export function songName(names, notes, vocab, cls, classes) {
  let first = -1, last = -1, holds = 0, h = FNV0;
  for (const c of notes) {
    const ch = vocab[c] ?? "-";
    if (ch === "-") holds++;
    else { if (first < 0) first = ch.charCodeAt(0); last = ch.charCodeAt(0); }
    h = Math.imul(h ^ c, FNVP) >>> 0;
  }
  const contour = last - first > 2 ? 0 : first - last > 2 ? 1 : 2;
  const slow = holds >= names.holds ? 1 : 0;
  const adj = word(names.groups[10 + Math.min(cls, classes - 1)], h >>> 8);
  const noun = word(names.groups[10 + classes + contour * 2 + slow], h >>> 16);
  return compose(adj, noun, h >>> 30);
}

// Table lookup for one unit. A sine repeats, so its index wraps; the others hold at their ends.
function look(pic, kind, v) {
  const t = pic.luts[kind];
  return kind === 0 ? t[v & 511] : t[clamp(v + 256, 0, 511)];
}

// ---- picture ----

// What the picture takes from Omen's state: z numbers, each a fixed mix of all of it.
export function picLatent(pic, h) {
  const { Z, H, P } = pic;
  const z = new Int32Array(Z);
  for (let k = 0; k < Z; k++) {
    let s = 0;
    for (let j = 0; j < H; j++) s += P[k * H + j] * h[j];
    z[k] = clamp(s >> pic.sz, -127, 127);
  }
  return z;
}

// The first layer's part that is the same for every pixel.
function layerBase(pic, z) {
  const { Z, n1, W1, b1 } = pic;
  const base = new Int32Array(n1);
  for (let k = 0; k < n1; k++) {
    let s = b1[k];
    for (let i = 0; i < Z; i++) s += W1[k * (Z + 3) + i] * z[i];
    base[k] = s;
  }
  return base;
}

export const coord = (i, size) => (2 * i - (size - 1)) * Math.floor(128 / size);

// One pixel: brightness 0 to 15 in the low four bits, colour 0 to 15 in the high four.
function pixel(pic, base, x, y, a1, a2) {
  const { Z, n1, n2, W1, W2, b2, W3, b3, act } = pic;
  const xi = pic.mirror ? Math.abs(x) : x;
  const r = Math.min(127, (x * x + y * y) >> 7);
  for (let k = 0; k < n1; k++) {
    const w = k * (Z + 3) + Z;
    a1[k] = look(pic, act[k], (base[k] + W1[w] * xi + W1[w + 1] * y + W1[w + 2] * r) >> pic.s1);
  }
  for (let k = 0; k < n2; k++) {
    let s = b2[k];
    for (let i = 0; i < n1; i++) s += W2[k * n1 + i] * a1[i];
    a2[k] = look(pic, act[n1 + k], s >> pic.s2);
  }
  const out = [0, 0];
  for (let o = 0; o < 2; o++) {
    let s = b3[o];
    for (let i = 0; i < n2; i++) s += W3[o * n2 + i] * a2[i];
    out[o] = (look(pic, 2, s >> pic.s3) + 128) >> 4;
  }
  return (out[1] << 4) | out[0];
}

// Rows [from, to) of the picture for a state. The program draws a few rows per transaction the same way.
export function drawRows(pic, h, from, to, into = new Uint8Array(pic.size * pic.size)) {
  const base = layerBase(pic, picLatent(pic, h));
  const a1 = new Int32Array(pic.n1), a2 = new Int32Array(pic.n2);
  for (let row = from; row < to; row++) {
    const y = coord(row, pic.size);
    for (let col = 0; col < pic.size; col++) into[row * pic.size + col] = pixel(pic, base, coord(col, pic.size), y, a1, a2);
  }
  return into;
}

export const draw = (pic, h) => drawRows(pic, h, 0, pic.size);

// ---- song ----

// How a song starts from Omen's state: a class (the tune's mode) picked by a fixed projection, that class's start
// state with a mix of the whole state added, a seed from the state's bytes and a key.
export function songStart(art, h) {
  const { sng } = art;
  const { C, H, hs, pc, pm, e } = sng;
  let cls = 0, best = -Infinity;
  for (let c = 0; c < C; c++) {
    let s = 0;
    for (let j = 0; j < H; j++) s += pc[c * H + j] * h[j];
    s = (s >> sng.shiftC) + sng.pcBias[c];
    if (s > best) { best = s; cls = c; }
  }
  const h0 = new Int8Array(hs);
  for (let k = 0; k < hs; k++) {
    let s = 0;
    for (let j = 0; j < H; j++) s += pm[k * H + j] * h[j];
    const m = clamp(s >> sng.shiftM, -127, 127);
    h0[k] = clamp(e[cls * hs + k] + ((m * sng.mix) >> 8), -127, 127);
  }
  let seed = FNV0;
  for (let j = 0; j < H; j++) seed = Math.imul(seed ^ (h[j] & 0xff), FNVP) >>> 0;
  if (seed === 0) seed = 1;
  const tonic = sng.tonics[(seed >>> 8) % sng.tonics.length];
  return { cls, h0, seed, tonic };
}

// Sings `n` notes from a song state. The first note of a song may not be a hold.
export function singSteps(art, h, rng, n, first) {
  const song = art.song;
  const hold = song.vocab.indexOf("-");
  const notes = [];
  for (let i = 0; i < n; i++) {
    let c;
    [c, rng] = gru.sample(song, h, song.tauDefault, rng, first && i === 0 ? hold : -1);
    notes.push(c);
    h = gru.step(song, c, h);
  }
  return { notes, h, rng };
}

export function sing(art, h) {
  const st = songStart(art, h);
  const { notes } = singSteps(art, st.h0, st.seed, art.sng.steps, true);
  return { ...st, notes };
}

// Notes as MIDI pitches and lengths in eighths, for playing. Token "A" is a fourth below the tonic.
export function melody(art, notes, tonic) {
  const out = [];
  for (const c of notes) {
    const ch = art.song.vocab[c];
    if (ch === "-") { if (out.length) out[out.length - 1].len++; continue; }
    out.push({ pitch: tonic + (ch.charCodeAt(0) - 65) - 5, len: 1 });
  }
  return out;
}
