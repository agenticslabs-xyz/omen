// Omen's router: works out what a question is about in one transaction, before the writer starts.
// Hashed word and character n-gram features into a linear int8 layer, one score per topic.
// Matches program/src/router.rs bit for bit.

// Upper case, anything but A-Z and 0-9 becomes a space, then split into words.
export function words(bytes) {
  const out = [];
  let w = "";
  for (const b0 of bytes) {
    let b = b0;
    if (b >= 97 && b <= 122) b -= 32;
    const keep = (b >= 65 && b <= 90) || (b >= 48 && b <= 57);
    if (keep) w += String.fromCharCode(b);
    else if (w) { out.push(w); w = ""; }
  }
  if (w) out.push(w);
  return out;
}

// FNV-1a, 32 bit, over the bytes of an ASCII string.
export function fnv(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

// Each word gives itself, plus the 3 and 4 letter pieces of "<word>". Pieces make typos and new word order cheap.
export function features(bytes, buckets) {
  const mask = buckets - 1;
  const out = [];
  for (const w of words(bytes)) {
    out.push(fnv("W" + w) & mask);
    const p = `<${w}>`;
    for (let n = 3; n <= 4; n++) for (let i = 0; i + n <= p.length; i++) out.push(fnv(p.slice(i, i + n)) & mask);
  }
  return out;
}

// router: { buckets, topics, unknown, margin, W (Int8Array buckets*topics), b (Int32Array topics) }
// Returns { topic, best, second, margin, scores }. The top topic wins only if it leads the next one by at least
// router.margin; otherwise the question goes to the unknown topic. Ties go to the lower index.
export function classify(router, bytes) {
  const T = router.topics;
  const z = Int32Array.from(router.b);
  const f = features(bytes, router.buckets);
  for (const k of f) {
    const o = k * T;
    for (let c = 0; c < T; c++) z[c] += router.W[o + c];
  }
  let best = 0;
  for (let c = 1; c < T; c++) if (z[c] > z[best]) best = c;
  let second = best === 0 ? 1 : 0;
  for (let c = 0; c < T; c++) if (c !== best && z[c] > z[second]) second = c;
  const lead = z[best] - z[second];
  // A question with no letters or digits at all goes to the unknown topic too.
  const topic = f.length && lead >= router.margin ? best : router.unknown;
  return { topic, best, second, margin: lead, scores: z };
}

export const toBytes = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0) & 0xff);
