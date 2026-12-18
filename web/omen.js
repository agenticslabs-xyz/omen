// Omen-1 client: account layouts, addresses, instructions and a local reference for any reply.
// Shared by the CLI, the relayer and the site.

import { b58decode, b58encode, b64decode, b64encode, concat, setComputeLimit, SYSTEM_PROGRAM, u16le } from "./sol.js";
import * as gru from "./gru.js";
import { classify } from "./router.js";
import * as art from "./art.js";
import * as journal from "./journal.js";

export const HDR = 80;
export const MIND_HDR = 72;
export const REPLY_HDR = 400;
export const MAX_QUERY = 96;
export const MAX_RAW = 220;
export const MAX_REPLY = 240;
// The art region after the text, as program/src/lib.rs lays it out. Offsets from its start.
export const PIC_MAX = 32, NOTES_MAX = 64, SONG_H_MAX = 64, NAME_MAX = 32;
export const ART = { key: 0, px: 32, notes: 32 + PIC_MAX * PIC_MAX };
ART.songH = ART.notes + NOTES_MAX;
ART.rng = ART.songH + SONG_H_MAX;
ART.rows = ART.rng + 4;
ART.sung = ART.rows + 1;
ART.mode = ART.rows + 2;
ART.tonic = ART.rows + 3;
ART.want = ART.rows + 4;
ART.picName = (ART.want + 1 + 7) & ~7;
ART.songName = ART.picName + NAME_MAX;
ART.size = ART.songName + NAME_MAX;
// What a question asked for, set by the program when the router hears DRAW or SING.
export const WANT_DRAW = 1, WANT_SING = 2;
export const DRAW_ROWS = 8, SING_NOTES = 8;
// Phases of a reply. A reply that asks for art draws, then sings, then writes.
export const WRITING = 1, DONE = 2, DRAWING = 3, SINGING = 4;
export const KIND_ASK = 0, KIND_ENTRY = 1;
export const SLOT_HASHES = b58decode("SysvarS1otHashes111111111111111111111111111");

const u64le = (v) => { const b = new Uint8Array(8); new DataView(b.buffer).setBigUint64(0, BigInt(v), true); return b; };
const dv = (u8) => new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
const enc = new TextEncoder();
const zstr = (b) => String.fromCharCode(...b).replace(/\0[\s\S]*$/, "");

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
export const journalAddress = (program, mind) => findProgramAddress([enc.encode("journal"), mind], program);
export const entryAddress = (program, mind, number) => findProgramAddress([enc.encode("entry"), mind, u64le(number)], program);
// The collection: one gallery and one collection for the program, and a piece for each reply's art.
export const galleryAddress = (program) => findProgramAddress([enc.encode("gallery")], program);
export const collectionAddress = (program) => findProgramAddress([enc.encode("collection")], program);
export const pieceAddress = (program, mind, index) => findProgramAddress([enc.encode("nft"), mind, u64le(index)], program);
// A model's art registry, where any program can read and claim the art the model made. See program/src/registry.rs.
export const registryAddress = (program, model) => findProgramAddress([enc.encode("registry"), model], program);
export const NFT_PROGRAM = b58decode("CoREENxT6tW1HoK8ypY1SxRMZTcVPm7R94rH4PZNhX7d");
export const UPGRADEABLE_LOADER = b58decode("BPFLoaderUpgradeab1e11111111111111111111111");

// ---- reading an address ----

const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const alnum = (c) => /[A-Za-z0-9]/.test(c);

// The first run of 32 to 44 letters and digits in a question, if it is a canonical base58 address. The program reads
// that account when the ask transaction carries it. Same rule as find_address in program/src/lib.rs.
export function findAddress(q) {
  const s = typeof q === "string" ? q : String.fromCharCode(...q);
  let i = 0;
  while (i < s.length) {
    if (!alnum(s[i])) { i++; continue; }
    const start = i;
    while (i < s.length && alnum(s[i])) i++;
    const run = s.slice(start, i);
    if (run.length >= 32 && run.length <= 44) {
      if ([...run].some((c) => !B58.includes(c))) return null;
      let bytes;
      try { bytes = b58decode(run); } catch { return null; }
      return bytes.length === 32 && b58encode(bytes) === run ? run : null;
    }
  }
  return null;
}

// ---- instructions ----

const meta = (pubkey, isSigner, isWritable) => ({ pubkey, isSigner, isWritable });

export function bootIx(program, mind, mindBump, model, payer) {
  return { programId: program, keys: [meta(mind, false, true), meta(model, false, false), meta(payer, true, true), meta(SYSTEM_PROGRAM, false, false)], data: Uint8Array.of(6, mindBump) };
}

// extra: the mind's journal, so Omen can say how it last felt, the gallery, so it can talk about its collection, and
// the address the question names, so Omen can read it. claim: the public key that may mint the reply's art, or null.
// registry: keep the art in the model's registry instead of the gallery, so any program can claim it. The registry
// must then be one of the extra accounts.
export function askIx(program, mind, reply, replyBump, model, payer, query, extra = [], claim = null, registry = false) {
  return {
    programId: program,
    keys: [meta(mind, false, true), meta(reply, false, true), meta(model, false, false), meta(payer, true, true), meta(SYSTEM_PROGRAM, false, false), meta(SLOT_HASHES, false, false), ...extra.map((k) => meta(k, false, false))],
    data: concat(Uint8Array.of(registry ? 18 : 7, replyBump), claim ?? new Uint8Array(32), enc.encode(query)),
  };
}

// seq keeps otherwise identical step transactions distinct, so several can be in flight at once.
// The art account is needed while a reply draws and sings.
export function stepIx(program, reply, model, budget, seq, artAccount) {
  const keys = [meta(reply, false, true), meta(model, false, false)];
  if (artAccount) keys.push(meta(artAccount, false, false));
  return { programId: program, keys, data: concat(Uint8Array.of(8, budget), u16le(seq & 0xffff)) };
}

// Absorb also closes the reply and returns its rent to refund, which must be the payer the reply recorded.
// A journal entry also needs the journal, where it is kept, and art with a claim key needs the gallery, or the
// model's registry when it was asked for there.
export function absorbIx(program, mind, reply, model, refund, keepIn) {
  const keys = [meta(mind, false, true), meta(reply, false, true), meta(model, false, false), meta(refund, false, true)];
  if (keepIn) keys.push(meta(keepIn, false, true));
  return { programId: program, keys, data: Uint8Array.of(9) };
}

// Closes a reply nobody finished, once it is old enough.
export function expireIx(program, reply, refund) {
  return { programId: program, keys: [meta(reply, false, true), meta(refund, false, true)], data: Uint8Array.of(10) };
}

export function journalInitIx(program, journalAccount, bump, mind, model, payer, gallery = null) {
  const keys = [meta(journalAccount, false, true), meta(mind, false, false), meta(model, false, false), meta(payer, true, true), meta(SYSTEM_PROGRAM, false, false)];
  if (gallery) keys.push(meta(gallery, false, false));
  return { programId: program, keys, data: Uint8Array.of(11, bump) };
}

export function journalOpenIx(program, journalAccount, mind, entry, entryBump, model, payer, gallery = null) {
  const keys = [meta(journalAccount, false, true), meta(mind, false, false), meta(entry, false, true), meta(model, false, false), meta(payer, true, true), meta(SYSTEM_PROGRAM, false, false), meta(SLOT_HASHES, false, false)];
  if (gallery) keys.push(meta(gallery, false, false));
  return { programId: program, keys, data: Uint8Array.of(12, entryBump) };
}

// Creates the gallery and the collection. Only the program's upgrade authority can.
export async function galleryInitIx(program, authority, uri) {
  const [gallery, gbump] = await galleryAddress(program);
  const [collection, cbump] = await collectionAddress(program);
  const [pdata] = await findProgramAddress([program], UPGRADEABLE_LOADER);
  return {
    programId: program,
    keys: [meta(gallery, false, true), meta(collection, false, true), meta(authority, true, true), meta(SYSTEM_PROGRAM, false, false), meta(NFT_PROGRAM, false, false), meta(pdata, false, false)],
    data: concat(Uint8Array.of(13, gbump, cbump), enc.encode(uri)),
  };
}

// Grows the gallery by up to 10,240 bytes, so it keeps more art for minting. Only the upgrade authority can.
export async function galleryGrowIx(program, authority, bytes = 10_240) {
  const [gallery] = await galleryAddress(program);
  const [pdata] = await findProgramAddress([program], UPGRADEABLE_LOADER);
  const n = new Uint8Array(4); new DataView(n.buffer).setUint32(0, bytes, true);
  return { programId: program, keys: [meta(gallery, false, true), meta(authority, true, true), meta(SYSTEM_PROGRAM, false, false), meta(pdata, false, false)], data: concat(Uint8Array.of(15), n) };
}

// Mints a reply's art kept in the gallery to owner. claim must sign; payer pays the piece's rent.
export async function mintIx(program, mind, index, owner, claim, payer) {
  const [gallery] = await galleryAddress(program);
  const [collection] = await collectionAddress(program);
  const [piece, pbump] = await pieceAddress(program, mind, index);
  return {
    programId: program,
    keys: [meta(gallery, false, true), meta(piece, false, true), meta(collection, false, true), meta(owner, false, false), meta(claim, true, false), meta(payer, true, true), meta(SYSTEM_PROGRAM, false, false), meta(NFT_PROGRAM, false, false)],
    data: concat(Uint8Array.of(14), mind, u64le(index), Uint8Array.of(pbump)),
  };
}

// Creates a model's art registry. Only the program's upgrade authority can, and only once the model is uploaded.
export async function registryInitIx(program, model, authority) {
  const [registry, bump] = await registryAddress(program, model);
  const [pdata] = await findProgramAddress([program], UPGRADEABLE_LOADER);
  return {
    programId: program,
    keys: [meta(registry, false, true), meta(model, false, false), meta(authority, true, true), meta(SYSTEM_PROGRAM, false, false), meta(pdata, false, false)],
    data: Uint8Array.of(16, bump),
  };
}

// Marks a piece in the registry as used, once. claim and claimer must both sign, and the record keeps claimer. Another
// program makes the same call through invoke_signed, with an address it derives from its own id as the claimer.
export function claimIx(program, registry, mind, index, claim, claimer) {
  return {
    programId: program,
    keys: [meta(registry, false, true), meta(claim, true, false), meta(claimer, true, false)],
    data: concat(Uint8Array.of(17), mind, u64le(index)),
  };
}

export const withBudget = (ix, units = 1_400_000) => [setComputeLimit(units), ix];
// Routing a long question, decoding an address and opening a journal entry cost more than the default 200,000 units.
export const ASK_UNITS = 400_000;

// ---- account parsing ----

export function parseModelAccount(data) {
  if (String.fromCharCode(...data.subarray(0, 4)) !== "SOLM") throw new Error("not a model account");
  const blob = data.subarray(HDR);
  const isArt = String.fromCharCode(...blob.subarray(0, 3)) === "ART";
  return {
    frozen: data[4] === 1,
    authority: b58encode(data.subarray(16, 48)),
    sha256: [...data.subarray(48, 80)].map((b) => b.toString(16).padStart(2, "0")).join(""),
    blob,
    // An art account holds the picture network, the song GRU and the naming words instead of the writer.
    model: isArt ? null : gru.parseModel(blob),
    art: isArt ? art.parseArt(blob) : null,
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

export const parseJournal = journal.parseJournal;

// The header fields from the index on, as the program keeps them and as the evidence log carries them.
// at is where byte 40 of the header sits in d.
function record(d, at) {
  const v = dv(d);
  const o = (abs) => at + abs - 40;
  const u = (abs) => Number(v.getBigUint64(o(abs), true));
  return {
    index: u(40), slot: u(48), lettersBefore: u(56), age: u(64), rng: v.getUint32(o(72), true),
    qlen: v.getUint16(o(76), true), raw: v.getUint16(o(78), true), len: v.getUint16(o(80), true),
    max: v.getUint16(o(82), true), topic: v.getUint16(o(84), true),
    payer: b58encode(d.subarray(o(88), o(120))),
    epoch: u(120), slotIndex: u(128), slotsInEpoch: u(136), unix: Number(v.getBigInt64(o(144), true)),
    hashSlot: u(152), bankHash: d.slice(o(160), o(192)), lead: Number(v.getBigInt64(o(192), true)),
    kind: d[o(200)], subject: (d[o(201)] & 1) === 1, executable: (d[o(201)] & 2) === 2, mood: d[o(202)], quiet: d[o(203)],
    skipped: v.getUint16(o(204), true), questions: u(208), seconds: u(216), drift: v.getUint32(o(224), true),
    entries: v.getUint32(o(228), true),
    lamports: v.getBigUint64(o(232), true), dataLen: u(240),
    owner: b58encode(d.subarray(o(248), o(280))), address: b58encode(d.subarray(o(280), o(312))),
    artAsks: u(312),
    claim: d.subarray(o(320), o(352)).some((b) => b) ? b58encode(d.subarray(o(320), o(352))) : null,
    minted: v.getUint32(o(352), true), newestNum: v.getUint32(o(356), true), newest: zstr(d.subarray(o(360), o(392))),
    mints: v.getUint32(o(392), true),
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

// The picture, song and names so far, or null for a reply that asked for neither.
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
    picName: zstr(data.subarray(a0 + ART.picName, a0 + ART.picName + NAME_MAX)),
    songName: zstr(data.subarray(a0 + ART.songName, a0 + ART.songName + NAME_MAX)),
  };
}

// Step transactions still needed to finish a reply: picture rows, then notes, then letters.
export function stepsLeft(r, per, pic = { size: PIC_MAX }, steps = NOTES_MAX) {
  const draw = (rows) => (r.art?.draws ? Math.ceil((pic.size - rows) / DRAW_ROWS) : 0);
  const sing = (n) => (r.art?.sings ? Math.ceil((steps - n) / SING_NOTES) : 0);
  const write = Math.ceil((MAX_RAW - r.raw) / per);
  if (r.phase === DRAWING) return draw(r.art.rows) + sing(0) + write;
  if (r.phase === SINGING) return sing(r.art.sung) + write;
  if (r.phase === WRITING) return write;
  return 0;
}

// The gallery: what the collection holds and the art kept for minting. See program/src/gallery.rs.
export function parseGallery(data) {
  if (String.fromCharCode(...data.subarray(0, 4)) !== "GLRY") throw new Error("not the gallery");
  const v = dv(data);
  return {
    collection: b58encode(data.subarray(8, 40)), minted: v.getUint32(40, true), kept: v.getUint32(44, true),
    newestNum: v.getUint32(48, true), newest: zstr(data.subarray(52, 84)),
    uri: String.fromCharCode(...data.subarray(88, 88 + v.getUint16(84, true))),
    holds: Math.floor((data.length - 256) / 152),
  };
}

// A model's art registry and the records it holds, newest first. Fingerprints are hex SHA-256, null when that part of
// the art was not asked for.
export function parseRegistry(data) {
  if (String.fromCharCode(...data.subarray(0, 4)) !== "RGST") throw new Error("not a registry");
  const v = dv(data);
  const HDR = 128, RECORD = 248, room = Math.floor((data.length - HDR) / RECORD);
  const kept = v.getUint32(40, true), claimed = v.getUint32(44, true);
  const hex = (b) => (b.every((x) => x === 0) ? null : [...b].map((x) => x.toString(16).padStart(2, "0")).join(""));
  const records = [];
  for (let n = kept - 1; n >= Math.max(0, kept - room); n--) {
    const r = data.subarray(HDR + (n % room) * RECORD, HDR + (n % room) * RECORD + RECORD);
    const rv = dv(r);
    records.push({
      mind: b58encode(r.subarray(0, 32)), index: Number(rv.getBigUint64(32, true)), claim: b58encode(r.subarray(40, 72)),
      slot: Number(rv.getBigUint64(72, true)), picture: zstr(r.subarray(80, 112)), song: zstr(r.subarray(112, 144)),
      draw: (r[144] & 1) !== 0, sing: (r[144] & 2) !== 0, claimed: r[145] === 1,
      pictureHash: hex(r.subarray(152, 184)), songHash: hex(r.subarray(184, 216)),
      claimer: r[145] === 1 ? b58encode(r.subarray(216, 248)) : null,
    });
  }
  return { model: b58encode(data.subarray(8, 40)), kept, claimed, holds: room, records };
}

// A piece's name, from its NFT account: key 1, owner, update authority (kind and key), then the name.
export function parsePieceName(data) {
  if (!data || data[0] !== 1) return null;
  const at = 1 + 32 + 1 + 32;
  const n = dv(data).getUint32(at, true);
  return new TextDecoder().decode(data.subarray(at + 4, at + 4 + n));
}

// ---- live values ----
// Same text as the program writes for ">" and a code letter. Times and dates are UTC.

const MONTHS = ["JANUARY", "FEBRUARY", "MARCH", "APRIL", "MAY", "JUNE", "JULY", "AUGUST", "SEPTEMBER", "OCTOBER", "NOVEMBER", "DECEMBER"];
const DAYS = ["THURSDAY", "FRIDAY", "SATURDAY", "SUNDAY", "MONDAY", "TUESDAY", "WEDNESDAY"];
export const LIVE_NAMES = {
  S: "SLOT", E: "EPOCH", P: "EPOCH PERCENT", R: "SLOTS LEFT IN EPOCH", T: "UTC TIME", D: "DATE", W: "DAY",
  B: "HASH SLOT", H: "BANK HASH", Q: "QUESTIONS BEFORE", N: "QUESTION NUMBER", L: "LETTERS BEFORE", A: "AGE IN SLOTS",
  I: "PICTURE NAME", M: "SONG NAME", O: "SOL HELD", K: "ACCOUNT KIND", U: "OWNER", Z: "DATA BYTES", G: "SKIPPED SLOTS",
  C: "QUESTIONS SINCE LAST ENTRY", F: "HOURS SINCE LAST ENTRY", V: "MIND DRIFT PERCENT",
  J: "JOURNAL ENTRIES", Y: "MOOD", X: "COLLECTION SIZE", 1: "NEWEST PIECE",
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

const OWNERS = {
  "11111111111111111111111111111111": "THE SYSTEM PROGRAM",
  TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA: "THE SPL TOKEN PROGRAM",
  TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb: "THE TOKEN 2022 PROGRAM",
  Stake11111111111111111111111111111111111111: "THE STAKE PROGRAM",
  Vote111111111111111111111111111111111111111: "THE VOTE PROGRAM",
  Sysvar1111111111111111111111111111111111111: "THE SYSVAR PROGRAM",
  BPFLoaderUpgradeab1e11111111111111111111111: "THE UPGRADEABLE LOADER",
  BPFLoader2111111111111111111111111111111111: "THE BPF LOADER",
  NativeLoader1111111111111111111111111111111: "THE NATIVE LOADER",
  LoaderV411111111111111111111111111111111111: "LOADER V4",
};

// What kind of account the address a question named is, as Omen says it. program is Omen's program id in base58.
// A record without these fields reads like the zeroed header the program keeps: no lamports, no data, owned by the
// system program.
const SYSTEM = "11111111111111111111111111111111";
export function subjectKind(r, program) {
  const o = r.owner ?? SYSTEM, lamports = BigInt(r.lamports ?? 0), dataLen = r.dataLen ?? 0;
  if (lamports === 0n && dataLen === 0) return "AN EMPTY ADDRESS";
  if (r.executable) return "A PROGRAM";
  if (o === program) return "ONE OF MY OWN ACCOUNTS";
  if (o === SYSTEM) return dataLen === 0 ? "A WALLET" : "A SYSTEM ACCOUNT WITH DATA";
  if (o === "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA" || o === "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb") return "AN SPL TOKEN ACCOUNT";
  if (o === "Stake11111111111111111111111111111111111111") return "A STAKE ACCOUNT";
  if (o === "Vote111111111111111111111111111111111111111") return "A VOTE ACCOUNT";
  if (o === "Sysvar1111111111111111111111111111111111111") return "A SYSVAR";
  if (o === "BPFLoaderUpgradeab1e11111111111111111111111") return "A PROGRAM DATA ACCOUNT";
  return "A DATA ACCOUNT";
}

export function subjectOwner(r, program) {
  const o = r.owner ?? SYSTEM;
  return o === program ? "MY OWN PROGRAM" : OWNERS[o] ?? `PROGRAM ${o.slice(0, 8)}`;
}

// Lamports as SOL: whole SOL with commas, then up to nine decimals without trailing zeros.
export function sol(lamports) {
  const l = BigInt(lamports);
  const frac = (l % 1_000_000_000n).toString().padStart(9, "0").replace(/0+$/, "");
  return commas((l / 1_000_000_000n).toString()) + (frac ? "." + frac : "");
}

// A piece's name in the collection: the art's name and its number.
export const pieceName = (name, number) => `${name || "UNTITLED"} #${number}`;

const counted = (n, one, many) => (n === 0 ? `NO ${many}` : n === 1 ? `ONE ${one}` : `${commas(n)} ${many}`);

// r: a parsed reply or evidence record, with art names in r.art once the art is made. program: Omen's program id in
// base58, for the codes that say whether an account is Omen's own.
export function live(r, code, program = "") {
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
    case "I": return r.art?.picName || "UNTITLED";
    case "M": return r.art?.songName || "UNTITLED";
    case "O": return sol(r.lamports ?? 0n);
    case "K": return subjectKind(r, program);
    case "U": return subjectOwner(r, program);
    case "Z": return commas(r.dataLen ?? 0);
    case "G": return commas(r.skipped ?? 0);
    case "C": return counted(r.questions ?? 0, "QUESTION", "QUESTIONS");
    case "F": return commas(fdiv(r.seconds ?? 0, 3600));
    case "V": return commas(fdiv(r.drift ?? 0, 10));
    case "J": return counted(r.entries ?? 0, "ENTRY", "ENTRIES");
    case "Y": return journal.MOODS[r.mood] ?? "QUIET";
    case "X": return counted(r.minted ?? 0, "PIECE", "PIECES");
    case "1": return r.minted ? pieceName(r.newest, r.newestNum) : "STILL TO COME";
    default: return "";
  }
}

// ---- transaction logs ----

export const EVIDENCE = "OMEN-5 EVIDENCE";
const b64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

// The evidence line absorb writes: the reply header from the index on (slot, counters, topic, what the chain said,
// the journal readings and the address read), the mind state the reply started from, the question and the text.
// With art: the art account, the picture, the notes, the mode, the key, what was asked for and the names.
// Enough to recompute the reply after its account is closed.
export function parseEvidence(logs) {
  for (const line of logs || []) {
    if (!line.startsWith("Program data: ")) continue;
    const f = line.slice(14).split(" ").map(b64);
    const tag = f.length >= 5 ? new TextDecoder().decode(f[0]) : "";
    if (tag !== EVIDENCE) continue;
    const ev = { ...record(f[1], 0), startH: Int8Array.from(f[2]), query: f[3], text: String.fromCharCode(...f[4]), art: null };
    if (f.length >= 10) {
      const want = f[8][2];
      ev.art = {
        account: b58encode(f[5]), px: f[6], notes: Array.from(f[7]), mode: f[8][0], tonic: f[8][1], want,
        draws: !!(want & WANT_DRAW), sings: !!(want & WANT_SING),
        picName: zstr(f[9].subarray(0, NAME_MAX)), songName: zstr(f[9].subarray(NAME_MAX, 2 * NAME_MAX)),
      };
    }
    return ev;
  }
  return null;
}

// Omen's log lines for questions as events: a letter written with the three strongest candidates, the ask, the art,
// the names, the finished reply and the rent returned. Journal entries log with J#: they are one "entry" event
// each, with no index, so they never mix with questions.
// Compute used is attached to the event before it.
const NAMES = { SPACE: " ", NEWLINE: "\n", END: "\n" };
const ch = (n) => NAMES[n] ?? n;
export function parseLogs(logs) {
  const out = [];
  for (const line of logs || []) {
    let m = line.match(/OMEN-1 #(\d+) W(\d+) (\S+) \| (\S+) ([\d.]+)% (\S+) ([\d.]+)% (\S+) ([\d.]+)%/);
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
    m = line.match(/OMEN-1 #(\d+) SUBJECT (\S+) LAMPORTS (\d+) BYTES (\d+) OWNER (\S+) EXECUTABLE (\d)$/);
    if (m) { out.push({ kind: "subject", index: +m[1], address: m[2], lamports: BigInt(m[3]), dataLen: +m[4], owner: m[5], executable: m[6] === "1" }); continue; }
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
    m = line.match(/OMEN-1 #(\d+) NAMED (PICTURE|SONG) (.+)$/);
    if (m) { out.push({ kind: "named", index: +m[1], what: m[2].toLowerCase(), name: m[3] }); continue; }
    m = line.match(/OMEN-1 #(\d+) DONE$/);
    if (m) { out.push({ kind: "done", index: +m[1] }); continue; }
    m = line.match(/OMEN-1 (REPLY )?J#(\d+)/);
    if (m) {
      const e = out.find((x) => x.kind === "entry");
      if (e) e.done ||= !!m[1];
      else out.push({ kind: "entry", number: +m[2], done: !!m[1] });
      continue;
    }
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

export function entryRng(slot, number) {
  const r = ((Number(BigInt(slot) & 0xffffffffn) ^ Math.imul(number >>> 0, 2654435761) ^ 0x7f4a7c15) >>> 0);
  return r === 0 ? 1 : r;
}

// The writer's first state: the topic's start state plus a quarter of the mind, clamped. Same as the program.
export function startState(m, topic, mind) {
  const H = m.H, e = m.router.E;
  return Int8Array.from({ length: H }, (_, k) => Math.max(-127, Math.min(127, e[topic * H + k] + (mind[k] >> 2))));
}

// Writes a reply the way the program does. rec holds the slot, index, counters, chain values, journal readings and
// address read when the reply opened, and the art names once the art is made. Returns the text, the raw characters
// sampled, the final state and the topic.
export function writeReply(m, rec, startH, topic, rng = rec.kind === KIND_ENTRY ? entryRng(rec.slot, rec.index) : replyRng(rec.slot, rec.index), program = "") {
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
    if (pending) { pending = false; text += live(rec, ch, program).slice(0, MAX_REPLY - text.length); }
    else if (ch === ">") pending = true;
    else text += ch;
  }
  return { text, raw, h, rng, topic };
}

// The topic a reply was written from: a question is routed again, a journal entry gets the mood its readings give.
export function referenceTopic(m, ev) {
  if (ev.kind === KIND_ENTRY) {
    // The header's seed moves on as the entry is written, so the mood's coin comes from the seed the entry opened with.
    const mood = journal.moodOf(ev.index, ev.questions, ev.artAsks, ev.quiet, ev.mints ?? 0, journal.coin(entryRng(ev.slot, ev.index)));
    return { topic: m.router.labels.indexOf(journal.moodLabel(mood, ev.mints ?? 0)), mood };
  }
  return classify(m.router, ev.query, ev.subject);
}

// The picture, song and names for a reply, as the program makes them before it writes.
export function referenceArt(a, ev) {
  const h = art.artInput(ev.startH, ev.slot, ev.index);
  const s = art.sing(a, h);
  const px = art.draw(a.pic, h);
  return {
    px, notes: s.notes, mode: s.cls, tonic: s.tonic,
    picName: art.pictureName(a.names, px, a.pic.size),
    songName: art.songName(a.names, s.notes, a.song.vocab, s.cls, a.sng.C),
  };
}

// Recomputes a reply from its evidence: works out the topic again, then the art (with its names) when the reply had
// any, then writes from the recorded mind state.
export function referenceReply(m, ev, a = null, program = "") {
  const route = referenceTopic(m, ev);
  let rec = ev;
  if (ev.art && a) {
    const ra = referenceArt(a, ev);
    rec = { ...ev, art: { ...ev.art, picName: ev.art.draws ? ra.picName : "", songName: ev.art.sings ? ra.songName : "" } };
  }
  return { ...writeReply(m, rec, ev.startH, route.topic, undefined, program), route };
}

// Checks a reply's art evidence against the reference. A part that was asked for must match it, names included, and
// a part that was not asked for must be empty. Returns null for a part that was not asked for.
export function checkArt(a, ev) {
  const ra = referenceArt(a, ev);
  const e = ev.art;
  const picture = e.draws ? ra.px.every((v, i) => v === e.px[i]) && ra.picName === e.picName : null;
  const song = e.sings
    ? ra.notes.length === e.notes.length && ra.notes.every((v, i) => v === e.notes[i]) && ra.mode === e.mode && ra.tonic === e.tonic && ra.songName === e.songName
    : null;
  const empty = (e.draws || e.px.every((v) => v === 0)) && (e.sings || e.notes.length === 0);
  return { picture, song, ok: empty && picture !== false && song !== false && (e.draws || e.sings), names: { picture: ra.picName, song: ra.songName } };
}

export { b58decode, b58encode, b64decode, b64encode, journal };
