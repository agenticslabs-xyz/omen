// Minimal Solana client: base58, legacy transactions, JSON-RPC. No dependencies, works in Node and browsers.

const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

export function b58encode(bytes) {
  let n = 0n;
  for (const b of bytes) n = (n << 8n) | BigInt(b);
  let s = "";
  while (n > 0n) { s = B58[Number(n % 58n)] + s; n /= 58n; }
  for (const b of bytes) { if (b !== 0) break; s = "1" + s; }
  return s;
}

export function b58decode(str) {
  let n = 0n;
  for (const ch of str) {
    const v = B58.indexOf(ch);
    if (v < 0) throw new Error("bad base58");
    n = n * 58n + BigInt(v);
  }
  const out = [];
  while (n > 0n) { out.unshift(Number(n & 255n)); n >>= 8n; }
  for (const ch of str) { if (ch !== "1") break; out.unshift(0); }
  return Uint8Array.from(out);
}

export const b64encode = (u8) => {
  let s = "";
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000));
  return btoa(s);
};
export const b64decode = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export const SYSTEM_PROGRAM = new Uint8Array(32);
export const COMPUTE_BUDGET = b58decode("ComputeBudget111111111111111111111111111111");

function shortvec(n) {
  const out = [];
  for (;;) {
    let b = n & 0x7f;
    n >>= 7;
    if (n === 0) { out.push(b); return out; }
    out.push(b | 0x80);
  }
}

export function concat(...parts) {
  const len = parts.reduce((a, p) => a + p.length, 0);
  const out = new Uint8Array(len);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

export const u16le = (v) => Uint8Array.of(v & 255, (v >> 8) & 255);
export const u32le = (v) => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, v >>> 0, true); return b; };
export const u64le = (v) => { const b = new Uint8Array(8); new DataView(b.buffer).setBigUint64(0, BigInt(v), true); return b; };

export function setComputeLimit(units) {
  return { programId: COMPUTE_BUDGET, keys: [], data: concat([2], u32le(units)) };
}

export function createAccountIx(from, newAcc, lamports, space, owner) {
  return {
    programId: SYSTEM_PROGRAM,
    keys: [{ pubkey: from, isSigner: true, isWritable: true }, { pubkey: newAcc, isSigner: true, isWritable: true }],
    data: concat(u32le(0), u64le(lamports), u64le(space), owner),
  };
}

// Compile a legacy message. Returns { message, signers } where signers lists the required signer keys in order.
export function compileMessage(feePayer, instructions, recentBlockhash) {
  const metas = new Map();
  const add = (pk, s, w) => {
    const k = b58encode(pk);
    const m = metas.get(k) || { pk, s: false, w: false };
    m.s ||= s; m.w ||= w;
    metas.set(k, m);
  };
  add(feePayer, true, true);
  for (const ix of instructions) {
    for (const k of ix.keys) add(k.pubkey, k.isSigner, k.isWritable);
    add(ix.programId, false, false);
  }
  const payerKey = b58encode(feePayer);
  const all = [...metas.entries()];
  const rank = ([k, m]) => (k === payerKey ? -1 : (m.s ? 0 : 2) + (m.w ? 0 : 1));
  all.sort((a, b) => rank(a) - rank(b));
  const keys = all.map(([k]) => k);
  const index = new Map(keys.map((k, i) => [k, i]));
  const numSigned = all.filter(([, m]) => m.s).length;
  const roSigned = all.filter(([, m]) => m.s && !m.w).length;
  const roUnsigned = all.filter(([, m]) => !m.s && !m.w).length;
  const parts = [Uint8Array.of(numSigned, roSigned, roUnsigned), Uint8Array.from(shortvec(keys.length))];
  for (const [, m] of all) parts.push(m.pk);
  parts.push(typeof recentBlockhash === "string" ? b58decode(recentBlockhash) : recentBlockhash);
  parts.push(Uint8Array.from(shortvec(instructions.length)));
  for (const ix of instructions) {
    parts.push(Uint8Array.of(index.get(b58encode(ix.programId))));
    parts.push(Uint8Array.from(shortvec(ix.keys.length)));
    parts.push(Uint8Array.from(ix.keys.map((k) => index.get(b58encode(k.pubkey)))));
    parts.push(Uint8Array.from(shortvec(ix.data.length)));
    parts.push(ix.data);
  }
  return { message: concat(...parts), signers: all.slice(0, numSigned).map(([k]) => k) };
}

export function serializeTx(message, signatures) {
  return concat(Uint8Array.from(shortvec(signatures.length)), ...signatures, message);
}

export class Rpc {
  constructor(url) { this.url = url; this.id = 0; }
  async call(method, params = []) {
    for (let attempt = 0; ; attempt++) {
      const res = await fetch(this.url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: ++this.id, method, params }),
      });
      if (res.status === 429 && attempt < 6) { await new Promise((r) => setTimeout(r, 500 * 2 ** attempt)); continue; }
      const j = await res.json();
      if (j.error) throw new Error(`${method}: ${j.error.message}${j.error.data ? " " + JSON.stringify(j.error.data).slice(0, 2000) : ""}`);
      return j.result;
    }
  }
  // Several calls in one request, so a Worker uses one subrequest for them. Results come back in order, null for a
  // call that failed. An endpoint that does not take batches gets the calls one by one.
  async batch(calls) {
    if (!calls.length) return [];
    const res = await fetch(this.url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(calls.map(([method, params], i) => ({ jsonrpc: "2.0", id: i, method, params }))),
    });
    const j = await res.json().catch(() => null);
    if (!Array.isArray(j)) return Promise.all(calls.map(([m, p]) => this.call(m, p).catch(() => null)));
    const out = new Array(calls.length).fill(null);
    for (const r of j) if (r && !r.error && r.id >= 0 && r.id < calls.length) out[r.id] = r.result;
    return out;
  }
  async getAccount(pubkey, commitment = "confirmed") {
    const r = await this.call("getAccountInfo", [pubkey, { encoding: "base64", commitment }]);
    if (!r.value) return null;
    return { ...r.value, data: b64decode(r.value.data[0]) };
  }
  async blockhash() {
    return (await this.call("getLatestBlockhash", [{ commitment: "confirmed" }])).value.blockhash;
  }
  // Run instructions in simulation. The fee payer must exist on chain; no signature is needed.
  async simulate(feePayer, instructions) {
    const { message } = compileMessage(feePayer, instructions, new Uint8Array(32));
    const nSig = message[0];
    const tx = serializeTx(message, Array.from({ length: nSig }, () => new Uint8Array(64)));
    const r = await this.call("simulateTransaction", [b64encode(tx), {
      encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed",
    }]);
    return r.value;
  }
}
