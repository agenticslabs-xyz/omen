// Integer GRU reference. Matches model/quant.py and program/src/gru.rs bit for bit.
// Used to check what the chain returns, and to read a model blob fetched from an account.

const EXP_N = 256;

export function xorshift32(x) {
  x ^= x << 13; x >>>= 0;
  x ^= x >>> 17;
  x ^= x << 5; x >>>= 0;
  return x;
}

function lutIndex(a) {
  return ((a < -2048 ? -2048 : a > 2047 ? 2047 : a) + 2048) >> 3;
}

export function parseModel(blob) {
  const dv = new DataView(blob.buffer, blob.byteOffset, blob.byteLength);
  const magic = String.fromCharCode(...blob.subarray(0, 4));
  if (magic !== "GRU1") throw new Error("not a GRU1 blob");
  const H = dv.getUint16(4, true), V = dv.getUint16(6, true), tauDefault = dv.getUint16(8, true);
  let p = 16;
  const take = (n) => { const s = p; p += (n + 7) & ~7; if (s + n > blob.length) throw new Error("blob too short"); return s; };
  const at = {};
  at.vocab = take(V);
  at.u = take(3 * H * H);
  at.uoff = take(3 * H * 4);
  at.umult = take(3 * H * 4);
  at.x = take(V * 3 * H * 2);
  at.bhn = take(H * 2);
  at.wo = take(V * H);
  at.wooff = take(V * 4);
  at.womult = take(V * 4);
  at.bo = take(V * 2);
  at.sig = take(512);
  at.tanh = take(512);
  at.exp = take(EXP_N * 2);
  // An optional router section follows the GRU: RTR1, buckets, topics, unknown topic, margin, then weights,
  // bias, start states and labels. Layout in program/src/router.rs.
  let router = null;
  if (p < blob.length) {
    const r0 = take(16);
    if (String.fromCharCode(...blob.subarray(r0, r0 + 4)) !== "RTR1") throw new Error("unknown section after the GRU");
    const buckets = dv.getUint16(r0 + 4, true), topics = dv.getUint16(r0 + 6, true), unknown = dv.getUint16(r0 + 8, true);
    const margin = dv.getInt32(r0 + 12, true);
    const w = take(buckets * topics), b = take(topics * 4), e = take(topics * H), l = take(topics * 32);
    router = {
      buckets, topics, unknown, margin,
      W: new Int8Array(blob.buffer, blob.byteOffset + w, buckets * topics),
      b: Int32Array.from({ length: topics }, (_, i) => dv.getInt32(b + 4 * i, true)),
      E: new Int8Array(blob.buffer, blob.byteOffset + e, topics * H),
      labels: Array.from({ length: topics }, (_, i) => String.fromCharCode(...blob.subarray(l + 32 * i, l + 32 * i + 32)).replace(/\0+$/, "")),
    };
  }
  if (p !== blob.length) throw new Error("blob length mismatch");
  const i32 = (base, i) => dv.getInt32(base + 4 * i, true);
  const i16 = (base, i) => dv.getInt16(base + 2 * i, true);
  const vocab = Array.from(blob.subarray(at.vocab, at.vocab + V), (b) => String.fromCharCode(b));
  return {
    H, V, tauDefault, vocab,
    U: blob.subarray(at.u, at.u + 3 * H * H),
    Uoff: Int32Array.from({ length: 3 * H }, (_, i) => i32(at.uoff, i)),
    Umult: Int32Array.from({ length: 3 * H }, (_, i) => i32(at.umult, i)),
    X: Int16Array.from({ length: V * 3 * H }, (_, i) => i16(at.x, i)),
    bhn: Int16Array.from({ length: H }, (_, i) => i16(at.bhn, i)),
    Wo: blob.subarray(at.wo, at.wo + V * H),
    Wooff: Int32Array.from({ length: V }, (_, i) => i32(at.wooff, i)),
    Womult: Int32Array.from({ length: V }, (_, i) => i32(at.womult, i)),
    bo: Int16Array.from({ length: V }, (_, i) => i16(at.bo, i)),
    SIG: blob.subarray(at.sig, at.sig + 512),
    TANH: Int8Array.from(blob.subarray(at.tanh, at.tanh + 512)),
    EXP: Uint16Array.from({ length: EXP_N }, (_, i) => dv.getUint16(at.exp + 2 * i, true)),
    router,
  };
}

function prep(h, H) {
  const hu = new Uint8Array(H);
  let sh = 0;
  for (let k = 0; k < H; k++) { hu[k] = h[k] + 128; sh += h[k]; }
  return [hu, sh];
}

function dot(W, row, H, hu) {
  let s = 0;
  const o = row * H;
  for (let k = 0; k < H; k++) s += W[o + k] * hu[k];
  return s;
}

// Exact floor((a * m) / 65536) for the sizes used here (|a*m| < 2^53).
const mulShift16 = (a, m) => Math.floor((a * m) / 65536);

export function step(m, c, h) {
  const { H } = m;
  const [hu, sh] = prep(h, H);
  const out = new Int8Array(H);
  const xb = c * 3 * H;
  for (let j = 0; j < H; j++) {
    const pre = [0, 1, 2].map((g) => {
      const row = g * H + j;
      return mulShift16(dot(m.U, row, H, hu) + m.Uoff[row] - 128 * sh, m.Umult[row]);
    });
    const rq = m.SIG[lutIndex(m.X[xb + j] + pre[0])];
    const zq = m.SIG[lutIndex(m.X[xb + H + j] + pre[1])];
    const nh = pre[2] + m.bhn[j];
    const nq = m.TANH[lutIndex(m.X[xb + 2 * H + j] + ((rq * nh) >> 7))];
    out[j] = ((128 - zq) * nq + zq * h[j] + 64) >> 7;
  }
  return out;
}

// ban: a character index that may not be picked (-1 for none).
export function sample(m, h, tau, rng, ban = -1) {
  const { H, V } = m;
  const [hu, sh] = prep(h, H);
  const lf = new Array(V);
  let mx = -Infinity, am = 0;
  for (let j = 0; j < V; j++) {
    lf[j] = mulShift16(dot(m.Wo, j, H, hu) + m.Wooff[j] - 128 * sh, m.Womult[j]) + m.bo[j];
    if (lf[j] > mx && j !== ban) { mx = lf[j]; am = j; }
  }
  if (tau === 0) return [am, rng];
  const w = lf.map((l, j) => {
    if (j === ban || l > mx) return 0;
    const k = Math.floor(((mx - l) * 256) / tau) >> 4;
    return k < EXP_N ? m.EXP[k] : 0;
  });
  const total = w.reduce((a, b) => a + b, 0);
  rng = xorshift32(rng);
  let r = rng % total;
  for (let j = 0; j < V; j++) { if (r < w[j]) return [j, rng]; r -= w[j]; }
  return [am, rng];
}

// Same contract as the program's Run instruction.
export function run(m, { tau, rng, nGen, h, feed }) {
  h = Int8Array.from(h);
  for (const c of feed) h = step(m, c, h);
  const out = [];
  for (let i = 0; i < nGen; i++) {
    let c;
    [c, rng] = sample(m, h, tau, rng);
    out.push(c);
    h = step(m, c, h);
  }
  return { rng, h, out };
}
