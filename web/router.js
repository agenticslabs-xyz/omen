// Omen's router: works out what a question is about in one transaction, before the writer starts.
// Hashed word and character n-gram features into a linear int8 layer, one score per topic.
// Matches program/src/router.rs bit for bit.

// A run of letters and digits this long is an address, and the router reads it as the word ADDRESS.
export const ADDRESS_RUN = 32;

// Upper case, anything but A-Z and 0-9 becomes a space, then split into words. Words of 128 characters or more keep
// their first 128, as the program does.
export function words(bytes) {
  const out = [];
  let w = "", n = 0;
  const end = () => { if (n) out.push(n >= ADDRESS_RUN ? "ADDRESS" : w); w = ""; n = 0; };
  for (const b0 of bytes) {
    let b = b0;
    if (b >= 97 && b <= 122) b -= 32;
    const keep = (b >= 65 && b <= 90) || (b >= 48 && b <= 57);
    if (keep) { if (n < 128) w += String.fromCharCode(b); n++; }
    else end();
  }
  end();
  return out;
}

// What each topic is for: 0 a question, 1 reading an address (labels starting "READ "), 2 a journal mood ("MOOD ").
export const KIND_ASK = 0, KIND_READ = 1, KIND_MOOD = 2;
export function topicKind(label) {
  return label.startsWith("READ ") ? KIND_READ : label.startsWith("MOOD ") ? KIND_MOOD : KIND_ASK;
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

// router: { buckets, topics, unknown, margin, W (Int8Array buckets*topics), b (Int32Array topics), labels }
// Returns { topic, best, second, margin, scores }. Only topics of the right kind compete: READ topics when the
// program read an address in the question (subject), question topics otherwise. Mood topics never do.
// For a question, the top topic wins only if it leads the next one by at least router.margin; otherwise it goes to
// the unknown topic. A question with an address always goes to the best READ topic. Ties go to the lower index.
export function classify(router, bytes, subject = false) {
  const T = router.topics;
  const kinds = (router.kinds ||= Uint8Array.from(router.labels, topicKind));
  const want = subject ? KIND_READ : KIND_ASK;
  const z = Int32Array.from(router.b);
  const f = features(bytes, router.buckets);
  for (const k of f) {
    const o = k * T;
    for (let c = 0; c < T; c++) z[c] += router.W[o + c];
  }
  let best = -1, second = -1;
  for (let c = 0; c < T; c++) if (kinds[c] === want && (best < 0 || z[c] > z[best])) best = c;
  for (let c = 0; c < T; c++) if (kinds[c] === want && c !== best && (second < 0 || z[c] > z[second])) second = c;
  const lead = z[best] - z[second];
  // A question with no letters or digits at all goes to the unknown topic too.
  const topic = subject ? best : f.length && lead >= router.margin ? best : router.unknown;
  return { topic, best, second, margin: lead, scores: z };
}

export const toBytes = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0) & 0xff);
