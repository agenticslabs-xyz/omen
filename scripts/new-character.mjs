// Starts a new character from the template: copies characters/template to characters/<folder> and gives it a name.
//
// usage: npm run new-character -- <folder> [--name "Display Name"]
//
// The name goes into the settings, the answers and the held-out questions. People will call it by the name in lower
// case, so pick one that reads well in a sentence like "hey nova, what slot is it".
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const ni = args.indexOf("--name");
const folder = args.find((a, i) => !a.startsWith("--") && (ni < 0 || i !== ni + 1));
if (!folder || !/^[a-z0-9][a-z0-9-]*$/.test(folder)) {
  console.error('usage: npm run new-character -- <folder> [--name "Display Name"]\nThe folder name uses lower case letters, digits and dashes.');
  process.exit(1);
}
const name = ni >= 0 ? args[ni + 1] : folder.split("-").map((w) => w[0].toUpperCase() + w.slice(1)).join(" ");
if (!/^[A-Za-z0-9][A-Za-z0-9 '-]*$/.test(name) || name.length > 24) {
  console.error("The name can use letters, digits, spaces, apostrophes and dashes, up to 24 characters, so the model can write it.");
  process.exit(1);
}
const dest = path.join(ROOT, "characters", folder);
if (fs.existsSync(dest)) {
  console.error(`characters/${folder} already exists`);
  process.exit(1);
}

const call = name.toLowerCase();
const swap = (s) => s.replaceAll("SPROUT", name.toUpperCase()).replaceAll("Sprout", name).replaceAll("sprout", call);
const copy = (from, to) => {
  fs.mkdirSync(to, { recursive: true });
  for (const e of fs.readdirSync(from, { withFileTypes: true })) {
    const a = path.join(from, e.name), b = path.join(to, e.name);
    if (e.isDirectory()) copy(a, b);
    else fs.writeFileSync(b, swap(fs.readFileSync(a, "utf8")));
  }
};
copy(path.join(ROOT, "characters", "template"), dest);
console.log(`Made characters/${folder} for ${name}.

Next:
  1. Rewrite the answers in characters/${folder}/character.mjs. docs/writing-a-personality.md explains each part.
  2. Write held-out questions in characters/${folder}/heldout/ before you train.
  3. npm run build-model -- characters/${folder}`);
