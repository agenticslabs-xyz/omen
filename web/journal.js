// Omen's journal: the mood rule and the journal account. Must match program/src/journal.rs.

import { b58encode } from "./sol.js";

export const GAP_SECS = 4 * 3600;
export const HDR = 88;
export const KEEP = 12;
export const TEXT = 120;
export const START = 360;
export const ring = (H) => (HDR + H + 7) & ~7;
export const entrySize = (H) => (START + H + 7) & ~7;

export const MOODS = ["BRAND NEW", "INSPIRED", "BUSY", "HAPPY", "CURIOUS", "CALM", "QUIET", "THOUGHTFUL", "LONELY"];
export const [BRAND_NEW, INSPIRED, BUSY, HAPPY, CURIOUS, CALM, QUIET, THOUGHTFUL, LONELY] = MOODS.map((_, i) => i);
export const BUSY_FROM = 10;
export const HAPPY_FROM = 4;
export const LONELY_AFTER = 2;

// The bit of an entry's seed that picks between two moods.
export const coin = (rng) => (rng >>> 16) & 1;

// The mood for an entry, from Omen's own life since the last one. opened is how many entries came before it,
// questions and art what the mind heard since, quiet how many entries in a row before this one had no questions,
// minted how many of its pieces were minted since.
export function moodOf(opened, questions, art, quiet, minted, c) {
  if (opened === 0) return BRAND_NEW;
  if (minted > 0) return (c & 1) === 0 ? HAPPY : INSPIRED;
  if (art > 0) return INSPIRED;
  if (questions >= BUSY_FROM) return BUSY;
  if (questions >= HAPPY_FROM) return HAPPY;
  if (questions > 0) return (c & 1) === 0 ? CURIOUS : CALM;
  if (quiet >= LONELY_AFTER) return LONELY;
  return (c & 1) === 0 ? QUIET : THOUGHTFUL;
}

// The topic an entry writes from. A mint gives HAPPY and INSPIRED their own lines.
export const moodLabel = (mood, minted) => `MOOD ${MOODS[mood]}${minted > 0 && (mood === HAPPY || mood === INSPIRED) ? " MINT" : ""}`;

// State drift: how far the mind's hidden state moved from where the last entry left it, as the mean absolute change
// per unit in tenths of a percent of the full range.
export function drift(now, then) {
  let total = 0;
  for (let k = 0; k < now.length; k++) total += Math.abs(now[k] - then[k]);
  return Math.floor((total * 1000) / (254 * Math.max(1, now.length)));
}

const dv = (u8) => new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
const text = (b) => String.fromCharCode(...b).replace(/\0+$/, "");

// The journal account: counters, the mind as the last entry left it, and the last KEEP entries, newest first.
export function parseJournal(data, H) {
  if (text(data.subarray(0, 4)) !== "JRNL") throw new Error("not a journal account");
  const v = dv(data);
  const u = (o) => Number(v.getBigUint64(o, true));
  const opened = u(40), finished = u(48);
  const size = entrySize(H), r0 = ring(H);
  const entries = [];
  // An entry that was opened but never finished leaves a gap, so the walk starts from the newest number opened.
  for (let n = opened - 1; n >= 0 && n >= opened - KEEP; n--) {
    const e = data.subarray(r0 + (n % KEEP) * size, r0 + (n % KEEP) * size + size);
    const ev = dv(e);
    const eu = (o) => Number(ev.getBigUint64(o, true));
    // A slot not yet written is all zeros, which would read as entry 0 at slot 0.
    if (eu(0) !== n || eu(8) === 0) continue;
    const len = ev.getUint16(112, true);
    entries.push({
      number: n, slot: eu(8), unix: Number(ev.getBigInt64(16, true)), mood: e[24], moodName: MOODS[e[24]] ?? "QUIET",
      quiet: e[26], drift: ev.getUint32(28, true), questions: eu(32), seconds: eu(40), artAsks: eu(48), minted: ev.getUint32(116, true),
      epoch: eu(56), slotIndex: eu(64), slotsInEpoch: eu(72),
      name: text(e.subarray(80, 112)), text: String.fromCharCode(...e.subarray(TEXT, TEXT + len)),
      startH: Int8Array.from(e.subarray(START, START + H)),
    });
  }
  return {
    mind: b58encode(data.subarray(8, 40)), opened, finished, lastOpened: u(56), asksThen: u(64),
    lastMood: data[72] === 255 ? null : data[72], quiet: data[73], artsThen: v.getUint32(76, true), mintedThen: v.getUint32(80, true), snapshot: Int8Array.from(data.subarray(HDR, HDR + H)), entries,
  };
}

// The Clock sysvar, which the program reads for the time. Its unix time is at byte 32.
export const CLOCK = "SysvarC1ock11111111111111111111111111111111";
export const clockUnix = (data) => Number(new DataView(data.buffer, data.byteOffset, data.byteLength).getBigInt64(32, true));

// Seconds until the program allows the next entry, from the journal and the chain's unix time.
export const nextIn = (j, unix) => (j.opened === 0 ? 0 : Math.max(0, j.lastOpened + GAP_SECS - unix));
