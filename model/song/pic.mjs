// Builds the picture section (PIC1) of the art blob. Its weights are fixed and seeded, not trained: a small
// pattern network turns any state into a picture, and nearby states give related pictures.
// usage: node model/song/pic.mjs <states.json> <out.pic> [sheet.png]
import fs from "node:fs";
import zlib from "node:zlib";
import { parsePic, draw } from "../../web/art.js";

export const PIC = { seed: 11, size: 32, Z: 8, n1: 16, n2: 16, sz: 10, s1: 7, s2: 8, s3: 8, mirror: 1, wz: 0.6, wxy: 0.9, w2: 0.9, w3: 1.0, w3h: 0.5, bb: 0 };

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function buildPic(o = PIC, H = 176) {
  const r = rng(o.seed);
  const gauss = () => (r() + r() + r() + r() - 2) * 1.73; // about unit spread
  const i8 = (s) => Math.max(-127, Math.min(127, Math.round(gauss() * 60 * s)));
  const parts = [];
  const put = (arr, Type) => {
    const b = new Uint8Array(new Type(arr).buffer);
    parts.push(b, new Uint8Array((8 - (b.length % 8)) % 8));
  };
  const head = new Uint8Array(16);
  head.set([80, 73, 67, 49]); // PIC1
  head.set([o.size, o.Z, o.n1, o.n2, o.sz, o.s1, o.s2, o.s3], 4);
  new DataView(head.buffer).setUint16(12, H, true);
  head[14] = o.mirror;
  parts.push(head);
  put(Array.from({ length: o.Z * H }, () => i8(1)), Int8Array);
  const W1 = [];
  for (let k = 0; k < o.n1; k++) {
    for (let i = 0; i < o.Z; i++) W1.push(i8(o.wz));
    for (let i = 0; i < 3; i++) W1.push(i8(o.wxy));
  }
  put(W1, Int8Array);
  put(Array.from({ length: o.n1 }, () => Math.round(gauss() * 2000)), Int16Array);
  put(Array.from({ length: o.n2 * o.n1 }, () => i8(o.w2)), Int8Array);
  put(Array.from({ length: o.n2 }, () => Math.round(gauss() * 2000)), Int16Array);
  put([...Array.from({ length: o.n2 }, () => i8(o.w3)), ...Array.from({ length: o.n2 }, () => i8(o.w3h))], Int8Array);
  put([o.bb, 0], Int16Array);
  put(Array.from({ length: o.n1 + o.n2 }, (_, k) => k % 3), Uint8Array);
  const xs = Array.from({ length: 512 }, (_, i) => (i - 256) / 64);
  put(xs.map((x) => Math.round(127 * Math.sin(Math.PI * x))), Int8Array);
  put(xs.map((x) => Math.round(127 * (2 * Math.exp(-x * x) - 1))), Int8Array);
  put(xs.map((x) => Math.round(127 * Math.tanh(x))), Int8Array);
  const len = parts.reduce((a, b) => a + b.length, 0);
  const out = new Uint8Array(len);
  let p = 0;
  for (const b of parts) { out.set(b, p); p += b.length; }
  return out;
}

// ---- contact sheet ----

const PURPLE = [0.55, 0.36, 0.98], BLUE = [0.23, 0.45, 0.98], CYAN = [0.13, 0.83, 0.93];
export function colour(hue) {
  const k = hue / 15;
  const [a, b, t] = k < 0.5 ? [PURPLE, BLUE, k * 2] : [BLUE, CYAN, (k - 0.5) * 2];
  return a.map((v, i) => v + (b[i] - v) * t);
}

function png(w, h, rgb) {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 3 + 1)] = 0;
    rgb.copy(raw, y * (w * 3 + 1) + 1, y * w * 3, (y + 1) * w * 3);
  }
  const crcT = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (b) => { let c = 0xffffffff; for (const x of b) c = crcT[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

// Each pixel as a dot: its size and light from the brightness, its colour from the hue.
export function sheet(pic, states, cols = 8, cell = 6) {
  const S = pic.size * cell, gap = 12;
  const rows = Math.ceil(states.length / cols);
  const W = cols * (S + gap) + gap, Hh = rows * (S + gap) + gap;
  const rgb = Buffer.alloc(W * Hh * 3, 10);
  states.forEach((h, n) => {
    const px = draw(pic, h);
    const ox = gap + (n % cols) * (S + gap), oy = gap + Math.floor(n / cols) * (S + gap);
    for (let i = 0; i < pic.size * pic.size; i++) {
      const b = (px[i] & 15) / 15, c = colour(px[i] >> 4);
      const cx = ox + (i % pic.size) * cell + cell / 2, cy = oy + Math.floor(i / pic.size) * cell + cell / 2;
      const rad = 0.5 + b * (cell / 2 - 0.3);
      for (let y = Math.floor(cy - cell / 2); y < cy + cell / 2; y++)
        for (let x = Math.floor(ox + (i % pic.size) * cell); x < ox + ((i % pic.size) + 1) * cell; x++) {
          const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
          const a = Math.max(0, Math.min(1, rad - d + 0.5)) * (0.25 + 0.75 * b);
          const o = (y * W + x) * 3;
          for (let k = 0; k < 3; k++) rgb[o + k] = Math.round(10 + a * (c[k] * 255 - 10));
        }
    }
  });
  return png(W, Hh, rgb);
}

if (process.argv[1]?.endsWith("pic.mjs")) {
  const [statesFile, out, sheetFile] = process.argv.slice(2);
  const opts = { ...PIC, ...JSON.parse(process.env.PIC || "{}") };
  const states = JSON.parse(fs.readFileSync(statesFile, "utf8"));
  // The network reads the writer's state, so it takes the writer's hidden size from the states.
  const sec = buildPic(opts, states[0].h.length);
  fs.writeFileSync(out, sec);
  const pic = parsePic(sec, 0, sec.length);
  const pick = Array.from({ length: 48 }, (_, i) => Int8Array.from(states[(i * 47 + 5) % states.length].h));
  // Spread of the latent, to check the shift.
  const zs = pick.map((h) => { const z = []; for (let k = 0; k < pic.Z; k++) { let s = 0; for (let j = 0; j < pic.H; j++) s += pic.P[k * pic.H + j] * h[j]; z.push(s >> pic.sz); } return z; });
  const flat = zs.flat();
  const sd = Math.sqrt(flat.reduce((a, b) => a + b * b, 0) / flat.length);
  console.log(`PIC1 ${sec.length} bytes, latent spread ${sd.toFixed(0)}, clipped ${flat.filter((v) => Math.abs(v) > 127).length}/${flat.length}`);
  if (sheetFile) fs.writeFileSync(sheetFile, sheet(pic, pick));
}
