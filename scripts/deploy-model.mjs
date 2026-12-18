// Puts a built model on chain: uploads the weights and art, creates the gallery if asked, boots the mind, creates the
// journal and writes its first entry. Then prints the relayer settings for wrangler.toml. Each step checks the chain
// first, so running it again picks up where it stopped.
//
// usage: npm run deploy-model -- characters/<name> --rpc <url> --program <program id> --payer <keypair.json>
//          [--uri https://<host>/nft]   create the program's gallery and collection, signed by the upgrade authority
//          [--authority <keypair.json>] the program's upgrade authority, for --uri (default: the payer)
//          [--build build/<name>]       where the build is (default build/<name>)
//          [--keys keys/<name>]         where the weights and art keypairs go (default keys/<name>)
//          [--no-journal]               skip the journal
//
// The payer pays the rent, about 2.7 SOL for a model the size of Omen-1, most of it for the weights account.
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { b58decode, b58encode, Rpc } from "../web/sol.js";
import * as omen from "../web/omen.js";
import { loadPack } from "../model/corpus/corpus.mjs";

// Problems are reported as a message, not a stack trace.
for (const e of ["uncaughtException", "unhandledRejection"]) process.on(e, (err) => { console.error(`\n${err?.message || err}`); process.exit(1); });

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const VALUED = ["--rpc", "--program", "--payer", "--uri", "--authority", "--build", "--keys"];
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const packArg = args.find((a, i) => !a.startsWith("--") && !VALUED.includes(args[i - 1]));
const rpcUrl = opt("--rpc"), programId = opt("--program"), payerFile = opt("--payer");
if (!packArg || !rpcUrl || !programId || !payerFile) {
  console.error("usage: npm run deploy-model -- characters/<name> --rpc <url> --program <program id> --payer <keypair.json> [--uri https://<host>/nft]");
  process.exit(1);
}
const pack = await loadPack(packArg);
const id = path.basename(pack.dir);
const build = path.resolve(opt("--build", path.join(ROOT, "build", id)));
const keys = path.resolve(opt("--keys", path.join(ROOT, "keys", id)));
const weightsBin = path.join(build, "weights.bin"), artBin = path.join(build, "art.bin");
if (!fs.existsSync(weightsBin)) throw new Error(`no weights in ${build}. Run npm run build-model -- ${packArg} first.`);
const hasArt = fs.existsSync(artBin);

const cli = (cmd, ...rest) => {
  const argv = ["scripts/cli.mjs", cmd, ...rest];
  // The RPC URL can carry a provider key, so it never goes to the console.
  console.log(`\n$ node ${argv.map((x) => (x === rpcUrl ? "<rpc>" : x)).join(" ")}`);
  const r = spawnSync(process.execPath, argv, { cwd: ROOT, stdio: "inherit" });
  if (r.status !== 0) throw new Error(`${cmd} failed`);
};
const keypair = (name) => {
  const f = path.join(keys, `${name}.json`);
  if (!fs.existsSync(f)) {
    fs.mkdirSync(keys, { recursive: true });
    cli("keygen", f);
  }
  return { file: f, address: b58encode(Uint8Array.from(JSON.parse(fs.readFileSync(f, "utf8"))).subarray(32, 64)) };
};
const common = ["--rpc", rpcUrl, "--program", programId];

const weights = keypair("weights");
cli("upload", ...common, "--payer", payerFile, "--model", weights.file, "--blob", weightsBin);
let art = null;
if (hasArt) {
  art = keypair("art");
  cli("upload", ...common, "--payer", payerFile, "--model", art.file, "--blob", artBin);
}
if (opt("--uri")) cli("gallery-init", ...common, "--payer", opt("--authority", payerFile), "--uri", opt("--uri"));
cli("boot", ...common, "--model", weights.address, "--payer", payerFile);

const program = b58decode(programId);
const [mind] = await omen.mindAddress(program, b58decode(weights.address));
const [journal] = await omen.journalAddress(program, mind);
const rpc = new Rpc(rpcUrl);
if (!args.includes("--no-journal") && hasArt) {
  const existed = !!(await rpc.getAccount(b58encode(journal)));
  cli("journal-init", ...common, "--model", weights.address, "--payer", payerFile);
  if (!existed) cli("journal", ...common, "--model", weights.address, "--art", art.address, "--payer", payerFile);
} else if (!hasArt) console.log("\nNo art account, so no journal. Journal entries draw a picture.");

const [gallery] = await omen.galleryAddress(program);
const deployed = {
  name: pack.settings.name, rpc: rpcUrl.replace(/\?.*$/, ""), program: programId, weights: weights.address, art: art?.address || null,
  mind: b58encode(mind), journal: b58encode(journal), gallery: (await rpc.getAccount(b58encode(gallery))) ? b58encode(gallery) : null,
};
fs.writeFileSync(path.join(build, "deploy.json"), JSON.stringify(deployed, null, 1) + "\n");
console.log(`
${pack.settings.name} is on chain. The addresses are in ${path.relative(ROOT, path.join(build, "deploy.json"))}.

Relayer settings for worker/wrangler.toml:

PROGRAM_ID = "${programId}"
MODEL_ID = "${weights.address}"${art ? `\nART_ID = "${art.address}"` : ""}
LETTERS_PER_STEP = "${pack.settings.lettersPerStep}"
NAME = "${pack.settings.name}"

Ask it something:
node scripts/cli.mjs ask --rpc <url> --program ${programId} --model ${weights.address}${art ? ` --art ${art.address}` : ""} --payer ${path.relative(ROOT, path.resolve(payerFile))} "who are you"`);
