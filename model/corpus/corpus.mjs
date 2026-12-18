// The engine's corpus builder. A character pack in characters/<name>/ describes a personality: its topics, the ways
// people ask about each one, its answers, its moods and what it says to anything off topic. This turns a pack into the
// training text, the topic list and the router's question set, and checks the pack against what the program needs.
//
// usage: node model/corpus/corpus.mjs characters/<name> <out folder>
//
// Writes train.txt (one exchange per block, "> QUESTION\nANSWER\n\n"), topics.json, topics.router.tsv,
// answers.json, answers.questions.json and facts.json. The same pack always gives the same files.
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { b58encode } from "../../web/sol.js";
import * as Q from "./questions.mjs";

// The nine moods in the program's order (program/src/journal.rs), then the two written after a mint.
export const MOODS = ["BRAND NEW", "INSPIRED", "BUSY", "HAPPY", "CURIOUS", "CALM", "QUIET", "THOUGHTFUL", "LONELY", "HAPPY MINT", "INSPIRED MINT"];
// Codes the program fills after ">" in an answer. See docs/writing-a-personality.md.
export const LIVE = "SEPRTDWBHQNLAIMOKUZGCFVJYX1";
export const ANSWER_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 .,'?!-+/>";
// Always in the vocabulary, so the digits of a fact like PARAMS never change the count they come from.
// model/train_topic.py builds the vocabulary the same way.
export const ALWAYS = "0123456789,\n";
export const MAX_ANSWER = 200;
export const MAX_LABEL = 32;
export const MAX_QUESTION = 96;
const READ_LABELS = { balance: "READ BALANCE", owner: "READ OWNER", account: "READ ACCOUNT" };
const RESERVED = ["DRAW", "SING", "DRAW AND SING"];
const NUMBER_WORDS = ["ONE LETTER", "TWO LETTERS", "THREE LETTERS", "FOUR LETTERS"];

export const DEFAULTS = {
  hidden: 176, // the writer's hidden size
  steps: 9000, // writer training steps
  examples: 60000, // exchanges in the training text
  seed: 7, // seed for the training text
  unknownShare: 0.25, // share of the training text that is off topic
  margin: 30, // how far the best topic must lead before the router trusts it
  routerSeed: 3,
  buckets: 4096, // router buckets. The program reads this from the weights.
  lettersPerStep: 2, // letters per step transaction. Two fit at hidden size 176.
};

const p8 = (n) => Math.ceil(n / 8) * 8;
// Parameter count and weights account size for a model's shape, matching model/quant.py and model/quant_topic.py.
export function shape(H, V, T, B = 4096) {
  const params = 3 * H * (V + H) + 6 * H + V * H + V + T * H + B * T + T;
  const writer = 16 + p8(V) + p8(3 * H * H) + 2 * p8(3 * H * 4) + p8(V * 3 * H * 2) + p8(H * 2) + p8(V * H) + 2 * p8(V * 4) + p8(V * 2) + 3 * 512;
  const router = 16 + p8(B * T) + p8(4 * T) + p8(T * H) + p8(MAX_LABEL * T);
  return { params, bytes: writer + router };
}
const commas = (n) => n.toLocaleString("en-US");

export async function loadPack(dir) {
  const file = path.resolve(dir, "character.mjs");
  if (!fs.existsSync(file)) throw new Error(`${dir} has no character.mjs`);
  const mod = await import(pathToFileURL(file).href);
  if (typeof mod.default !== "function") throw new Error(`${file} must export a default function that writes the topics`);
  const settings = { ...DEFAULTS, ...mod.settings };
  if (!settings.name) throw new Error(`${file} must set settings.name`);
  if (!NUMBER_WORDS[settings.lettersPerStep - 1]) throw new Error("settings.lettersPerStep must be 1 to 4");
  return { dir: path.resolve(dir), settings, facts: mod.facts || {}, write: mod.default };
}

// Runs the pack's topic function and returns its topics in order, its off-topic settings and any problems.
function collect(pack) {
  const T = [];
  let beyond = null;
  const builder = {
    // Ways to ask, answers, and how often the topic comes up in training. A label is the topic's name on chain.
    topic(q, a, weight = 1, { label } = {}) {
      T.push({ q, a, weight, label });
    },
    // More ways to ask an existing topic, found by its first question.
    more(first, qs) {
      const t = T.find((x) => x.q[0] === first);
      if (!t) throw new Error("no topic " + first);
      t.q.push(...qs);
    },
    // Requests the program acts on. The engine has the questions, the character writes the answers.
    draw(a, { weight = 1, questions = Q.DRAW_QUESTIONS } = {}) {
      T.push({ q: [...questions], a, weight, label: "DRAW", engine: true });
    },
    sing(a, { weight = 1, questions = Q.SING_QUESTIONS } = {}) {
      T.push({ q: [...questions], a, weight, label: "SING", engine: true });
    },
    drawAndSing(a, { weight = 1, questions = Q.DRAW_AND_SING_QUESTIONS } = {}) {
      T.push({ q: [...questions], a, weight, label: "DRAW AND SING", engine: true });
    },
    // Questions that name an address. kind is balance, owner or account.
    read(kind, a, weight = 1, { questions = Q.READ_QUESTIONS[kind] } = {}) {
      if (!READ_LABELS[kind]) throw new Error(`read kind must be balance, owner or account, not ${kind}`);
      T.push({ q: [...questions], a, weight, label: READ_LABELS[kind], engine: true });
    },
    // Journal entries by mood. Nobody asks these, so they have no questions.
    moods(byMood) {
      for (const m of Object.keys(byMood)) if (!MOODS.includes(m)) throw new Error(`unknown mood ${m}. Moods are ${MOODS.join(", ")}`);
      for (const m of MOODS) if (byMood[m]) T.push({ q: [], a: byMood[m], weight: 0, key: `MOOD ${m}`, label: `MOOD ${m}`, engine: true });
    },
    // What the character says to anything off topic, and which questions count as off topic.
    beyond(opts) {
      if (beyond) throw new Error("beyond() is called once");
      beyond = opts;
    },
  };
  pack.write(builder);
  if (!beyond) throw new Error("the character must call beyond() with its off-topic answers");
  return { T, beyond };
}

export function buildCorpus(pack) {
  const { settings: S } = pack;
  const { T, beyond } = collect(pack);
  const problems = [], notes = [];

  // Never train on a held-out question.
  const heldDir = path.join(pack.dir, "heldout");
  const HELD = new Set((fs.existsSync(heldDir) ? fs.readdirSync(heldDir).filter((f) => f.endsWith(".txt")).sort() : [])
    .flatMap((f) => fs.readFileSync(path.join(heldDir, f), "utf8").split("\n"))
    .map((l) => l.trim()).filter((l) => l && !l.startsWith("#")));

  const drop = beyond.drop || (() => false);
  const nouns = beyond.nouns || Q.NOUNS, templates = beyond.templates || Q.UNKNOWN_TEMPLATES;
  const unknownQs = [];
  for (const t of templates) for (const n of nouns) unknownQs.push(t.replace("{n}", n));
  unknownQs.push(...(beyond.questions || []));
  for (let i = unknownQs.length - 1; i >= 0; i--) if (HELD.has(unknownQs[i]) || drop(unknownQs[i])) unknownQs.splice(i, 1);
  const generalQs = (beyond.general || Q.GENERAL).filter((q) => !HELD.has(q) && !drop(q));
  const junk = (beyond.junk || Q.JUNK).filter((q) => !drop(q));
  const UNKNOWN_A = beyond.answers;
  const UNKNOWN_LABEL = beyond.label || "OFF TOPIC";

  const TOPICS = T.map((t) => ({ key: t.key || t.q[0], label: t.label || t.q[0].toUpperCase().replace(/[^A-Z0-9 ']/g, "").trim(), a: t.a }));
  TOPICS.push({ key: "UNKNOWN", label: UNKNOWN_LABEL, a: UNKNOWN_A });

  // ---------- checks ----------
  const seen = new Map();
  for (const t of TOPICS) {
    if (!t.label) problems.push(`topic "${t.key}" has an empty label. Give it one with { label }.`);
    if (t.label.length > MAX_LABEL) problems.push(`label "${t.label}" is longer than ${MAX_LABEL} characters`);
    if (seen.has(t.label)) problems.push(`two topics are labelled "${t.label}"`);
    seen.set(t.label, t);
    if (!t.a?.length) problems.push(`topic "${t.key}" has no answers`);
  }
  const keys = new Set();
  for (const t of TOPICS) { if (keys.has(t.key)) problems.push(`two topics start with the question "${t.key}"`); keys.add(t.key); }
  for (const [i, t] of T.entries()) {
    // Labels the program acts on come only from the builder functions made for them.
    const l = TOPICS[i].label;
    if (!t.engine && (RESERVED.includes(l) || l.startsWith("READ ") || l.startsWith("MOOD ")))
      problems.push(`label "${l}" makes the program act. Use draw(), sing(), drawAndSing(), read() or moods() for it.`);
    for (const q of t.q) {
      if (q.replace("{A}", "") !== q.replace("{A}", "").toLowerCase()) problems.push(`question "${q}" should be lower case`);
      if (Buffer.byteLength(q) > MAX_QUESTION) problems.push(`question "${q}" is longer than the program's ${MAX_QUESTION} bytes`);
    }
  }
  const moods = MOODS.filter((m) => !seen.has(`MOOD ${m}`));
  if (moods.length) notes.push(`no journal answers for ${moods.join(", ")}. The journal cannot write those moods until they exist.`);
  for (const l of RESERVED) if (!seen.has(l)) notes.push(`no ${l} topic, so the model will not ${l.toLowerCase()} when asked`);
  const asked = new Set(T.flatMap((t) => t.q));
  const both = [...new Set([...unknownQs, ...generalQs, ...junk])].filter((q) => asked.has(q));
  if (both.length) notes.push(`${both.length} off-topic question${both.length > 1 ? "s are" : " is"} also a topic question: ${both.slice(0, 5).join(", ")}`);
  const leaked = [...HELD].filter((q) => asked.has(q));
  if (leaked.length) notes.push(`${leaked.length} held-out question${leaked.length > 1 ? "s are" : " is"} also a topic question, so the held-out score counts ${leaked.length > 1 ? "them" : "it"} as seen: ${leaked.join(", ")}`);

  // ---------- facts ----------
  // Facts the engine works out from the model's shape, and the pack's own. {NAME} in an answer is replaced by its fact.
  const H = S.hidden, nT = TOPICS.length;
  let facts = {};
  const fill = (s) => s.replace(/\{(\w+)\}/g, (_, k) => (k in facts ? facts[k] : `{${k}}`));
  for (const k of ["H", "TOPICS", "VOCAB", "PARAMS", "WEIGHTS_KB", "LPT_TEXT"]) if (k in pack.facts) problems.push(`fact ${k} is worked out by the engine. Remove it from character.mjs.`);
  let V = 0;
  for (let i = 0; i < 3; i++) {
    const { params, bytes } = shape(H, V, nT, S.buckets);
    facts = { ...pack.facts, H: String(H), TOPICS: String(nT), VOCAB: String(V), PARAMS: commas(params), WEIGHTS_KB: commas(Math.floor(bytes / 1024)), LPT_TEXT: NUMBER_WORDS[S.lettersPerStep - 1] };
    const v = new Set(TOPICS.flatMap((t) => t.a || []).map(fill).join("") + ALWAYS).size;
    if (v === V) break;
    V = v;
  }
  const allowed = new Set(ANSWER_CHARS);
  for (const t of TOPICS) for (const raw of t.a || []) {
    const a = fill(raw);
    for (const m of a.matchAll(/\{(\w+)\}/g)) problems.push(`${t.label}: {${m[1]}} is not a fact. Add it to facts in character.mjs: ${raw}`);
    if (a !== a.toUpperCase()) problems.push(`${t.label}: answers are upper case: ${a}`);
    const bad = [...a].find((c) => !allowed.has(c) && c !== "{" && c !== "}");
    if (bad) problems.push(`${t.label}: the model cannot write "${bad}": ${a}`);
    for (const m of a.matchAll(/>(.?)/g)) if (!LIVE.includes(m[1])) problems.push(`${t.label}: ">${m[1]}" is not a live value: ${a}`);
    if (a.length > MAX_ANSWER) problems.push(`${t.label}: answer is longer than ${MAX_ANSWER} characters: ${a}`);
  }
  if (problems.length) {
    const e = new Error(`${problems.length} problem${problems.length > 1 ? "s" : ""} in ${pack.dir}\n  ` + problems.join("\n  "));
    e.problems = problems;
    throw e;
  }

  // ---------- generation ----------
  // mulberry32. A float LCG here once cycled after about 10,000 draws and repeated the same few hundred questions.
  let seed = Number(S.seed) >>> 0;
  const rand = () => {
    seed = (seed + 0x6d2b79f5) >>> 0;
    let t = seed;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const pick = (a) => a[Math.floor(rand() * a.length)];
  const LETTERS = "abcdefghijklmnopqrstuvwxyz";
  // A random devnet address, for the questions that read one.
  const address = () => b58encode(Uint8Array.from({ length: 32 }, () => Math.floor(rand() * 256)));

  // One typing mistake: a dropped, doubled, swapped or wrong letter.
  function typo(s) {
    if (s.length < 4) return s;
    const i = 1 + Math.floor(rand() * (s.length - 1));
    const r = rand();
    if (r < 0.3) return s.slice(0, i) + s.slice(i + 1);
    if (r < 0.55) return s.slice(0, i - 1) + s[i] + s[i - 1] + s.slice(i + 1);
    if (r < 0.75) return s.slice(0, i) + s[i] + s.slice(i);
    return s.slice(0, i) + pick(LETTERS) + s.slice(i + 1);
  }

  // How people start and end a question to this character. callName is what they call it, in lower case.
  const n = S.callName;
  const PREFIX = S.prefixes || [...(n ? [`${n} `, `hey ${n} `] : []), "yo ", ...(n ? [`${n}, `] : []), "can you tell me ", "i want to know ", "quick question, ", "so ", "please tell me "];
  const SUFFIX = S.suffixes || [" please", " ser", ...(n ? [` ${n}`] : []), " bro", " pls"];
  const SWAP = [[/\byou\b/g, "u", 0.12], [/\byour\b/g, "ur", 0.12], [/\bare\b/g, "r", 0.08], [/\bwhat is\b/g, "whats", 0.15], [/\bwhat's\b/g, "whats", 0.3], [/\bwhat\b/g, "wat", 0.05], [/\bplease\b/g, "pls", 0.3]];
  const FILLER = ["really", "like", "um", "uh", "so", "just", "even", "pls", "now", "basically", "honestly", "literally", "right", "well", "then", "also", "again", "ever", "here"];

  // Changes at the word level, so the model learns to key on the words that matter in a question.
  function words(q) {
    let s = q;
    for (const [re, to, p] of SWAP) if (rand() < p) s = s.replace(re, to);
    const w = s.split(" ");
    if (w.length >= 3 && rand() < 0.15) w.splice(Math.floor(rand() * w.length), 1);
    if (w.length >= 2 && rand() < 0.2) w.splice(1 + Math.floor(rand() * (w.length - 1)), 0, pick(FILLER));
    return w.join(" ");
  }

  // Variation in how people type: word changes, prefixes, suffixes, typos, missing or doubled punctuation.
  function vary(q) {
    let s = words(q);
    const r = rand();
    if (r < 0.25) s = pick(PREFIX) + s;
    if (rand() < 0.08) s = s.replace(/[?]$/, "") + pick(SUFFIX);
    if (rand() < 0.3) s = s.replace(/[?.!]+$/, "");
    else if (rand() < 0.3 && !/[?]$/.test(s)) s = s + "?";
    if (rand() < 0.05) s = s + "??";
    if (rand() < 0.22) s = typo(s);
    if (rand() < 0.06) s = typo(s);
    return s.toUpperCase();
  }

  // Topic order is the router's class order. Off topic comes last.
  const tidx = new Map(TOPICS.map((t, i) => [t.key, i]));
  const routed = [];
  const total = T.reduce((a, t) => a + t.weight * t.q.length, 0);
  const out = [];
  for (let i = 0; i < S.examples; i++) {
    let q, a;
    if (rand() < S.unknownShare) {
      const r = rand();
      if (r < 0.45) q = pick(unknownQs);
      else if (r < 0.8) q = pick(generalQs);
      else if (r < 0.9) q = pick(junk);
      else q = Array.from({ length: 3 + Math.floor(rand() * 8) }, () => pick(LETTERS)).join("");
      a = pick(UNKNOWN_A);
      routed.push(tidx.get("UNKNOWN"));
    } else {
      let r = rand() * total;
      let t = T[0];
      for (const x of T) {
        r -= x.weight * x.q.length;
        if (r <= 0) { t = x; break; }
      }
      q = pick(t.q).replace("{A}", address);
      a = pick(t.a);
      routed.push(tidx.get(t.q[0]));
    }
    out.push(`> ${vary(q)}\n${fill(a)}\n\n`);
  }

  const topics = TOPICS.map((t) => ({ key: t.key, label: t.label, answers: t.a.map(fill) }));
  const answers = {};
  for (const t of T) for (const x of t.a) answers[fill(x)] = t.key || t.q[0];
  for (const x of UNKNOWN_A) answers[fill(x)] = "UNKNOWN";
  const questions = {};
  for (const t of T) if (t.q.length) questions[t.q[0]] = t.q;
  return {
    text: out.join(""),
    topics,
    router: out.map((b, i) => `${routed[i]}\t${b.split("\n")[0].slice(2)}`).join("\n") + "\n",
    answers,
    questions,
    facts,
    notes,
    chars: [...new Set(topics.flatMap((t) => t.answers).join("") + ALWAYS)].sort().join(""),
  };
}

export function writeCorpus(c, outDir) {
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, "train.txt"), c.text);
  fs.writeFileSync(path.join(outDir, "topics.json"), JSON.stringify(c.topics, null, 1));
  fs.writeFileSync(path.join(outDir, "topics.router.tsv"), c.router);
  fs.writeFileSync(path.join(outDir, "answers.json"), JSON.stringify(c.answers, null, 1));
  fs.writeFileSync(path.join(outDir, "answers.questions.json"), JSON.stringify(c.questions));
  fs.writeFileSync(path.join(outDir, "facts.json"), JSON.stringify(c.facts, null, 1) + "\n");
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const [dir, outDir] = process.argv.slice(2);
  if (!dir || !outDir) {
    console.error("usage: node model/corpus/corpus.mjs characters/<name> <out folder>");
    process.exit(1);
  }
  try {
    const pack = await loadPack(dir);
    const c = buildCorpus(pack);
    writeCorpus(c, outDir);
    for (const n of c.notes) console.error("note: " + n);
    const nA = c.topics.reduce((n, t) => n + t.answers.length, 0);
    console.error(`${pack.settings.name}: ${c.topics.length} topics, ${nA} answers, ${c.chars.length} answer characters, ${c.facts.PARAMS} parameters`);
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}
