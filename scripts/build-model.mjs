// Builds a character pack into a model ready to put on chain: training text, router, writer, weights, checks and art.
//
// usage: npm run build-model -- characters/<name> [options]
//
//   --out <folder>      where the build goes, inside the repository (default build/<name>)
//   --from <stage>      start at this stage, reusing earlier output (corpus, router, writer, check, art)
//   --until <stage>     stop after this stage
//   --steps <n>         writer training steps, overriding the pack's setting (a quick trial run can use far fewer)
//   --no-art            skip the art stage
//   --python            run training with the local python instead of the training image
//   --test-program      after the art stage, run the program's tests against the new art account (needs omen-solana)
//
// Training runs in Docker. The first run builds the omen-train image from docker/train.Dockerfile.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { loadPack, buildCorpus, writeCorpus, shape } from "../model/corpus/corpus.mjs";

// Problems are reported as a message, not a stack trace.
for (const e of ["uncaughtException", "unhandledRejection"]) process.on(e, (err) => { console.error(`\n${err?.message || err}`); process.exit(1); });

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const STAGES = ["corpus", "router", "writer", "check", "art"];
const args = process.argv.slice(2);
const flag = (k) => args.includes(k);
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const VALUED = ["--out", "--from", "--until", "--steps"];
const packArg = args.find((a, i) => !a.startsWith("--") && !VALUED.includes(args[i - 1]));
if (!packArg) {
  console.error("usage: npm run build-model -- characters/<name> [--out build/<name>] [--from stage] [--until stage] [--steps n] [--no-art] [--python]");
  process.exit(1);
}

const pack = await loadPack(packArg);
const S = pack.settings;
const id = path.basename(pack.dir);
const out = path.resolve(opt("--out", path.join(ROOT, "build", id)));
if (path.relative(ROOT, out).startsWith("..")) throw new Error("--out must be inside the repository, so the training image can see it");
const rel = (p) => path.relative(ROOT, p).split(path.sep).join("/");
const from = STAGES.indexOf(opt("--from", "corpus"));
const until = STAGES.indexOf(opt("--until", "art"));
if (from < 0 || until < 0) throw new Error(`stages are ${STAGES.join(", ")}`);
const runs = (s) => STAGES.indexOf(s) >= from && STAGES.indexOf(s) <= until;
const steps = Number(opt("--steps", S.steps));
const heldout = path.join(pack.dir, "heldout");
const hasHeldout = fs.existsSync(heldout) && fs.readdirSync(heldout).some((f) => f.endsWith(".txt"));
const files = {
  topics: path.join(out, "topics.json"),
  router: path.join(out, "router.json"),
  writer: path.join(out, "writer.pt"),
  weights: path.join(out, "weights.bin"),
  art: path.join(out, "art.bin"),
  artDir: path.join(out, "art"),
};
fs.mkdirSync(out, { recursive: true });

function run(cmd, argv, env = {}) {
  console.log(`\n$ ${cmd} ${argv.join(" ")}`);
  const r = spawnSync(cmd, argv, { cwd: ROOT, stdio: "inherit", env: { ...process.env, ...env } });
  if (r.error) throw new Error(`could not run ${cmd}: ${r.error.message}`);
  if (r.status !== 0) throw new Error(`${cmd} failed with exit code ${r.status}`);
}
const node = (script, argv, env) => run(process.execPath, [script, ...argv], env);
let imageReady = false;
function python(script, argv) {
  if (flag("--python")) return run(process.platform === "win32" ? "python" : "python3", [script, ...argv]);
  if (!imageReady) {
    if (spawnSync("docker", ["image", "inspect", "omen-train"], { stdio: "ignore" }).status !== 0) {
      console.log("\nBuilding the omen-train image. This happens once.");
      run("docker", ["build", "-t", "omen-train", "-f", "docker/train.Dockerfile", "docker"]);
    }
    imageReady = true;
  }
  run("docker", ["run", "--rm", "-v", `${ROOT}:/w`, "-w", "/w", "omen-train", "python", script, ...argv]);
}
const sha = (f) => crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex");
const stage = (name) => console.log(`\n==== ${name} ====`);

// ---------- corpus ----------
let facts;
if (runs("corpus")) {
  stage("corpus");
  const c = buildCorpus(pack);
  writeCorpus(c, out);
  for (const n of c.notes) console.log("note: " + n);
  console.log(`${S.name}: ${c.topics.length} topics, ${c.topics.reduce((n, t) => n + t.answers.length, 0)} answers, ${c.chars.length} answer characters`);
  node("model/corpus/lint.mjs", [rel(path.join(out, "train.txt"))]);
}
if (!fs.existsSync(path.join(out, "facts.json"))) throw new Error(`no corpus in ${rel(out)} yet. Run without --from first.`);
facts = JSON.parse(fs.readFileSync(path.join(out, "facts.json"), "utf8"));

// ---------- router ----------
if (runs("router")) {
  stage("router");
  node("scripts/router-train.mjs", [rel(files.topics), rel(files.router), "--margin", String(S.margin), "--seed", String(S.routerSeed), "--buckets", String(S.buckets), ...(hasHeldout ? ["--heldout", rel(heldout)] : [])]);
}

// ---------- writer ----------
if (runs("writer")) {
  stage("writer");
  python("model/train_topic.py", ["--topics", rel(files.topics), "--hidden", String(S.hidden), "--steps", String(steps), "--out", rel(files.writer)]);
  python("model/quant_topic.py", ["--ckpt", rel(files.writer), "--router", rel(files.router), "--topics", rel(files.topics), "--out", rel(files.weights)]);
}

// ---------- check ----------
if (runs("check")) {
  stage("check");
  node("scripts/check-model.mjs", [rel(files.weights)]);
  // The facts the answers quote must describe the weights that were built.
  const blob = fs.readFileSync(files.weights);
  const H = blob.readUInt16LE(4), V = blob.readUInt16LE(6);
  const topics = JSON.parse(fs.readFileSync(files.topics, "utf8"));
  const want = shape(H, V, topics.length, S.buckets);
  const real = { H: String(H), VOCAB: String(V), TOPICS: String(topics.length), WEIGHTS_KB: Math.floor(blob.length / 1024).toLocaleString("en-US"), PARAMS: want.params.toLocaleString("en-US") };
  const wrong = Object.entries(real).filter(([k, v]) => facts[k] !== v);
  if (blob.length !== want.bytes) wrong.push(["size", `${blob.length} bytes, expected ${want.bytes}`]);
  if (wrong.length) throw new Error("the weights do not match the facts in the answers: " + wrong.map(([k, v]) => `${k} is ${v}, answers say ${facts[k]}`).join("; "));
  console.log(`facts match the weights: ${facts.PARAMS} parameters, ${blob.length.toLocaleString("en-US")} bytes`);
  if (hasHeldout) node("scripts/score-model.mjs", [rel(files.weights), "1", "--topics", rel(files.topics), "--heldout", rel(heldout)]);
}

// ---------- art ----------
const labels = JSON.parse(fs.readFileSync(files.topics, "utf8")).map((t) => t.label);
const wantsArt = ["DRAW", "SING", "DRAW AND SING"].some((l) => labels.includes(l));
if (runs("art") && !flag("--no-art") && !wantsArt) console.log("\nNo DRAW or SING topic, so there is no art to build.");
if (runs("art") && !flag("--no-art") && wantsArt) {
  stage("art");
  const A = { states: 2400, songSteps: 1400, pic: {}, ...S.art };
  const d = files.artDir;
  fs.mkdirSync(d, { recursive: true });
  // Melodies are a phrases file, or a folder of MIDI tunes with roots.csv that prep.mjs turns into one.
  let phrases = path.resolve(ROOT, "model/song/melodies/cre-phrases.json");
  if (A.melodies) {
    const m = path.resolve(pack.dir, A.melodies);
    if (fs.statSync(m).isDirectory()) {
      phrases = path.join(d, "phrases.json");
      node("model/song/prep.mjs", [m, phrases]);
    } else phrases = m;
  }
  const names = path.join(d, "names.json");
  fs.copyFileSync(A.names ? path.resolve(pack.dir, A.names) : path.join(ROOT, "model/song/names.json"), names);
  const states = path.join(d, "states.json"), pic = path.join(d, "pic.bin"), song = path.join(d, "song.pt");
  node("model/song/states.mjs", [rel(files.weights), String(A.states), rel(states)], { ART: "1" });
  node("model/song/pic.mjs", [rel(states), rel(pic), rel(path.join(d, "pictures.png"))], { PIC: JSON.stringify(A.pic) });
  if (!rel(phrases).startsWith("..")) {
    python("model/song/train_song.py", ["--phrases", rel(phrases), "--states", rel(states), "--steps", String(A.songSteps), "--out", rel(song)]);
  } else throw new Error("the melodies must be inside the repository, so the training image can see them");
  const buildArt = () => python("model/song/build_art.py", ["--ckpt", rel(song), "--pic", rel(pic), "--names", rel(names), "--out", rel(files.art)]);
  buildArt();
  node("model/song/names.mjs", [rel(files.art), rel(states), rel(names)]);
  buildArt();
  node("model/song/check.mjs", [rel(files.art), rel(states), rel(phrases)]);
  node("model/song/vectors.mjs", [rel(files.art), rel(states), rel(path.join(d, "vectors.txt"))]);
  if (flag("--test-program")) {
    run("docker", ["run", "--rm", "-v", `${ROOT}:/w`, "-w", "/w/program", "-e", `ART_BLOB=/w/${rel(files.art)}`, "-e", `ART_VECTORS=/w/${rel(path.join(d, "vectors.txt"))}`, "omen-solana", "cargo", "test", "--release"]);
  }
}

// ---------- summary ----------
const summary = { name: S.name, settings: S, facts };
if (fs.existsSync(files.weights)) summary.weights = { file: rel(files.weights), bytes: fs.statSync(files.weights).size, sha256: sha(files.weights) };
if (fs.existsSync(files.art)) summary.art = { file: rel(files.art), bytes: fs.statSync(files.art).size, sha256: sha(files.art) };
fs.writeFileSync(path.join(out, "build.json"), JSON.stringify(summary, null, 1) + "\n");
console.log(`\n${S.name} is in ${rel(out)}`);
if (summary.weights) console.log(`  weights  ${summary.weights.file}  ${summary.weights.bytes} bytes  sha256 ${summary.weights.sha256}`);
if (summary.art) console.log(`  art      ${summary.art.file}  ${summary.art.bytes} bytes  sha256 ${summary.art.sha256}`);
if (summary.weights) console.log("Next, put it on chain: docs/deploying.md");
