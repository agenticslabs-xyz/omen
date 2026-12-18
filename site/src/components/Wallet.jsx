import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { LuX } from 'react-icons/lu';
import { useWallet, usePicker, closePicker, pickWallet, walletApps, isPhone } from '../lib/wallet.js';
import { short } from '../lib/chain.js';

// The wallet picker: the Solana wallets this browser has, or on a phone without one, wallet apps to open the site in.
export function WalletPicker() {
  const open = usePicker();
  const { wallets, connect } = useWallet();
  const [busy, setBusy] = useState(null);
  const [err, setErr] = useState(null);
  const first = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    setErr(null);
    setBusy(null);
    first.current?.focus({ preventScroll: true });
    const k = (e) => e.key === 'Escape' && closePicker(null);
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [open]);
  if (!open) return null;
  const choose = async (name) => {
    setBusy(name);
    setErr(null);
    try {
      closePicker(await connect(name));
    } catch (e) {
      setErr(e?.message?.includes('reject') ? 'The wallet said no. Try again when you are ready.' : 'That wallet did not connect. Try again or pick another.');
      setBusy(null);
    }
  };
  const apps = !wallets.length && isPhone() ? walletApps() : [];
  return createPortal(
    <div className="wallet-pick" role="dialog" aria-modal="true" aria-label="Connect a wallet" onClick={(e) => e.target === e.currentTarget && closePicker(null)}>
      <div className="wallet-panel">
        <div className="wallet-head">
          <p className="wallet-title">Connect a wallet</p>
          <button type="button" className="wallet-x" onClick={() => closePicker(null)} aria-label="Close">
            <LuX aria-hidden="true" />
          </button>
        </div>
        <p className="wallet-note">Omen mints to the address you connect. On devnet the relayer pays the fees, so your wallet never signs anything.</p>
        {wallets.length > 0 && (
          <ul className="wallet-list">
            {wallets.map((w, i) => (
              <li key={w.name}>
                <button type="button" ref={i === 0 ? first : undefined} className="wallet-row" disabled={!!busy} onClick={() => choose(w.name)}>
                  {w.icon ? <img src={w.icon} alt="" /> : <span className="wallet-blank" />}
                  <span>{w.name}</span>
                  <span className="wallet-state">{busy === w.name ? 'Waiting for the wallet' : ''}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
        {apps.length > 0 && (
          <>
            <p className="wallet-note">No wallet in this browser. Open this page in a wallet app instead.</p>
            <ul className="wallet-list">
              {apps.map((a, i) => (
                <li key={a.name}>
                  <a className="wallet-row" ref={i === 0 ? first : undefined} href={a.href}>
                    <span className="wallet-blank" />
                    <span>Open in {a.name}</span>
                  </a>
                </li>
              ))}
            </ul>
          </>
        )}
        {!wallets.length && !apps.length && <p className="wallet-note">No Solana wallet found in this browser. Install one, then reload this page.</p>}
        {err && <p className="wallet-err">{err}</p>}
      </div>
    </div>,
    document.body,
  );
}

// The top bar's wallet button: connect, or the connected address with a way to disconnect.
export function WalletChip() {
  const { account, disconnect } = useWallet();
  const [menu, setMenu] = useState(false);
  if (!account)
    return (
      <button type="button" className="wallet-chip" onClick={() => pickWallet()}>
        Connect wallet
      </button>
    );
  return (
    <div className="wallet-chip-wrap">
      <button type="button" className="wallet-chip is-on" onClick={() => setMenu((m) => !m)} aria-expanded={menu}>
        {account.icon && <img src={account.icon} alt="" />}
        {short(account.address)}
      </button>
      {menu && (
        <button
          type="button"
          className="wallet-chip wallet-off"
          onClick={() => {
            setMenu(false);
            disconnect();
          }}
        >
          Disconnect
        </button>
      )}
    </div>
  );
}
