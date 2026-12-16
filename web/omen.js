// Omen-1 client: account layouts, addresses, instructions and a local reference for any reply.
// Shared by the CLI, the relayer and the site.

import { b58decode, b58encode, concat, setComputeLimit, SYSTEM_PROGRAM, u16le } from "./sol.js";
import * as gru from "./gru.js";
import { classify } from "./router.js";
import * as art from "./art.js";

export const HDR = 80;
export const MIND_HDR = 72;
export const REPLY_HDR = 200;
export const MAX_QUERY = 96;
export const MAX_RAW = 220;
export const MAX_REPLY = 240;
// The art region after the text, as program/src/lib.rs lays it out. Offsets from its start.
export const PIC_MAX = 32, NOTES_MAX = 64, SONG_H_MAX = 64;
export const ART = { key: 0, px: 32, notes: 32 + PIC_MAX * PIC_MAX };
ART.songH = ART.notes + NOTES_MAX;
ART.rng = ART.songH + SONG_H_MAX;
ART.rows = ART.rng + 4;
ART.sung = ART.rows + 1;
ART.mode = ART.rows + 2;
ART.tonic = ART.rows + 3;
ART.want = ART.rows + 4;
ART.size = (ART.want + 1 + 7) & ~7;
// What a question asked for, set by the program when the router hears DRAW or SING.
export const WANT_DRAW = 1, WANT_SING = 2;
export const DRAW_ROWS = 8, SING_NOTES = 8;
// Phases of a reply.
export const WRITING = 1, DONE = 2, DRAWING = 3, SINGING = 4;
export const SLOT_HASHES = b58decode("SysvarS1otHashes111111111111111111111111111");

const u64le = (v) => { const b = new Uint8Array(8); new DataView(b.buffer).setBigUint64(0, BigInt(v), true); return b; };
const dv = (u8) => new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
const enc = new TextEncoder();

// ---- program derived addresses ----

const P = (1n << 255n) - 19n;
const D = (-121665n * modInv(121666n)) % P + P;

function modPow(b, e, m) { let r = 1n; b %= m; while (e > 0n) { if (e & 1n) r = (r * b) % m; b = (b * b) % m; e >>= 1n; } return r; }
function modInv(a) { return modPow(((a % P) + P) % P, P - 2n, P); }

// True if the 32 bytes decode to a point on ed25519, the same test as curve25519-dalek's decompress.
export function isOnCurve(bytes) {
  let y = 0n;
  for (let i = 31; i >= 0; i--) y = (y << 8n) | BigInt(i === 31 ? bytes[i] & 0x7f : bytes[i]);
  y %= P;
  const y2 = (y * y) % P;
  const u = (y2 - 1n + P) % P;
  const v = (D * y2 + 1n) % P;
  const v3 = (v * v % P) * v % P;
  const v7 = (v3 * v3 % P) * v % P;
  let x = (u * v3 % P) * modPow(u * v7 % P, (P - 5n) / 8n, P) % P;
  const vx2 = v * x % P * x % P;
  if (vx2 === u) return true;
  if (vx2 === (P - u) % P) return true;
  return false;
}

async function sha256(data) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", data));
}

export async function findProgramAddress(seeds, programId) {
  for (let bump = 255; bump >= 0; bump--) {
    const h = await sha256(concat(...seeds, Uint8Array.of(bump), programId, enc.encode("ProgramDerivedAddress")));
    if (!isOnCurve(h)) return [h, bump];
  }
  throw new Error("no program address found");
}

export const mindAddress = (program, model) => findProgramAddress([enc.encode("mind"), model], program);
export const replyAddress = (program, mind, index) => findProgramAddress([enc.encode("reply"), mind, u64le(index)], program);

// ---- instructions ----

const meta = (pubkey, isSigner, isWritable) => ({ pubkey, isSigner, isWritable });

export function bootIx(program, mind, mindBump, model, payer) {
  return { programId: program, keys: [meta(mind, false, true), meta(model, false, false), meta(payer, true, true), meta(SYSTEM_PROGRAM, false, false)], data: Uint8Array.of(6, mindBump) };
}

export function askIx(program, mind, reply, replyBump, model, payer, query) {
  return {
    programId: program,
    keys: [meta(mind, false, true), meta(reply, false, true), meta(model, false, false), meta(payer, true, true), meta(SYSTEM_PROGRAM, false, false), meta(SLOT_HASHES, false, false)],
    data: concat(Uint8Array.of(7, replyBump), enc.encode(query)),
  };
}

// seq keeps otherwise identical step transactions distinct, so several can be in flight at once.
// The art account is needed once the text is done, for drawing and singing.
export function stepIx(program, reply, model, budget, seq, artAccount) {
  const keys = [meta(reply, false, true), meta(model, false, false)];
  if (artAccount) keys.push(meta(artAccount, false, false));
  return { programId: program, keys, data: concat(Uint8Array.of(8, budget), u16le(seq & 0xffff)) };
}

// Absorb also closes the reply and returns its rent to refund, which must be the payer the reply recorded.
export function absorbIx(program, mind, reply, model, refund) {
  return { programId: program, keys: [meta(mind, false, true), meta(reply, false, true), meta(model, false, false), meta(refund, false, true)], data: Uint8Array.of(9) };
}

// Closes a reply nobody finished, once it is old enough.
export function expireIx(program, reply, refund) {
  return { programId: program, keys: [meta(reply, false, true), meta(refund, false, true)], data: Uint8Array.of(10) };
}

export const withBudget = (ix, units = 1_400_000) => [setComputeLimit(units), ix];
// Routing a long question costs more than the default 200,000 units.
export const ASK_UNITS = 400_000;

// ---- account parsing ----

export function parseModelAccount(data) {
  if (String.fromCharCode(...data.subarray(0, 4)) !== "SOLM") throw new Error("not a model account");
  const blob = data.subarray(HDR);
  return {
    frozen: data[4] === 1,
    authority: b58encode(data.subarray(16, 48)),
    sha256: [...data.subarray(48, 80)].map((b) => b.toString(16).padStart(2, "0")).join(""),
    blob,
    // An art account holds the picture network and the song GRU instead of the writer.
    model: String.fromCharCode(...blob.subarray(0, 4)) === "ART1" ? null : gru.parseModel(blob),
    art: String.fromCharCode(...blob.subarray(0, 4)) === "ART1" ? art.parseArt(blob) : null,
  };
}

export function parseMind(data, H) {
  if (String.fromCharCode(...data.subarray(0, 4)) !== "MIND") throw new Error("not a mind account");
  const v = dv(data);
  return {
    model: b58encode(data.subarray(8, 40)),
    birthSlot: Number(v.getBigUint64(40, true)),
    asks: Number(v.getBigUint64(48, true)),
    letters: Number(v.getBigUint64(56, true)),
    lastSlot: Number(v.getBigUint64(64, true)),
    h: Int8Array.from(data.subarray(MIND_HDR, MIND_HDR + H)),
  };
}

// The header fields from the index on, as the program keeps them and as the evidence log carries them.
function record(d, at) {
  const v = dv(d);
  const u = (o) => Number(v.getBigUint64(at + o, true));
  return {
    index: u(0), slot: u(8), lettersBefore: u(16), age: u(24), rng: v.getUint32(at + 32, true),
    qlen: v.getUint16(at + 36, true), raw: v.getUint16(at + 38, true), len: v.getUint16(at + 40, true),
    max: v.getUint16(at + 42, true), topic: v.getUint16(at + 44, true),
    payer: b58encode(d.subarray(at + 48, at + 80)),
    epoch: u(80), slotIndex: u(88), slotsInEpoch: u(96), unix: Number(v.getBigInt64(at + 104, true)),
    hashSlot: u(112), bankHash: d.slice(at + 120, at + 152), lead: Number(v.getBigInt64(at + 152, true)),
  };
}

export function parseReply(data, H) {
  if (String.fromCharCode(...data.subarray(0, 4)) !== "RPLY") throw new Error("not a reply account");
  const r = record(data, 40);
  const q0 = REPLY_HDR + 2 * H;
  return {
    ...r,
    phase: data[4],
    mind: b58encode(data.subarray(8, 40)),
    h: Int8Array.from(data.subarray(REPLY_HDR, REPLY_HDR + H)),
    startH: Int8Array.from(data.subarray(REPLY_HDR + H, REPLY_HDR + 2 * H)),
    query: data.slice(q0, q0 + r.qlen),
    text: String.fromCharCode(...data.subarray(q0 + r.qlen, q0 + r.qlen + r.len)),
    art: parseArtRegion(data, q0 + r.qlen + MAX_REPLY),
  };
}

// The picture and song so far, or null for a reply that asked for neither.
function parseArtRegion(data, a0) {
  if (data.length < a0 + ART.size) return null;
  const rows = data[a0 + ART.rows], sung = data[a0 + ART.sung];
  return {
    account: data.subarray(a0, a0 + 32).some((b) => b) ? b58encode(data.subarray(a0, a0 + 32)) : null,
    px: data.slice(a0 + ART.px, a0 + ART.px + PIC_MAX * PIC_MAX),
    rows, sung,
    notes: Array.from(data.subarray(a0 + ART.notes, a0 + ART.notes + sung)),
    mode: data[a0 + ART.mode], tonic: data[a0 + ART.tonic],
    want: data[a0 + ART.want], draws: !!(data[a0 + ART.want] & WANT_DRAW), sings: !!(data[a0 + ART.want] & WANT_SING),
  };
}

// Step transactions still needed to finish a reply: letters, then picture rows, then notes.
export function stepsLeft(r, per, pic = { size: PIC_MAX }, steps = NOTES_MAX) {
  const draw = (rows) => (r.art?.draws ? Math.ceil((pic.size - rows) / DRAW_ROWS) : 0);
  const sing = (n) => (r.art?.sings ? Math.ceil((steps - n) / SING_NOTES) : 0);
  if (r.phase === WRITING) return Math.ceil((MAX_RAW - r.raw) / per) + draw(0) + sing(0);
  if (r.phase === DRAWING) return draw(r.art.rows) + sing(0);
  if (r.phase === SINGING) return sing(r.art.sung);
  return 0;
}

// ---- live values ----
// Same text as the program writes for ">" and a code letter. Times and dates are UTC.

const MONTHS = ["JANUARY", "FEBRUARY", "MARCH", "APRIL", "MAY", "JUNE", "JULY", "AUGUST", "SEPTEMBER", "OCTOBER", "NOVEMBER", "DECEMBER"];
const DAYS = ["THURSDAY", "FRIDAY", "SATURDAY", "SUNDAY", "MONDAY", "TUESDAY", "WEDNESDAY"];
export const LIVE_NAMES = {
  S: "SLOT", E: "EPOCH", P: "EPOCH PERCENT", R: "SLOTS LEFT IN EPOCH", T: "UTC TIME", D: "DATE", W: "DAY",
  B: "HASH SLOT", H: "BANK HASH", Q: "QUESTIONS BEFORE", N: "QUESTION NUMBER", L: "LETTERS BEFORE", A: "AGE IN SLOTS",
};
const commas = (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
const two = (n) => String(n % 100).padStart(2, "0");
const fdiv = (a, b) => Math.floor(a / b);
const fmod = (a, b) => ((a % b) + b) % b;

function civil(days) {
  const z = days + 719468;
  const era = fdiv(z, 146097), doe = fmod(z, 146097);
  const yoe = fdiv(doe - fdiv(doe, 1460) + fdiv(doe, 36524) - fdiv(doe, 146096), 365);
  const doy = doe - (365 * yoe + fdiv(yoe, 4) - fdiv(yoe, 100));
  const mp = fdiv(5 * doy + 2, 153);
  const d = doy - fdiv(153 * mp + 2, 5) + 1;
  const m = mp < 10 ? mp + 3 : mp - 9;
  return [yoe + era * 400 + (m <= 2 ? 1 : 0), m, d];
}

export function live(r, code) {
  const days = fdiv(r.unix, 86400);
  switch (code) {
    case "S": return commas(r.slot);
    case "E": return commas(r.epoch);
    case "P": { const per = fdiv(r.slotIndex * 1000, Math.max(1, r.slotsInEpoch)); return `${commas(fdiv(per, 10))}.${per % 10}`; }
    case "R": return commas(Math.max(0, r.slotsInEpoch - r.slotIndex));
    case "T": { const sec = fmod(r.unix, 86400); return `${two(fdiv(sec, 3600))}:${two(fdiv(sec, 60) % 60)}`; }
    case "D": { const [y, m, d] = civil(days); return `${d} ${MONTHS[m - 1]} ${y}`; }
    case "W": return DAYS[fmod(days, 7)];
    case "B": return commas(r.hashSlot);
    case "H": return b58encode(r.bankHash).slice(0, 10);
    case "Q": return commas(r.index);
    case "N": return commas(r.index + 1);
    case "L": return commas(r.lettersBefore);
    case "A": return commas(r.age);
    default: return "";
  }
}

// ---- transaction logs ----

const b64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

// The evidence line absorb writes: the reply header from the index on (slot, counters, topic and what the chain
// said at ask time), the mind state the reply started from, the question and the text. Enough to recompute the
// reply after its account is closed.
export function parseEvidence(logs) {
  for (const line of logs || []) {
    if (!line.startsWith("Program data: ")) continue;
    const f = line.slice(14).split(" ").map(b64);
    const tag = f.length >= 5 ? new TextDecoder().decode(f[0]) : "";
    if (tag !== "OMEN-2 EVIDENCE" && tag !== "OMEN-3 EVIDENCE") continue;
    const ev = { ...record(f[1], 0), startH: Int8Array.from(f[2]), query: f[3], text: String.fromCharCode(...f[4]), art: null };
    // From OMEN-3 on: the art account, the picture, the notes, the mode, the key and what was asked for.
    if (tag === "OMEN-3 EVIDENCE" && f.length >= 9) {
      const want = f[8][2];
      ev.art = { account: b58encode(f[5]), px: f[6], notes: Array.from(f[7]), mode: f[8][0], tonic: f[8][1], want, draws: !!(want & WANT_DRAW), sings: !!(want & WANT_SING) };
    }
    return ev;
  }
  return null;
}

// Omen's log lines as events: a character read, a letter written with the three strongest candidates, the ask,
// the finished reply and the rent returned. Compute used is attached to the event before it.
const NAMES = { SPACE: " ", NEWLINE: "\n", END: "\n" };
const ch = (n) => NAMES[n] ?? n;
export function parseLogs(logs) {
  const out = [];
  for (const line of logs || []) {
    let m = line.match(/OMEN-1 #(\d+) R(\d+) READ (\S+)/);
    if (m) { out.push({ kind: "read", index: +m[1], pos: +m[2], ch: ch(m[3]), name: m[3] }); continue; }
    m = line.match(/OMEN-1 #(\d+) W(\d+) (\S+) \| (\S+) ([\d.]+)% (\S+) ([\d.]+)% (\S+) ([\d.]+)%/);
    if (m) {
      out.push({
        kind: "write", index: +m[1], pos: +m[2], ch: ch(m[3]), name: m[3],
        top: [[m[4], +m[5]], [m[6], +m[7]], [m[8], +m[9]]].map(([n, p]) => ({ name: n, ch: ch(n), p })),
      });
      continue;
    }
    m = line.match(/OMEN-1 #(\d+) LIVE W(\d+) (.+?) = (.*)$/);
    if (m) { out.push({ kind: "live", index: +m[1], pos: +m[2], name: m[3], value: m[4] }); continue; }
    m = line.match(/OMEN-1 #(\d+) WEIGHED (.+?) (-?\d+) \| (.+?) (-?\d+) \| (.+?) (-?\d+)$/);
    if (m) { out.push({ kind: "weighed", index: +m[1], top: [[m[2], +m[3]], [m[4], +m[5]], [m[6], +m[7]]].map(([label, score]) => ({ label, score })) }); continue; }
    m = line.match(/OMEN-1 #(\d+) HEARD (.+) LEAD (-?\d+)$/);
    if (m) { out.push({ kind: "heard", index: +m[1], label: m[2], lead: +m[3] }); continue; }
    m = line.match(/OMEN-1 #(\d+) CHAIN S (\S+) E (\S+) P (\S+) T (\S+) D (.+)$/);
    if (m) { out.push({ kind: "chain", index: +m[1], slot: m[2], epoch: m[3], percent: m[4], time: m[5], date: m[6] }); continue; }
    m = line.match(/OMEN-1 ASK #(\d+) SLOT (\d+): (.*)/);
    if (m) { out.push({ kind: "ask", index: +m[1], slot: +m[2], query: m[3] }); continue; }
    m = line.match(/OMEN-1 REPLY #(\d+) \((\d+) LETTERS\): (.*)/);
    if (m) { out.push({ kind: "reply", index: +m[1], len: +m[2], text: m[3] }); continue; }
    m = line.match(/OMEN-1 #(\d+) DRAW R(\d+) ([0-9a-f]+)/);
    if (m) { out.push({ kind: "draw", index: +m[1], row: +m[2], px: Uint8Array.from(m[3].match(/../g), (x) => parseInt(x, 16)) }); continue; }
    m = line.match(/OMEN-1 #(\d+) SINGS (\S+) ON (\d+)/);
    if (m) { out.push({ kind: "sings", index: +m[1], mode: m[2], tonic: +m[3] }); continue; }
    m = line.match(/OMEN-1 #(\d+) SING N(\d+) (\S)/);
    if (m) { out.push({ kind: "sing", index: +m[1], pos: +m[2], ch: m[3] }); continue; }
    m = line.match(/OMEN-1 #(\d+) (WRITTEN|DONE)$/);
    if (m) { out.push({ kind: m[2].toLowerCase(), index: +m[1] }); continue; }
    m = line.match(/OMEN-1 REPLY CLOSED, (\d+) LAMPORTS RETURNED/);
    if (m) { out.push({ kind: "closed", lamports: +m[1] }); continue; }
    m = line.match(/OMEN-1 #(\d+) EXPIRED/);
    if (m) { out.push({ kind: "expired", index: +m[1] }); continue; }
  }
  const cu = (logs || []).map((l) => l.match(/consumed (\d+) of (\d+) compute units/)).filter(Boolean);
  return { events: out, cu: cu.length ? Math.max(...cu.map((m) => +m[1])) : null };
}

// ---- local reference ----

export function replyRng(slot, index) {
  const r = ((Number(BigInt(slot) & 0xffffffffn) ^ Math.imul(index >>> 0, 2654435761) ^ 0x9e3779b9) >>> 0);
  return r === 0 ? 1 : r;
}

// The writer's first state: the topic's start state plus a quarter of the mind, clamped. Same as the program.
export function startState(m, topic, mind) {
  const H = m.H, e = m.router.E;
  return Int8Array.from({ length: H }, (_, k) => Math.max(-127, Math.min(127, e[topic * H + k] + (mind[k] >> 2))));
}

// Writes a reply the way the program does. rec holds the slot, index, counters and chain values from ask time.
// Returns the text, the raw characters sampled, the final state and the topic.
export function writeReply(m, rec, startH, topic, rng = replyRng(rec.slot, rec.index)) {
  let h = startState(m, topic, startH);
  const nl = m.vocab.indexOf("\n");
  let text = "", raw = "", pending = false;
  while (raw.length < MAX_RAW && text.length < MAX_REPLY) {
    let c;
    [c, rng] = gru.sample(m, h, m.tauDefault, rng, raw.length === 0 ? nl : -1);
    h = gru.step(m, c, h);
    if (c === nl) break;
    const ch = m.vocab[c];
    raw += ch;
    if (pending) { pending = false; text += live(rec, ch).slice(0, MAX_REPLY - text.length); }
    else if (ch === ">") pending = true;
    else text += ch;
  }
  return { text, raw, h, rng, topic };
}

// Recomputes a reply from its evidence: routes the question again, then writes from the recorded mind state.
export function referenceReply(m, ev) {
  const route = classify(m.router, ev.query);
  return { ...writeReply(m, ev, ev.startH, route.topic), route };
}

// The picture and song for a reply's final state, as the program makes them.
export function referenceArt(a, h) {
  const s = art.sing(a, h);
  return { px: art.draw(a.pic, h), notes: s.notes, mode: s.cls, tonic: s.tonic };
}

// Checks a reply's art evidence against the reference. A part that was asked for must match it, and a part that was
// not asked for must be empty. Returns null for a part that was not asked for.
export function checkArt(a, h, ev) {
  const ra = referenceArt(a, h);
  const picture = ev.draws ? ra.px.every((v, i) => v === ev.px[i]) : null;
  const song = ev.sings
    ? ra.notes.length === ev.notes.length && ra.notes.every((v, i) => v === ev.notes[i]) && ra.mode === ev.mode && ra.tonic === ev.tonic
    : null;
  const empty = (ev.draws || ev.px.every((v) => v === 0)) && (ev.sings || ev.notes.length === 0);
  return { picture, song, ok: empty && picture !== false && song !== false && (ev.draws || ev.sings) };
}

export { b58decode, b58encode };
