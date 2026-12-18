// What a wallet shows for a piece of a model's collection: the metadata, the picture as a PNG in the dots the site draws,
// a song as a dotted note over its melody and a WAV. Built from the evidence in the absorb transaction's logs, so it shows exactly what
// the program made. Runs in Workers, Node and browsers.

import { melody } from "./art.js";

const PURPLE = [140, 92, 250], BLUE = [59, 115, 250], CYAN = [33, 212, 237];
const BG = [6, 7, 12];
export function colour(k) {
  const [a, b, t] = k < 0.5 ? [PURPLE, BLUE, k * 2] : [BLUE, CYAN, (k - 0.5) * 2];
  return a.map((v, i) => Math.round(v + (b[i] - v) * t));
}

// ---- drawing ----

function canvas(w, h) {
  const px = new Float32Array(w * h * 3);
  for (let i = 0; i < w * h; i++) px.set(BG, i * 3);
  const blend = (x, y, c, a) => {
    if (a <= 0 || x < 0 || y < 0 || x >= w || y >= h) return;
    const o = (y * w + x) * 3;
    for (let k = 0; k < 3; k++) px[o + k] += (c[k] - px[o + k]) * Math.min(1, a);
  };
  return {
    w, h, px,
    // A dot with a soft edge one pixel wide.
    circle(cx, cy, r, c, a) {
      for (let y = Math.floor(cy - r - 1); y <= Math.ceil(cy + r + 1); y++)
        for (let x = Math.floor(cx - r - 1); x <= Math.ceil(cx + r + 1); x++) {
          const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
          blend(x, y, c, a * Math.max(0, Math.min(1, r - d + 0.5)));
        }
    },
    // A bar with round ends.
    bar(x0, x1, cy, r, c, a) {
      for (let y = Math.floor(cy - r - 1); y <= Math.ceil(cy + r + 1); y++)
        for (let x = Math.floor(x0 - 1); x <= Math.ceil(x1 + 1); x++) {
          const px0 = Math.max(x0 + r, Math.min(x1 - r, x + 0.5));
          const d = Math.hypot(x + 0.5 - px0, y + 0.5 - cy);
          blend(x, y, c, a * Math.max(0, Math.min(1, r - d + 0.5)));
        }
    },
    rgb() {
      return Uint8Array.from(px, (v) => Math.max(0, Math.min(255, Math.round(v))));
    },
  };
}

// The picture: each dot's size and light from its brightness, its colour from its colour value. Same as the site.
export function pictureRgb(px, size = 32, S = 512) {
  const cv = canvas(S, S);
  const cell = S / size;
  for (let r = 0; r < size; r++)
    for (let c = 0; c < size; c++) {
      const v = px[r * size + c];
      const b = (v & 15) / 15;
      cv.circle((c + 0.5) * cell, (r + 0.5) * cell, cell * (0.1 + 0.34 * b), colour((v >> 4) / 15), 0.18 + 0.82 * b);
    }
  return cv;
}

// A song as a picture in the same 32 by 32 dots: a pair of beamed notes, with the melody traced faintly behind it.
// Each column of the trace is two steps of the song, lit at the height of the note sounding then. at is the note
// playing now, or -1, and its part of the trace is lit fully. Returns dot values like a picture: colour << 4 | light.
const RANGE = 24;
export function notesOf(vocab, notes) {
  const out = [];
  notes.forEach((c, pos) => {
    const ch = vocab[c];
    if (ch === "-") { if (out.length) out[out.length - 1].len++; }
    else out.push({ pos, len: 1, k: ch.charCodeAt(0) - 65 });
  });
  return out;
}

// The note glyph, in grid units with dot centres at whole numbers plus a half.
function inNote(x, y) {
  const head = (cx, cy) => {
    const dx = x - cx, dy = y - cy, c = Math.cos(-0.38), s = Math.sin(-0.38);
    const u = dx * c - dy * s, v = dx * s + dy * c;
    return (u / 4.1) ** 2 + (v / 2.9) ** 2 <= 1;
  };
  if (head(9.6, 24.2) || head(22.6, 21.2)) return true;
  if (x >= 12.4 && x <= 14.2 && y >= 7 && y <= 23.4) return true;
  if (x >= 25.4 && x <= 27.2 && y >= 4 && y <= 20.4) return true;
  // The beam, sloping up from the first stem to the second.
  const top = 7 - ((x - 12.4) / (27.2 - 12.4)) * 3;
  return x >= 12.4 && x <= 27.2 && y >= top && y <= top + 3.6;
}

export function songDots(vocab, notes, steps = 64, at = -1) {
  const size = 32, px = new Uint8Array(size * size);
  const SS = 6;
  for (let r = 0; r < size; r++)
    for (let c = 0; c < size; c++) {
      let hit = 0;
      for (let i = 0; i < SS; i++) for (let j = 0; j < SS; j++) hit += inNote(c + (j + 0.5) / SS, r + (i + 0.5) / SS);
      const light = Math.round((hit / (SS * SS)) * 15);
      if (light) px[r * size + c] = (Math.round(Math.max(0, Math.min(1, (c - 6 + r - 4) / 44)) * 15) << 4) | light;
    }
  // The trace: the note sounding at the start of each column, joined to the column before it.
  const list = notesOf(vocab, notes);
  const per = steps / size;
  let prev = -1;
  for (let c = 0; c < size; c++) {
    const p = c * per;
    const i = list.findLastIndex((n) => n.pos <= p);
    if (i < 0) continue;
    const r = Math.round(29 - (list[i].k / RANGE) * 26);
    const light = i === at ? 15 : 4, colourAt = Math.round((p / steps) * 15) << 4;
    const [r0, r1] = prev < 0 ? [r, r] : [Math.min(r, prev), Math.max(r, prev)];
    for (let y = r0; y <= r1; y++) {
      const o = y * size + c, l = y === r ? light : Math.min(light, 3);
      if ((px[o] & 15) < l) px[o] = colourAt | l;
    }
    prev = r;
  }
  return px;
}

export function songRgb(vocab, notes, steps = 64, S = 512) {
  return pictureRgb(songDots(vocab, notes, steps), 32, S);
}

// The collection's own picture: a ring of dots in Omen's colours.
export function collectionRgb(S = 512) {
  const size = 32, cv = canvas(S, S), cell = S / size;
  for (let r = 0; r < size; r++)
    for (let c = 0; c < size; c++) {
      const x = (c + 0.5) / size - 0.5, y = (r + 0.5) / size - 0.5;
      const d = Math.hypot(x, y);
      const b = Math.max(0, 1 - Math.abs(d - 0.3) / 0.14);
      if (b <= 0.02) continue;
      const k = (Math.atan2(y, x) / Math.PI + 1) / 2;
      cv.circle((c + 0.5) * cell, (r + 0.5) * cell, cell * (0.1 + 0.34 * b), colour(Math.abs(k * 2 - 1)), 0.18 + 0.82 * b);
    }
  return cv;
}

// ---- PNG ----

const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
function crc32(...parts) {
  let c = 0xffffffff;
  for (const p of parts) for (let i = 0; i < p.length; i++) c = CRC[(c ^ p[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
async function zlib(data) {
  const s = new Blob([data]).stream().pipeThrough(new CompressionStream("deflate"));
  return new Uint8Array(await new Response(s).arrayBuffer());
}
function chunk(type, data) {
  const out = new Uint8Array(12 + data.length);
  const v = new DataView(out.buffer);
  v.setUint32(0, data.length);
  const t = new TextEncoder().encode(type);
  out.set(t, 4);
  out.set(data, 8);
  v.setUint32(8 + data.length, crc32(t, data));
  return out;
}
export async function png(cv) {
  const { w, h } = cv;
  const rgb = cv.rgb();
  const raw = new Uint8Array(h * (1 + w * 3));
  for (let y = 0; y < h; y++) raw.set(rgb.subarray(y * w * 3, (y + 1) * w * 3), y * (1 + w * 3) + 1);
  const ihdr = new Uint8Array(13);
  const v = new DataView(ihdr.buffer);
  v.setUint32(0, w);
  v.setUint32(4, h);
  ihdr.set([8, 2, 0, 0, 0], 8);
  const parts = [Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10), chunk("IHDR", ihdr), chunk("IDAT", await zlib(raw)), chunk("IEND", new Uint8Array())];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

// ---- sound ----

// The song as a 16-bit mono WAV, with the soft plucked tone the site plays: a triangle and a quiet sine an octave up.
const EIGHTH = 0.16;
export function wav(art, notes, tonic, rate = 22050) {
  const tune = melody(art, notes, tonic);
  const total = tune.reduce((n, x) => n + x.len, 0) * EIGHTH + 0.4;
  const n = Math.ceil(total * rate);
  const buf = new Float32Array(n);
  let t = 0.05;
  for (const note of tune) {
    const f = 440 * 2 ** ((note.pitch - 69) / 12);
    const len = note.len * EIGHTH, decay = Math.max(0.12, len * 0.95);
    const i0 = Math.floor(t * rate), i1 = Math.min(n, Math.floor((t + len + 0.05) * rate));
    for (let i = i0; i < i1; i++) {
      const s = i / rate - t;
      const env = s < 0.012 ? s / 0.012 : Math.exp((-6.9 * (s - 0.012)) / decay);
      const ph = (f * s) % 1;
      const tri = 4 * Math.abs(ph - 0.5) - 1;
      buf[i] += env * (0.16 * tri + 0.035 * Math.sin(2 * Math.PI * 2 * f * s));
    }
    t += len;
  }
  const out = new Uint8Array(44 + n * 2);
  const v = new DataView(out.buffer);
  const str = (o, s) => [...s].forEach((c, i) => (out[o + i] = c.charCodeAt(0)));
  str(0, "RIFF"); v.setUint32(4, 36 + n * 2, true); str(8, "WAVE"); str(12, "fmt ");
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); str(36, "data"); v.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, buf[i] * 2.4)) * 32767, true);
  return out;
}

// ---- metadata ----

// The names a wallet shows. collection must match COLLECTION_NAME in program/src/gallery.rs, which the program writes
// into the collection on chain. The relayer sets these from NAME, COLLECTION_NAME and SYMBOL.
export const BRAND = { name: "Omen-1", collection: "OMEN-1", symbol: "OMEN" };

// base: where the metadata lives, such as https://omen.agenticslabs.xyz/nft. ev: the parsed evidence. name: the
// piece's name on chain. modes: the song GRU's mode names. evidence: the absorb transaction.
export function metadata({ base, site, mind, index, ev, name, modes, evidence, cluster = "devnet", brand = BRAND }) {
  const a = ev.art;
  const kind = a.draws && a.sings ? "Picture and song" : a.draws ? "Picture" : "Song";
  const path = `${base}/${mind}/${index}`;
  const image = { uri: `${path}.png`, type: "image/png" };
  const audio = a.sings ? { uri: `${path}.wav`, type: "audio/wav" } : null;
  const made = a.draws && a.sings ? "drew and sang" : a.draws ? "drew" : "sang";
  const attrs = [{ trait_type: "Kind", value: kind }];
  if (a.draws) attrs.push({ trait_type: "Picture", value: a.picName });
  if (a.sings) attrs.push({ trait_type: "Song", value: a.songName }, { trait_type: "Mode", value: modes?.[a.mode] ?? String(a.mode) });
  attrs.push({ trait_type: "Reply", value: `#${index}` }, { trait_type: "Slot", value: String(ev.slot) });
  if (evidence) attrs.push({ trait_type: "Evidence", value: evidence });
  return {
    name,
    symbol: brand.symbol,
    description: `${brand.name} ${made} this on Solana ${cluster} for reply #${index}, in slot ${ev.slot}. Every ${a.draws && a.sings ? "dot and note" : a.draws ? "dot" : "note"} was worked out in a transaction, and the evidence is in the logs of ${evidence ? `transaction ${evidence}` : "its absorb transaction"}.`,
    image: image.uri,
    ...(audio ? { animation_url: audio.uri } : {}),
    external_url: site,
    attributes: attrs,
    properties: { category: audio && !a.draws ? "audio" : "image", files: audio ? [image, audio] : [image] },
  };
}

export function collectionMetadata({ base, site, cluster = "devnet", brand = BRAND }) {
  return {
    name: brand.collection,
    symbol: brand.symbol,
    description: `Pictures and songs ${brand.name} made on Solana ${cluster} for the people who asked. Each one is named by ${brand.name} and numbered in the order it was minted.`,
    image: `${base}/collection.png`,
    external_url: site,
    properties: { category: "image", files: [{ uri: `${base}/collection.png`, type: "image/png" }] },
  };
}
