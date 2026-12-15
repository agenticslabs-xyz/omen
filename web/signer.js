// Ed25519 signing with WebCrypto, so the same code runs in Node, Cloudflare Workers and browsers.
import { b58encode, compileMessage, serializeTx, b64encode } from "./sol.js";

const b64url = (u8) => b64encode(u8).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

// keypair: the 64 numbers of a Solana CLI keypair file (32 byte seed, then the 32 byte public key).
export async function signerFromKeypair(keypair) {
  const raw = Uint8Array.from(keypair);
  const seed = raw.subarray(0, 32), pub = raw.subarray(32, 64);
  const key = await crypto.subtle.importKey(
    "jwk",
    { kty: "OKP", crv: "Ed25519", d: b64url(seed), x: b64url(pub) },
    { name: "Ed25519" },
    false,
    ["sign"],
  );
  return {
    pubkey: pub,
    address: b58encode(pub),
    sign: async (msg) => new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, key, msg)),
  };
}

// Builds and signs a transaction. Returns base64, ready for sendTransaction.
export async function signTx(payer, instructions, blockhash, extra = []) {
  const signers = new Map([[payer.address, payer], ...extra.map((k) => [k.address, k])]);
  const { message, signers: need } = compileMessage(payer.pubkey, instructions, blockhash);
  const sigs = await Promise.all(need.map((k) => signers.get(k).sign(message)));
  return { tx: b64encode(serializeTx(message, sigs)), signature: b58encode(sigs[0]) };
}
