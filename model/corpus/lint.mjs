// Checks a model's training text before it is used. Fails on AI writing tells, unknown characters and long answers.
// usage: node model/corpus/lint.mjs build/<name>/train.txt
import fs from "node:fs";

const text = fs.readFileSync(process.argv[2], "utf8");
const ALLOWED = new Set("ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 .,'?!-+/>\n");
const MAX_REPLY = 200;

// Common chatbot writing tells, as they would appear in upper case.
const TELLS = [
  [/[–—]|--/, "dash"],
  [/\bNOT (JUST|ONLY|MERELY)\b/, "not just X but Y"],
  [/\b(IT'S|IT IS|THIS IS|THAT IS) NOT [A-Z ]+, (IT'S|IT IS)\b/, "it's not X, it's Y"],
  [/\b(TESTAMENT|DELVE|TAPESTRY|LANDSCAPE|CRUCIAL|PIVOTAL|ROBUST|SEAMLESS|VIBRANT|SHOWCASE|UNDERSCORE|INTRICATE|MERICULOUS|MEANINGFUL|JOURNEY|REALM|UNLEASH|EMPOWER|ELEVATE|QUIETLY|TRULY|ACTUALLY|ADDITIONALLY)\b/, "AI word"],
  [/\b(AT ITS CORE|IN REALITY|FUNDAMENTALLY|THE REAL QUESTION|WHAT REALLY MATTERS|HERE'S THE THING|LET'S|GREAT QUESTION|CERTAINLY|AS AN AI|I HOPE THIS|FEEL FREE|HAPPY TO HELP|LET ME KNOW)\b/, "chatbot or staging phrase"],
  [/\b(SERVES AS|STANDS AS|BOASTS)\b/, "avoids is/has"],
];

const blocks = text.split("\n\n").filter(Boolean);
const answers = new Map();
let bad = 0;
for (const b of blocks) {
  const [q, a, ...rest] = b.split("\n");
  if (!q.startsWith("> ") || !a || rest.length) { console.log("BAD BLOCK", JSON.stringify(b)); bad++; continue; }
  if (a.length > MAX_REPLY) { console.log(`LONG (${a.length})`, a); bad++; }
  answers.set(a, (answers.get(a) || 0) + 1);
}
for (const a of answers.keys()) {
  for (const [re, name] of TELLS) if (re.test(a)) { console.log(`TELL ${name}:`, a); bad++; }
}
const chars = new Set(text);
const unknown = [...chars].filter((c) => !ALLOWED.has(c));
if (unknown.length) { console.log("UNKNOWN CHARS", JSON.stringify(unknown.join(""))); bad++; }
console.log(`${blocks.length} exchanges, ${answers.size} distinct answers, ${text.length} bytes, ${chars.size} characters used`);
console.log(bad ? `${bad} PROBLEMS` : "CLEAN");
process.exit(bad ? 1 : 0);
