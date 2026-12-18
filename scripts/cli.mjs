#!/usr/bin/env node
// solana-model command line.
//
//   node scripts/cli.mjs keygen <file>
//   node scripts/cli.mjs upload  --rpc URL --program ID --payer KEYPAIR --blob build/<name>/weights.bin [--model KEYPAIR]
//   node scripts/cli.mjs info    --rpc URL --model ID
//   node scripts/cli.mjs run     --rpc URL --program ID --model ID --payer PUBKEY_OR_KEYPAIR [--prompt TEXT] [--n 100] [--seed 1] [--tau 205] [--per 2]
//   node scripts/cli.mjs verify  --rpc URL --program ID --model ID --payer ... --vectors build/<name>/weights.vectors.json
//   node scripts/cli.mjs boot    --rpc URL --program ID --model ID --payer KEYPAIR
//   node scripts/cli.mjs ask     --rpc URL --program ID --model ID --payer KEYPAIR [--art ID] [--parallel 6] [--claim KEYPAIR] [--keep registry] QUESTION...
//   node scripts/cli.mjs gallery-init --rpc URL --program ID --payer UPGRADE_AUTHORITY_KEYPAIR --uri https://host/nft
//   node scripts/cli.mjs mint    --rpc URL --program ID --model ID --payer KEYPAIR --index N --owner PUBKEY --claim KEYPAIR
//   node scripts/cli.mjs registry-init --rpc URL --program ID --model ID --payer UPGRADE_AUTHORITY_KEYPAIR [--keep 256]
//   node scripts/cli.mjs registry --rpc URL --program ID --model ID
//   node scripts/cli.mjs claim   --rpc URL --program ID --model ID --payer KEYPAIR --index N --claim KEYPAIR [--claimer KEYPAIR]
//   node scripts/cli.mjs sweep   --rpc URL --program ID --payer KEYPAIR [--after 4500]
//   node scripts/cli.mjs journal-init --rpc URL --program ID --model ID --payer KEYPAIR
//   node scripts/cli.mjs journal --rpc URL --program ID --model ID --payer KEYPAIR --art ID [--parallel 6]
import crypto from "node:crypto";
import fs from "node:fs";
import {
  Rpc, b58decode, b58encode, b64decode, compileMessage, concat, createAccountIx, serializeTx, setComputeLimit, u16le, u32le,
} from "../web/sol.js";
import * as gru from "../web/gru.js";
import * as omen from "../web/omen.js";

const HDR = 80;
const SESS_HDR = 88;
const CHUNK = 900;

function args() {
  const [cmd, ...rest] = process.argv.slice(2);
  const o = { _: [] };
  for (let i = 0; i < rest.length; i++) {
    if (rest[i].startsWith("--")) o[rest[i].slice(2)] = rest[++i];
    else o._.push(rest[i]);
  }
  return [cmd, o];
}

function loadKeypair(file) {
  const raw = Uint8Array.from(JSON.parse(fs.readFileSync(file, "utf8")));
  const seed = raw.subarray(0, 32);
  const key = crypto.createPrivateKey({
    key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), seed]), format: "der", type: "pkcs8",
  });
  return { pubkey: raw.subarray(32, 64), address: b58encode(raw.subarray(32, 64)), sign: (m) => new Uint8Array(crypto.sign(null, m, key)) };
}

function keygen(file) {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ed25519");
  const d = Buffer.from(privateKey.export({ format: "jwk" }).d, "base64url");
  const x = Buffer.from(publicKey.export({ format: "jwk" }).x, "base64url");
  fs.writeFileSync(file, JSON.stringify([...d, ...x]));
  return b58encode(x);
}

const pubkeyOf = (s) => (fs.existsSync(s) ? loadKeypair(s).pubkey : b58decode(s));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function send(rpc, payer, instructions, extraSigners = []) {
  const signers = new Map([[payer.address, payer], ...extraSigners.map((k) => [k.address, k])]);
  for (let attempt = 0; attempt < 5; attempt++) {
    const bh = await rpc.blockhash();
    const { message, signers: need } = compileMessage(payer.pubkey, instructions, bh);
    const tx = serializeTx(message, need.map((k) => signers.get(k).sign(message)));
    let sig;
    try {
      sig = await rpc.call("sendTransaction", [Buffer.from(tx).toString("base64"), { encoding: "base64", preflightCommitment: "confirmed" }]);
    } catch (e) {
      if (/Blockhash not found/.test(e.message)) continue;
      throw e;
    }
    for (let i = 0; i < 60; i++) {
      await sleep(500);
      const st = (await rpc.call("getSignatureStatuses", [[sig]])).value[0];
      if (st?.err) throw new Error(`tx ${sig} failed: ${JSON.stringify(st.err)}`);
      if (st && (st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized")) return sig;
    }
  }
  throw new Error("transaction not confirmed after retries");
}

async function upload(o) {
  const rpc = new Rpc(o.rpc);
  const program = b58decode(o.program);
  const payer = loadKeypair(o.payer);
  const blob = new Uint8Array(fs.readFileSync(o.blob));
  const modelFile = o.model || "keys/model.json";
  if (!fs.existsSync(modelFile)) keygen(modelFile);
  const model = loadKeypair(modelFile);
  const space = HDR + blob.length;
  let acc = await rpc.getAccount(model.address);
  let fees = 0;
  if (!acc) {
    const lamports = await rpc.call("getMinimumBalanceForRentExemption", [space]);
    console.log(`creating model account ${model.address}: ${space} bytes, rent ${lamports / 1e9} SOL`);
    await send(rpc, payer, [
      createAccountIx(payer.pubkey, model.pubkey, lamports, space, program),
      { programId: program, keys: [{ pubkey: model.pubkey, isSigner: false, isWritable: true }, { pubkey: payer.pubkey, isSigner: true, isWritable: false }], data: concat([0], u32le(blob.length)) },
    ], [model]);
    fees++;
    acc = await rpc.getAccount(model.address);
  }
  // An account that already exists must be this blob's, so a new build never quietly keeps the old weights.
  const want0 = crypto.createHash("sha256").update(blob).digest("hex");
  if (acc.data.length !== space) throw new Error(`${model.address} already holds a different model (${acc.data.length - HDR} bytes). Use a new keypair for this one.`);
  if (acc.data[4] === 1) {
    const stored = Buffer.from(acc.data.subarray(48, 80)).toString("hex");
    if (stored !== want0) throw new Error(`${model.address} is frozen with a different model (sha256 ${stored}). Use a new keypair for this one.`);
    console.log(`model already frozen with this blob: ${model.address}`);
    return;
  }
  const onchain = acc.data.subarray(HDR);
  const todo = [];
  for (let off = 0; off < blob.length; off += CHUNK) {
    const part = blob.subarray(off, Math.min(off + CHUNK, blob.length));
    if (!part.every((b, i) => onchain[off + i] === b)) todo.push([off, part]);
  }
  console.log(`${todo.length} of ${Math.ceil(blob.length / CHUNK)} chunks to write`);
  const keys = [{ pubkey: model.pubkey, isSigner: false, isWritable: true }, { pubkey: payer.pubkey, isSigner: true, isWritable: false }];
  let done = 0;
  const workers = Array.from({ length: Number(o.parallel || 8) }, async () => {
    while (todo.length) {
      const [off, part] = todo.shift();
      await send(rpc, payer, [{ programId: program, keys, data: concat([1], u32le(off), part) }]);
      fees++;
      if (++done % 25 === 0) console.log(`  ${done} written`);
    }
  });
  await Promise.all(workers);
  const check = (await rpc.getAccount(model.address)).data.subarray(HDR);
  if (!check.every((b, i) => b === blob[i])) throw new Error("on-chain bytes differ after upload; run upload again");
  const sig = await send(rpc, payer, [setComputeLimit(1_400_000), { programId: program, keys, data: Uint8Array.of(2) }]);
  fees++;
  const final = await rpc.getAccount(model.address);
  const want = crypto.createHash("sha256").update(blob).digest("hex");
  const got = Buffer.from(final.data.subarray(48, 80)).toString("hex");
  console.log(`frozen in ${sig}\nsha256 on chain ${got}\nsha256 local    ${want}\n${got === want ? "MATCH" : "MISMATCH"}`);
  console.log(`model ${model.address}  transactions ${fees}`);
}

async function fetchModel(rpc, address) {
  const acc = await rpc.getAccount(address);
  if (!acc) throw new Error("model account not found");
  if (Buffer.from(acc.data.subarray(0, 4)).toString() !== "SOLM") throw new Error("not a model account");
  const blob = acc.data.subarray(HDR);
  const sha = crypto.createHash("sha256").update(blob).digest("hex");
  return { acc, blob, sha, frozen: acc.data[4] === 1, stored: Buffer.from(acc.data.subarray(48, 80)).toString("hex"), m: gru.parseModel(blob) };
}

async function info(o) {
  const rpc = new Rpc(o.rpc);
  const { acc, blob, sha, frozen, stored, m } = await fetchModel(rpc, o.model);
  console.log({ owner: acc.owner, lamports: acc.lamports, bytes: acc.data.length, frozen, H: m.H, V: m.V, sha256: sha, storedHashMatches: sha === stored, authority: b58encode(acc.data.subarray(16, 48)), blob: blob.length });
}

// Run on chain (simulated), `per` characters per call. Returns text and compute units per call.
async function chainRun(rpc, program, model, payer, m, { prompt, n, seed, tau, per, h0 }) {
  const stoi = new Map(m.vocab.map((c, i) => [c, i]));
  const ids = [...prompt].map((c) => { if (!stoi.has(c)) throw new Error(`character ${JSON.stringify(c)} not in vocab`); return stoi.get(c); });
  let h = h0 ? Int8Array.from(h0) : new Int8Array(m.H), rng = seed;
  const units = [];
  const call = async (feed, nGen) => {
    const ix = {
      programId: program,
      keys: [{ pubkey: model, isSigner: false, isWritable: false }],
      data: concat([3], u16le(tau), u32le(rng), [nGen], Uint8Array.from(h, (v) => v & 255), Uint8Array.from(feed)),
    };
    const r = await rpc.simulate(payer, [setComputeLimit(1_400_000), ix]);
    if (r.err) throw new Error(`simulate failed: ${JSON.stringify(r.err)}\n${(r.logs || []).join("\n")}`);
    units.push(r.unitsConsumed);
    const rd = b64decode(r.returnData.data[0]);
    rng = new DataView(rd.buffer).getUint32(0, true);
    h = Int8Array.from(rd.subarray(4, 4 + m.H));
    return [...rd.subarray(4 + m.H)];
  };
  for (let i = 0; i < ids.length; i += per) await call(ids.slice(i, i + per), 0);
  const out = [];
  while (out.length < n) {
    const k = Math.min(per, n - out.length);
    out.push(...(await call([], k)));
    process.stdout.write(out.slice(-k).map((c) => m.vocab[c]).join(""));
  }
  process.stdout.write("\n");
  return { text: out.map((c) => m.vocab[c]).join(""), rng, h, units };
}

async function run(o) {
  const rpc = new Rpc(o.rpc);
  const { m } = await fetchModel(rpc, o.model);
  const prompt = (o.prompt ?? "\n").replace(/\\n/g, "\n");
  process.stdout.write(prompt);
  const r = await chainRun(rpc, b58decode(o.program), b58decode(o.model), pubkeyOf(o.payer), m, {
    prompt, n: Number(o.n || 100), seed: Number(o.seed || 1), tau: Number(o.tau ?? m.tauDefault), per: Number(o.per || 1),
  });
  console.log(`compute units per call: min ${Math.min(...r.units)} max ${Math.max(...r.units)}`);
}

async function verify(o) {
  const rpc = new Rpc(o.rpc);
  const { m, sha } = await fetchModel(rpc, o.model);
  const v = JSON.parse(fs.readFileSync(o.vectors, "utf8"));
  console.log(`on-chain sha256 ${sha}\nvectors  sha256 ${v.sha256}\n${sha === v.sha256 ? "same model" : "DIFFERENT MODEL"}`);
  let ok = true;
  for (const t of v.vectors.slice(0, Number(o.count || v.vectors.length))) {
    if (t.topic !== undefined) {
      // v3: the writer from a topic's start state with an empty mind.
      const h0 = omen.startState(m, t.topic, new Int8Array(m.H));
      const js = omen.writeReply({ ...m, tauDefault: t.tau }, { index: 0, slot: 0 }, new Int8Array(m.H), t.topic, t.seed);
      process.stdout.write(`--- topic ${m.router.labels[t.topic]} seed ${t.seed} tau ${t.tau}\n`);
      const chain = await chainRun(rpc, b58decode(o.program), b58decode(o.model), pubkeyOf(o.payer), m, {
        prompt: "", n: t.out.length, seed: t.seed, tau: t.tau, per: Number(o.per || 1), h0,
      });
      const same = chain.text === t.out && js.raw === t.out;
      ok &&= same;
      console.log(`python==chain ${chain.text === t.out}  js==chain ${js.raw === chain.text}  units max ${Math.max(...chain.units)}`);
      continue;
    }
    const n = Math.min(t.n, Number(o.n || t.n));
    const stoi = new Map(m.vocab.map((c, i) => [c, i]));
    const js = gru.run(m, { tau: t.tau, rng: t.seed, nGen: n, h: new Int8Array(m.H), feed: [...t.prompt].map((c) => stoi.get(c)) });
    const jsText = js.out.map((c) => m.vocab[c]).join("");
    process.stdout.write(`--- ${JSON.stringify(t.prompt)} seed ${t.seed} tau ${t.tau}\n${t.prompt}`);
    const chain = await chainRun(rpc, b58decode(o.program), b58decode(o.model), pubkeyOf(o.payer), m, {
      prompt: t.prompt, n, seed: t.seed, tau: t.tau, per: Number(o.per || 1),
    });
    const py = t.out.slice(0, n);
    const same = chain.text === py && jsText === py;
    ok &&= same;
    console.log(`python==chain ${chain.text === py}  js==chain ${jsText === chain.text}  units max ${Math.max(...chain.units)}`);
  }
  console.log(ok ? "ALL MATCH" : "MISMATCH");
  if (!ok) process.exitCode = 1;
}

async function boot(o) {
  const rpc = new Rpc(o.rpc);
  const program = b58decode(o.program);
  const model = b58decode(o.model);
  const payer = loadKeypair(o.payer);
  const [mind, bump] = await omen.mindAddress(program, model);
  if (await rpc.getAccount(b58encode(mind))) { console.log(`mind already exists: ${b58encode(mind)}`); return; }
  const sig = await send(rpc, payer, [omen.bootIx(program, mind, bump, model, payer.pubkey)]);
  console.log(`OMEN-1 ONLINE. mind ${b58encode(mind)}\nboot transaction ${sig}`);
}

// Asks Omen a question the way the relayer will: one ask transaction, then step transactions several at a time,
// then absorb. Checks the stored reply against the local reference.
async function ask(o) {
  const rpc = new Rpc(o.rpc);
  const program = b58decode(o.program);
  const modelPk = b58decode(o.model);
  const payer = loadKeypair(o.payer);
  const { m } = await fetchModel(rpc, o.model);
  const artPk = o.art ? b58decode(o.art) : null;
  const artModel = o.art ? omen.parseModelAccount((await rpc.getAccount(o.art)).data).art : null;
  const query = o._.join(" ") || o.q || "WHO ARE YOU";
  const parallel = Number(o.parallel || 6);
  const [mind] = await omen.mindAddress(program, modelPk);
  const before = omen.parseMind((await rpc.getAccount(b58encode(mind))).data, m.H);
  const [reply, rbump] = await omen.replyAddress(program, mind, before.asks);
  const replyAddr = b58encode(reply);
  const t0 = Date.now();
  // The journal, so Omen can say how it last felt, and the address the question names, so Omen can read it.
  const [journalPk] = await omen.journalAddress(program, mind);
  const [galleryPk] = await omen.galleryAddress(program);
  const named = omen.findAddress(query);
  const [registryPk] = await omen.registryAddress(program, modelPk);
  // A question for the registry brings it along, and the program refuses one without it.
  const extra = [journalPk, galleryPk, ...(o.keep === "registry" ? [registryPk] : []), ...(named ? [b58decode(named)] : [])];
  // The key that may mint this reply's art. Written to --claim, or made up and thrown away.
  const claimFile = o.claim || null;
  if (claimFile && !fs.existsSync(claimFile)) keygen(claimFile);
  const claim = claimFile ? loadKeypair(claimFile).pubkey : null;
  const askSig = await send(rpc, payer, omen.withBudget(omen.askIx(program, mind, reply, rbump, modelPk, payer.pubkey, query, extra, claim, o.keep === "registry"), omen.ASK_UNITS));
  const per = Number(o.per || 1);
  console.log(`> ${query}\nreply #${before.asks} ${replyAddr}\nask ${askSig}`);
  let seq = 0, txs = 1, failed = 0, units = [], stuck = 0, lastLeft = Infinity;
  for (;;) {
    const r = omen.parseReply((await rpc.getAccount(replyAddr)).data, m.H);
    if (r.phase === omen.DONE) break;
    const leftNow = omen.stepsLeft(r, per, artModel?.pic, artModel?.sng.steps);
    stuck = leftNow < lastLeft ? 0 : stuck + 1;
    lastLeft = leftNow;
    if (stuck > 6) {
      const sim = await rpc.simulate(payer.pubkey, omen.withBudget(omen.stepIx(program, reply, modelPk, per, 65534, artPk)));
      throw new Error(`no progress in phase ${r.phase}: ${JSON.stringify(sim.err)} ${(sim.logs || []).slice(-3).join(" | ")}`);
    }
    if (r.phase !== omen.WRITING && !artPk) throw new Error("this reply draws and sings: pass --art");
    const left = omen.stepsLeft(r, per, artModel?.pic, artModel?.sng.steps);
    // Drawing and singing go one transaction at a time here, so each one can be measured.
    const k = r.phase === omen.WRITING ? Math.min(parallel, Math.ceil((omen.MAX_RAW - r.raw) / per)) : 1;
    if (o.measure) {
      const sim = await rpc.simulate(payer.pubkey, omen.withBudget(omen.stepIx(program, reply, modelPk, per, 65535, artPk)));
      if (!sim.err) units.push([{ 1: "write", 3: "draw", 4: "sing" }[r.phase], sim.unitsConsumed]);
      else console.log("\nsimulation failed", JSON.stringify(sim.err), (sim.logs || []).slice(-4).join(" | "));
    }
    void left;
    const res = await Promise.allSettled(Array.from({ length: k }, () =>
      send(rpc, payer, omen.withBudget(omen.stepIx(program, reply, modelPk, per, seq++, artPk)))));
    txs += k;
    failed += res.filter((x) => x.status === "rejected").length;
    const now = omen.parseReply((await rpc.getAccount(replyAddr)).data, m.H);
    process.stdout.write(`\r${now.text}`);
  }
  const last = omen.parseReply((await rpc.getAccount(replyAddr)).data, m.H);
  const balBefore = (await rpc.call("getBalance", [payer.address, { commitment: "confirmed" }])).value;
  // Art with a claim key is kept in the gallery for the built-in mint, or with --keep registry in the model's registry.
  const keepIn = last.art && last.claim ? (o.keep === "registry" ? registryPk : galleryPk) : null;
  const absorbSig = await send(rpc, payer, [omen.absorbIx(program, mind, reply, modelPk, payer.pubkey, keepIn)]);
  txs++;
  const balAfter = (await rpc.call("getBalance", [payer.address, { commitment: "confirmed" }])).value;
  // The reply account is gone now. Everything is checked from the absorb transaction's logs.
  const tx = await rpc.call("getTransaction", [absorbSig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }]);
  const ev = omen.parseEvidence(tx.meta.logMessages);
  const ref = omen.referenceReply(m, ev, artModel, o.program);
  const askTx = await rpc.call("getTransaction", [askSig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }]);
  const askLogs = askTx.meta.logMessages;
  console.log(`\nask used ${askTx.meta.computeUnitsConsumed} units`);
  for (const l of askLogs.filter((x) => x.includes("OMEN-1"))) console.log(l.replace("Program log: ", ""));
  console.log(`router here: ${m.router.labels[ref.route.topic]} (lead ${ref.route.margin}), program: ${m.router.labels[ev.topic]} (lead ${ev.lead})`);
  console.log(`raw: ${JSON.stringify(ref.raw)}`);
  const after = omen.parseMind((await rpc.getAccount(b58encode(mind))).data, m.H);
  const gone = !(await rpc.getAccount(replyAddr));
  console.log(`\n--- ${ev.text.length} letters, ${txs} transactions (${failed} steps arrived after the end), ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  console.log(`slot ${ev.slot}, age ${last.age} slots, letters before ${last.lettersBefore}, mind letters now ${after.letters}`);
  console.log(`absorb ${absorbSig}\nreply account closed: ${gone}, payer balance change ${balAfter - balBefore} lamports`);
  console.log(`evidence text equals account text: ${ev.text === last.text}`);
  console.log(`matches local reference from logs alone: ${ref.text === ev.text}${ref.text === ev.text ? "" : "\nreference: " + ref.text}`);
  console.log(`mind took reply state: ${after.h.every((v, i) => v === last.h[i])}`);
  if (ev.subject) console.log(`read ${ev.address}: ${ev.lamports} lamports, ${ev.dataLen} bytes, owner ${ev.owner}`);
  if (ev.art) {
    const chk = omen.checkArt(artModel, ev);
    console.log(`names: picture ${JSON.stringify(ev.art.picName)} song ${JSON.stringify(ev.art.songName)}`);
    console.log(`art account ${ev.art.account}, asked for ${[ev.art.draws && "picture", ev.art.sings && "song"].filter(Boolean).join(" and ")}`);
    if (ev.art.sings) console.log(`song in ${artModel.sng.labels[ev.art.mode]} on ${ev.art.tonic}: ${ev.art.notes.map((c) => artModel.song.vocab[c]).join("")}`);
    console.log(`picture matches reference: ${chk.picture}, song matches reference: ${chk.song}, art evidence checks out: ${chk.ok}`);
    if (keepIn === registryPk) {
      const rec = omen.parseRegistry((await rpc.getAccount(b58encode(registryPk))).data).records.find((x) => x.mind === b58encode(mind) && x.index === before.asks);
      const size = artModel.pic.size;
      const sha = (b) => crypto.createHash("sha256").update(Buffer.from(b)).digest("hex");
      const pic = ev.art.draws ? sha(ev.art.px.subarray(0, size * size)) : null;
      const song = ev.art.sings ? sha(Uint8Array.from(ev.art.notes)) : null;
      console.log(`registry record: picture ${JSON.stringify(rec?.picture)} song ${JSON.stringify(rec?.song)}`);
      console.log(`registry fingerprints match the evidence: picture ${rec?.pictureHash === pic}, song ${rec?.songHash === song}`);
    }
  }
  if (o.logs) console.log(tx.meta.logMessages.join("\n"));
  for (const kind of ["write", "draw", "sing"]) {
    const u = units.filter((x) => x[0] === kind).map((x) => x[1]);
    if (u.length) console.log(`step compute (${kind}): min ${Math.min(...u)} max ${Math.max(...u)} over ${u.length} samples`);
  }
}

// Closes replies the payer opened that nobody finished, once the program allows it.
async function sweep(o) {
  const rpc = new Rpc(o.rpc);
  const program = b58decode(o.program);
  const payer = loadKeypair(o.payer);
  const accs = await rpc.call("getProgramAccounts", [o.program, { encoding: "base64", commitment: "confirmed", dataSlice: { offset: 0, length: 120 },
    filters: [{ memcmp: { offset: 0, bytes: b58encode(new TextEncoder().encode("RPLY")) } }, { memcmp: { offset: 88, bytes: payer.address } }] }]);
  const slot = await rpc.call("getSlot", [{ commitment: "confirmed" }]);
  console.log(`${accs.length} open replies paid by ${payer.address}`);
  let closed = 0;
  for (const a of accs) {
    const d = b64decode(a.account.data[0]);
    const asked = Number(new DataView(d.buffer).getBigUint64(48, true));
    if (slot < asked + Number(o.after || 4500)) continue;
    try { await send(rpc, payer, [omen.expireIx(program, b58decode(a.pubkey), payer.pubkey)]); closed++; }
    catch (e) { console.log(`${a.pubkey}: ${e.message.slice(0, 200)}`); }
  }
  console.log(`closed ${closed}`);
}

async function journalInit(o) {
  const rpc = new Rpc(o.rpc);
  const program = b58decode(o.program);
  const model = b58decode(o.model);
  const payer = loadKeypair(o.payer);
  const [mind] = await omen.mindAddress(program, model);
  const [journal, bump] = await omen.journalAddress(program, mind);
  if (await rpc.getAccount(b58encode(journal))) { console.log(`journal already exists: ${b58encode(journal)}`); return; }
  const [gallery] = await omen.galleryAddress(program);
  const sig = await send(rpc, payer, [omen.journalInitIx(program, journal, bump, mind, model, payer.pubkey, (await rpc.getAccount(b58encode(gallery))) ? gallery : null)]);
  console.log(`journal ${b58encode(journal)}\ninit ${sig}`);
}

// Writes one journal entry the way the relayer's cron does: open (the program refuses until the gap has passed),
// draw, write, absorb. Then checks the entry against the local reference from the absorb logs alone.
async function journalEntry(o) {
  const rpc = new Rpc(o.rpc);
  const program = b58decode(o.program);
  const modelPk = b58decode(o.model);
  const payer = loadKeypair(o.payer);
  const { m } = await fetchModel(rpc, o.model);
  const artPk = b58decode(o.art);
  const artModel = omen.parseModelAccount((await rpc.getAccount(o.art)).data).art;
  const per = Number(o.per || 2), parallel = Number(o.parallel || 6);
  const [mind] = await omen.mindAddress(program, modelPk);
  const [journal] = await omen.journalAddress(program, mind);
  const j = omen.parseJournal((await rpc.getAccount(b58encode(journal))).data, m.H);
  const [entry, bump] = await omen.entryAddress(program, mind, j.opened);
  const addr = b58encode(entry);
  const [gallery] = await omen.galleryAddress(program);
  const openSig = await send(rpc, payer, omen.withBudget(omen.journalOpenIx(program, journal, mind, entry, bump, modelPk, payer.pubkey, gallery), omen.ASK_UNITS));
  const openTx = await rpc.call("getTransaction", [openSig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }]);
  console.log(`entry J#${j.opened} ${addr}\nopen used ${openTx.meta.computeUnitsConsumed} units`);
  for (const l of openTx.meta.logMessages.filter((x) => x.includes("OMEN-1"))) console.log(l.replace("Program log: ", ""));
  let seq = 0, txs = 1, units = [];
  for (;;) {
    const r = omen.parseReply((await rpc.getAccount(addr)).data, m.H);
    if (r.phase === omen.DONE) break;
    if (o.measure) {
      const sim = await rpc.simulate(payer.pubkey, omen.withBudget(omen.stepIx(program, entry, modelPk, per, 65535, artPk)));
      if (!sim.err) units.push([{ 1: "write", 3: "draw", 4: "sing" }[r.phase], sim.unitsConsumed]);
    }
    const k = r.phase === omen.WRITING ? Math.min(parallel, Math.ceil((omen.MAX_RAW - r.raw) / per)) : 1;
    await Promise.allSettled(Array.from({ length: k }, () => send(rpc, payer, omen.withBudget(omen.stepIx(program, entry, modelPk, per, seq++, artPk)))));
    txs += k;
    const now = omen.parseReply((await rpc.getAccount(addr)).data, m.H);
    process.stdout.write(`\r${now.text}`);
  }
  const absorbSig = await send(rpc, payer, [omen.absorbIx(program, mind, entry, modelPk, payer.pubkey, journal)]);
  txs++;
  const tx = await rpc.call("getTransaction", [absorbSig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }]);
  const ev = omen.parseEvidence(tx.meta.logMessages);
  const ref = omen.referenceReply(m, ev, artModel, o.program);
  const chk = omen.checkArt(artModel, ev);
  const after = omen.parseJournal((await rpc.getAccount(b58encode(journal))).data, m.H);
  const e = after.entries[0];
  console.log(`\n--- ${txs} transactions, mood ${omen.journal.MOODS[ev.mood]} (reference ${omen.journal.MOODS[ref.route.mood]})`);
  console.log(`picture ${JSON.stringify(ev.art.picName)} matches reference: ${chk.picture}`);
  console.log(`text matches local reference from logs alone: ${ref.text === ev.text}${ref.text === ev.text ? "" : "\nreference: " + ref.text}`);
  console.log(`journal now opened ${after.opened} finished ${after.finished}, newest J#${e?.number} ${e?.moodName} ${JSON.stringify(e?.name)}: ${e?.text}`);
  console.log(`journal entry equals evidence: ${e?.text === ev.text && e?.name === ev.art.picName && e?.mood === ev.mood}`);
  console.log(`journal snapshot took the entry's final state: ${after.snapshot.every((v, i) => v === ref.h[i])}`);
  for (const kind of ["write", "draw"]) {
    const u = units.filter((x) => x[0] === kind).map((x) => x[1]);
    if (u.length) console.log(`step compute (${kind}): min ${Math.min(...u)} max ${Math.max(...u)} over ${u.length} samples`);
  }
}

// Creates the gallery and the collection, once. The payer must be the program's upgrade authority.
async function galleryInit(o) {
  const rpc = new Rpc(o.rpc);
  const program = b58decode(o.program);
  const payer = loadKeypair(o.payer);
  const [gallery] = await omen.galleryAddress(program);
  const [collection] = await omen.collectionAddress(program);
  if (await rpc.getAccount(b58encode(gallery))) { console.log(`gallery already exists: ${b58encode(gallery)}`); return; }
  const sig = await send(rpc, payer, [setComputeLimit(400_000), await omen.galleryInitIx(program, payer.pubkey, o.uri.replace(/\/+$/, ""))]);
  const tx = await rpc.call("getTransaction", [sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }]);
  for (const l of tx.meta.logMessages.filter((x) => x.includes("OMEN-1"))) console.log(l.replace("Program log: ", ""));
  console.log(`gallery ${b58encode(gallery)}\ncollection ${b58encode(collection)}\ninit ${sig}`);
  // Grow it to hold --keep records (default 256), 10,240 bytes per transaction.
  const want = 256 + Number(o.keep || 256) * 152;
  for (let len = 10_240; len < want; len += 10_240) {
    const g = await send(rpc, payer, [await omen.galleryGrowIx(program, payer.pubkey, Math.min(10_240, want - len))]);
    const t = await rpc.call("getTransaction", [g, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }]);
    console.log(t.meta.logMessages.find((x) => x.includes("GALLERY HOLDS")).replace("Program log: ", ""));
  }
}

// Mints a reply's art from the gallery to --owner, signed by the claim key the question was asked with.
async function mint(o) {
  const rpc = new Rpc(o.rpc);
  const program = b58decode(o.program);
  const payer = loadKeypair(o.payer);
  const claim = loadKeypair(o.claim);
  const [mind] = await omen.mindAddress(program, b58decode(o.model));
  const ix = await omen.mintIx(program, mind, Number(o.index), b58decode(o.owner), claim.pubkey, payer.pubkey);
  const sig = await send(rpc, payer, [setComputeLimit(400_000), ix], [claim]);
  const tx = await rpc.call("getTransaction", [sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }]);
  console.log(`mint used ${tx.meta.computeUnitsConsumed} units`);
  for (const l of tx.meta.logMessages.filter((x) => x.includes("OMEN-1"))) console.log(l.replace("Program log: ", ""));
  const [piece] = await omen.pieceAddress(program, mind, Number(o.index));
  console.log(`piece ${b58encode(piece)}\nmint ${sig}`);
}

// Creates a model's art registry, once, and grows it to hold --keep records (default 256). The payer must be the
// program's upgrade authority.
async function registryInit(o) {
  const rpc = new Rpc(o.rpc);
  const program = b58decode(o.program);
  const model = b58decode(o.model);
  const payer = loadKeypair(o.payer);
  const [registry] = await omen.registryAddress(program, model);
  if (await rpc.getAccount(b58encode(registry))) { console.log(`registry already exists: ${b58encode(registry)}`); return; }
  const sig = await send(rpc, payer, [await omen.registryInitIx(program, model, payer.pubkey)]);
  const tx = await rpc.call("getTransaction", [sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }]);
  for (const l of tx.meta.logMessages.filter((x) => x.includes("OMEN-1"))) console.log(l.replace("Program log: ", ""));
  console.log(`registry ${b58encode(registry)}\ninit ${sig}`);
  // The gallery's grow instruction grows a registry too.
  const want = 128 + Number(o.keep || 256) * 248;
  for (let len = 10_240; len < want; len += 10_240) {
    const ix = await omen.galleryGrowIx(program, payer.pubkey, Math.min(10_240, want - len));
    ix.keys[0].pubkey = registry;
    const g = await send(rpc, payer, [ix]);
    const t = await rpc.call("getTransaction", [g, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }]);
    console.log(t.meta.logMessages.find((x) => x.includes("HOLDS")).replace("Program log: ", ""));
  }
}

// Prints a model's registry: what it holds and its records, newest first.
async function registryShow(o) {
  const rpc = new Rpc(o.rpc);
  const [registry] = await omen.registryAddress(b58decode(o.program), b58decode(o.model));
  const acc = await rpc.getAccount(b58encode(registry));
  if (!acc) { console.log(`no registry at ${b58encode(registry)}`); return; }
  const g = omen.parseRegistry(acc.data);
  console.log(`registry ${b58encode(registry)}: ${g.kept} kept, ${g.claimed} claimed, holds ${g.holds}`);
  for (const r of g.records.slice(0, Number(o.n || 20))) console.log(JSON.stringify(r));
}

// Claims a piece in the registry, signed by the claim key the question was asked with. --claimer defaults to the payer.
async function claimPiece(o) {
  const rpc = new Rpc(o.rpc);
  const program = b58decode(o.program);
  const model = b58decode(o.model);
  const payer = loadKeypair(o.payer);
  const claim = loadKeypair(o.claim);
  const claimer = o.claimer ? loadKeypair(o.claimer) : payer;
  const [mind] = await omen.mindAddress(program, model);
  const [registry] = await omen.registryAddress(program, model);
  const ix = omen.claimIx(program, registry, mind, Number(o.index), claim.pubkey, claimer.pubkey);
  const sig = await send(rpc, payer, [ix], [claim, ...(claimer === payer ? [] : [claimer])]);
  const tx = await rpc.call("getTransaction", [sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }]);
  for (const l of tx.meta.logMessages.filter((x) => x.includes("OMEN-1"))) console.log(l.replace("Program log: ", ""));
  console.log(`claim ${sig}`);
}

const [cmd, o] = args();
const cmds = { upload, info, run, verify, boot, ask, sweep, "journal-init": journalInit, "gallery-init": galleryInit, mint, "registry-init": registryInit, registry: registryShow, claim: claimPiece, journal: journalEntry, keygen: async () => console.log(keygen(o._[0])) };
if (!cmds[cmd]) { console.error("commands: " + Object.keys(cmds).join(", ")); process.exit(2); }
cmds[cmd](o).catch((e) => { console.error(e.message); process.exit(1); });
