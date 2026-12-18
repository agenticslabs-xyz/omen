// Wallets the browser has, found through the Wallet Standard: each wallet extension registers itself on the window,
// and the page only asks for an address. Omen's relayer pays for a mint on devnet, so the wallet never signs.
import { useEffect, useState } from 'react';

const wallets = new Map(); // name -> wallet
let account = null; // { address, wallet }
const subs = new Set();
const emit = () => subs.forEach((f) => f());
const KEY = 'omen.wallet';

const solana = (w) => w.chains?.some((c) => c.startsWith('solana:')) && w.features?.['standard:connect'];
const api = Object.freeze({
  register(...ws) {
    for (const w of ws) if (solana(w) && !wallets.has(w.name)) wallets.set(w.name, w);
    emit();
    reconnect();
    return () => {
      for (const w of ws) if (wallets.get(w.name) === w) wallets.delete(w.name);
      emit();
    };
  },
});

if (typeof window !== 'undefined') {
  // Wallets that load after the page call back through this event, wallets already there answer the next one.
  window.addEventListener('wallet-standard:register-wallet', (e) => e.detail?.(api));
  try {
    window.dispatchEvent(new CustomEvent('wallet-standard:app-ready', { detail: api }));
  } catch {
    // An old browser without CustomEvent finds no wallets.
  }
}

// Reconnects the wallet used last time without asking, if it allows that.
let tried = false;
async function reconnect() {
  const name = localStorage.getItem(KEY);
  if (tried || account || !name || !wallets.has(name)) return;
  tried = true;
  try {
    await connect(name, true);
  } catch {
    localStorage.removeItem(KEY);
  }
}

export async function connect(name, silent = false) {
  const w = wallets.get(name);
  if (!w) throw new Error('That wallet is not available here.');
  const { accounts } = await w.features['standard:connect'].connect(silent ? { silent: true } : undefined);
  const a = accounts?.find((x) => x.chains?.some((c) => c.startsWith('solana:'))) || accounts?.[0];
  if (!a) throw new Error('The wallet did not share an address.');
  account = { address: a.address, wallet: w.name, icon: w.icon };
  localStorage.setItem(KEY, w.name);
  w.features['standard:events']?.on?.('change', ({ accounts: next }) => {
    if (!next) return;
    account = next.length ? { ...account, address: next[0].address } : null;
    emit();
  });
  emit();
  return account;
}

export async function disconnect() {
  const w = account && wallets.get(account.wallet);
  account = null;
  localStorage.removeItem(KEY);
  emit();
  await w?.features['standard:disconnect']?.disconnect?.().catch?.(() => {});
}

// On a phone without a wallet in the browser, the site can open inside a wallet app's own browser instead.
export function walletApps(url = window.location.href) {
  const u = encodeURIComponent(url), ref = encodeURIComponent(window.location.origin);
  return [
    { name: 'Phantom', href: `https://phantom.app/ul/browse/${u}?ref=${ref}` },
    { name: 'Solflare', href: `https://solflare.com/ul/v1/browse/${u}?ref=${ref}` },
  ];
}

export const isPhone = () => typeof navigator !== 'undefined' && /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);

export function useWallet() {
  const [, tick] = useState(0);
  useEffect(() => {
    const f = () => tick((n) => n + 1);
    subs.add(f);
    return () => subs.delete(f);
  }, []);
  return { account, wallets: [...wallets.values()], connect, disconnect };
}

// The wallet picker is one modal for the whole page. Whoever opens it gets the connected account, or null.
let picker = null;
const pickSubs = new Set();
export function pickWallet() {
  if (account) return Promise.resolve(account);
  return new Promise((resolve) => {
    picker = resolve;
    pickSubs.forEach((f) => f(true));
  });
}
export function closePicker(result = null) {
  picker?.(result);
  picker = null;
  pickSubs.forEach((f) => f(false));
}
export function usePicker() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    pickSubs.add(setOpen);
    return () => pickSubs.delete(setOpen);
  }, []);
  return open;
}
