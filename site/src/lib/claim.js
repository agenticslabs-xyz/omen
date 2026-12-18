// Claim keys. Every question gets a fresh key made in this browser. Only its public half goes on chain with the
// question, so only this browser can mint the art Omen makes for it. The private half stays in local storage.
import { b58encode } from '../../../web/omen.js';

const PREFIX = 'omen.claim.';
const supported = () => typeof crypto !== 'undefined' && crypto.subtle;

// A new key pair, or null where the browser cannot make Ed25519 keys.
export async function newClaim() {
  if (!supported()) return null;
  try {
    const kp = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
    const pub = new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey));
    return { kp, address: b58encode(pub) };
  } catch {
    return null;
  }
}

// Keeps the key for a reply once the relayer says which reply the question became.
export async function keepClaim(claim, mind, index) {
  if (!claim) return;
  const jwk = await crypto.subtle.exportKey('jwk', claim.kp.privateKey);
  localStorage.setItem(`${PREFIX}${mind}.${index}`, JSON.stringify({ jwk, address: claim.address, at: Date.now() }));
  // Keys for art nobody minted are of no use after a while. Keep the newest 200.
  const keys = Object.keys(localStorage).filter((k) => k.startsWith(PREFIX));
  if (keys.length > 200) {
    keys
      .map((k) => [k, JSON.parse(localStorage.getItem(k) || '{}').at || 0])
      .sort((a, b) => a[1] - b[1])
      .slice(0, keys.length - 200)
      .forEach(([k]) => localStorage.removeItem(k));
  }
}

export function claimFor(mind, index) {
  try {
    const v = JSON.parse(localStorage.getItem(`${PREFIX}${mind}.${index}`) || 'null');
    return v?.address ? v : null;
  } catch {
    return null;
  }
}

export async function signWithClaim(c, message) {
  const key = await crypto.subtle.importKey('jwk', c.jwk, { name: 'Ed25519' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign({ name: 'Ed25519' }, key, message));
}

// Remembers what was minted from a reply, so the art view shows it after a reload.
export const mintedFor = (mind, index) => JSON.parse(localStorage.getItem(`omen.minted.${mind}.${index}`) || 'null');
export const keepMinted = (mind, index, v) => localStorage.setItem(`omen.minted.${mind}.${index}`, JSON.stringify(v));
