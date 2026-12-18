// Reads Omen's accounts and talks to the relayer.
import { useEffect, useRef, useState } from 'react';
import { Rpc } from '../../../web/sol.js';
import * as omen from '../../../web/omen.js';
import { site } from '../site.js';
import { newClaim, keepClaim, claimFor, signWithClaim, keepMinted } from './claim.js';

let configPromise;
export function getConfig() {
  configPromise ||= fetch(`${site.relayer}/config`).then((r) => {
    if (!r.ok) throw new Error('relayer unavailable');
    return r.json();
  });
  return configPromise;
}

export function explorer(cfg, kind, id) {
  const q =
    cfg.cluster === 'localnet'
      ? `?cluster=custom&customUrl=${encodeURIComponent(cfg.rpc)}`
      : cfg.cluster === 'mainnet'
        ? ''
        : `?cluster=${cfg.cluster}`;
  return `https://explorer.solana.com/${kind}/${id}${q}`;
}

export const short = (s, n = 4) => (s ? `${s.slice(0, n)}…${s.slice(-n)}` : '');

export function useConfig() {
  const [state, setState] = useState({ cfg: null, error: null });
  useEffect(() => {
    getConfig().then((cfg) => setState({ cfg, error: null }), (e) => setState({ cfg: null, error: e.message }));
  }, []);
  return state;
}

// Polls the slot and Omen's mind account.
export function useLive(cfg, every = 1500) {
  const [live, setLive] = useState({ slot: null, mind: null });
  useEffect(() => {
    if (!cfg) return;
    const rpc = new Rpc(cfg.rpc);
    let stop = false;
    const tick = async () => {
      try {
        const [slot, acc, model] = await Promise.all([rpc.call('getSlot', [{ commitment: 'confirmed' }]), rpc.getAccount(cfg.mind), loadModel(cfg)]);
        if (!stop) setLive({ slot, mind: acc ? omen.parseMind(acc.data, model.model.H) : null });
      } catch {
        /* keep the last values */
      }
      if (!stop) setTimeout(tick, every);
    };
    tick();
    return () => {
      stop = true;
    };
  }, [cfg, every]);
  return live;
}

// Weights and router, loaded once from the chain.
let modelPromise;
export function loadModel(cfg) {
  modelPromise ||= new Rpc(cfg.rpc).getAccount(cfg.model).then(async (acc) => {
    const parsed = omen.parseModelAccount(acc.data);
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', parsed.blob));
    const hex = [...digest].map((b) => b.toString(16).padStart(2, '0')).join('');
    return { ...parsed, computedSha256: hex, bytes: acc.data.length };
  });
  return modelPromise;
}

// Omen's art account, the picture network and the song head. Null when the relayer names none.
const artPromises = new Map();
export function loadArt(cfg, address = cfg.art) {
  if (!address) return Promise.resolve(null);
  if (!artPromises.has(address)) {
    artPromises.set(address, new Rpc(cfg.rpc).getAccount(address).then(async (acc) => {
      const parsed = omen.parseModelAccount(acc.data);
      const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', parsed.blob));
      const hex = [...digest].map((b) => b.toString(16).padStart(2, '0')).join('');
      return { ...parsed, address, computedSha256: hex, bytes: acc.data.length };
    }));
  }
  return artPromises.get(address);
}

// ---- live program feed ----

// Websocket URL for the RPC the site reads from. The relayer can name one; otherwise it is derived.
export function wsUrl(cfg) {
  if (cfg.ws) return cfg.ws;
  const u = new URL(cfg.rpc);
  u.protocol = u.protocol === 'https:' ? 'wss:' : 'ws:';
  if (u.port === '8899') u.port = '8900';
  return u.toString();
}

// Every transaction that touches Omen's program, as it confirms. Each one is parsed into Omen's events.
export function useProgramFeed(cfg, keep = 400) {
  const [feed, setFeed] = useState({ status: 'connecting', txs: [] });
  useEffect(() => {
    if (!cfg) return;
    let ws;
    let stop = false;
    let retry = 0;
    let txs = [];
    let pending = false;
    const flush = () => {
      pending = false;
      if (!stop) setFeed((f) => ({ ...f, txs }));
    };
    const open = () => {
      ws = new WebSocket(wsUrl(cfg));
      ws.onopen = () => {
        retry = 0;
        ws.send(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'logsSubscribe', params: [{ mentions: [cfg.program] }, { commitment: 'confirmed' }] }));
        setFeed((f) => ({ ...f, status: 'live' }));
      };
      ws.onmessage = (m) => {
        const msg = JSON.parse(m.data);
        const v = msg.params?.result?.value;
        if (!v) return;
        const { events, cu } = omen.parseLogs(v.logs);
        const tx = { signature: v.signature, slot: msg.params.result.context.slot, err: v.err, events, cu, at: Date.now() };
        tx.index = events.find((e) => e.index != null)?.index ?? null;
        txs = [tx, ...txs.filter((t) => t.signature !== tx.signature)].slice(0, keep);
        if (!pending) {
          pending = true;
          requestAnimationFrame(flush);
        }
      };
      ws.onclose = () => {
        if (stop) return;
        setFeed((f) => ({ ...f, status: 'reconnecting' }));
        setTimeout(open, Math.min(10_000, 500 * 2 ** retry++));
      };
      ws.onerror = () => ws.close();
    };
    open();
    return () => {
      stop = true;
      ws?.close();
    };
  }, [cfg, keep]);
  return feed;
}

// ---- asking ----

// Runs one question through the relayer and reports progress. The reply account is polled for Omen's live
// hidden state. Absorb closes the account, so a reply that was seen finished and is now gone is complete.
// Each question carries a fresh claim key, so whatever Omen makes for it can be minted from this browser later.
export async function ask(cfg, q, onUpdate) {
  const claim = await newClaim();
  const res = await fetch(`${site.relayer}/ask`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ q, claim: claim?.address }),
  });
  const body = await res.json();
  if (!res.ok) throw new Error(body.error || 'Omen could not take the question.');
  await keepClaim(claim, cfg.mind, body.index).catch(() => {});
  const rpc = new Rpc(cfg.rpc);
  const H = (await loadModel(cfg)).model.H;
  const sigs = [{ kind: 'ask', sig: body.signature }];
  let reply = null;
  let finished = false;
  let gone = false;
  const base = { address: body.reply, index: body.index, askSig: body.signature };
  const update = () => onUpdate({ ...base, sigs: [...sigs], reply, finished, gone });
  update();

  const stepper = (async () => {
    while (!gone) {
      const r = await fetch(`${site.relayer}/step`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ reply: body.reply }),
      })
        .then((x) => x.json())
        .catch(() => ({}));
      for (const sig of r.signatures || []) sigs.push({ kind: r.absorbing ? 'absorb' : 'step', sig });
      await new Promise((ok) => setTimeout(ok, r.wait ? 400 : r.absorbing ? 1500 : 900));
    }
  })();

  let last = '';
  for (let i = 0; i < 2400 && !gone; i++) {
    const acc = await rpc.getAccount(body.reply).catch(() => undefined);
    if (acc) {
      reply = omen.parseReply(acc.data, H);
      finished ||= reply.phase === 2;
      const key = `${reply.raw}/${reply.len}/${reply.phase}/${reply.art?.rows}/${reply.art?.sung}`;
      if (key !== last) {
        last = key;
        update();
      }
    } else if (acc === null && finished) {
      gone = true;
    }
    // Public RPC endpoints rate limit hard, so poll gently off localnet.
    await new Promise((ok) => setTimeout(ok, cfg.cluster === 'localnet' ? 300 : 900));
  }
  await stepper.catch(() => {});
  update();
  return { ...base, reply, sigs, absorbSigs: sigs.filter((s) => s.kind === 'absorb').map((s) => s.sig) };
}

// ---- evidence ----

async function confirmedTx(rpc, sig, tries = 20) {
  for (let i = 0; i < tries; i++) {
    const tx = await rpc.call('getTransaction', [sig, { commitment: 'confirmed', maxSupportedTransactionVersion: 0 }]).catch(() => null);
    if (tx) return tx;
    await new Promise((ok) => setTimeout(ok, 700));
  }
  return null;
}

// Finds the absorb transaction for a reply account, closed or not, from its transaction history.
export async function findEvidenceSig(cfg, address) {
  const rpc = new Rpc(cfg.rpc);
  const sigs = await rpc.call('getSignaturesForAddress', [address, { limit: 20, commitment: 'confirmed' }]);
  for (const s of sigs) {
    if (s.err) continue;
    const tx = await confirmedTx(rpc, s.signature, 1);
    if (tx && omen.parseEvidence(tx.meta.logMessages)) return s.signature;
  }
  return null;
}

// Recomputes a reply in the browser from the weights account and one transaction's logs. The reply account is
// closed by then, so nothing else is needed.
export async function recomputeFromLogs(cfg, sigs) {
  const rpc = new Rpc(cfg.rpc);
  const model = await loadModel(cfg);
  for (const sig of sigs) {
    const tx = await confirmedTx(rpc, sig);
    if (!tx || tx.meta.err) continue;
    const ev = omen.parseEvidence(tx.meta.logMessages);
    if (!ev) continue;
    // The art comes first: Omen names its picture and song before it writes, and the text can say those names.
    // Both are rebuilt from the mind the reply found, with the art account the evidence names.
    let art = null, a = null;
    if (ev.art) {
      a = await loadArt(cfg, ev.art.account);
      // Only what the question asked for is checked against the reference. The rest must be empty.
      art = { account: a, ...omen.checkArt(a.art, ev) };
    }
    const ref = omen.referenceReply(model.model, ev, a?.art ?? null, cfg.program);
    const { events } = omen.parseLogs(tx.meta.logMessages);
    const closed = events.find((e) => e.kind === 'closed');
    const query = String.fromCharCode(...ev.query);
    const topicMatch = ref.topic === ev.topic;
    const textMatch = topicMatch && ref.text === ev.text;
    return {
      sig, model, ev, query, refText: ref.text, topic: model.model.router.labels[ref.topic], topicMatch, textMatch, art,
      match: textMatch && (!art || art.ok), rentReturned: closed?.lamports ?? null, slot: tx.slot,
    };
  }
  throw new Error('No evidence transaction found for that reply.');
}

// ---- journal ----

// The transactions that wrote one journal entry, from its account's history, and the check of the entry's evidence in
// the browser. The entry account is closed once absorbed, but its history stays.
export async function entryProof(cfg, number) {
  const rpc = new Rpc(cfg.rpc);
  const [pda] = await omen.entryAddress(omen.b58decode(cfg.program), omen.b58decode(cfg.mind), number);
  const address = omen.b58encode(pda);
  const sigs = (await rpc.call('getSignaturesForAddress', [address, { limit: 1000, commitment: 'confirmed' }])).filter((x) => !x.err);
  const evidence = await findEvidenceSig(cfg, address);
  const check = evidence ? await recomputeFromLogs(cfg, [evidence]).catch(() => null) : null;
  return { address, count: sigs.length, evidence, match: check ? check.match : null };
}

// Omen's journal account, read every so often and again whenever an entry is written. Null until the first entry.
export function useJournal(cfg, feed, every = 45_000) {
  const [j, setJ] = useState(null);
  const [bump, setBump] = useState(0);
  const lastEntry = useRef(null);
  useEffect(() => {
    const e = feed.txs.find((t) => t.events.some((x) => x.kind === 'entry'));
    const n = e && e.events.find((x) => x.kind === 'entry');
    const key = n ? `${n.number}/${n.done}` : null;
    if (key && key !== lastEntry.current) {
      lastEntry.current = key;
      setBump((b) => b + 1);
    }
  }, [feed.txs]);
  useEffect(() => {
    if (!cfg?.journal) return;
    const rpc = new Rpc(cfg.rpc);
    let stop = false, timer = 0;
    const tick = async () => {
      try {
        // The chain's time comes from the Clock sysvar, the clock the program checks.
        const [acc, model, clock] = await Promise.all([rpc.getAccount(cfg.journal), loadModel(cfg), rpc.getAccount(omen.journal.CLOCK).catch(() => null)]);
        const unix = clock ? omen.journal.clockUnix(clock.data) : null;
        const parsed = acc ? omen.parseJournal(acc.data, model.model.H) : null;
        // An entry is being written while its account exists. One that was never finished closes after a while.
        let writing = false;
        if (parsed && parsed.opened > parsed.finished) {
          const [addr] = await omen.entryAddress(omen.b58decode(cfg.program), omen.b58decode(cfg.mind), parsed.opened - 1);
          writing = !!(await rpc.getAccount(omen.b58encode(addr)).catch(() => null));
        }
        if (!stop && parsed) setJ({ ...parsed, writing, unix, readAt: Date.now() });
      } catch {
        /* keep the last values */
      }
      if (!stop) timer = setTimeout(tick, every);
    };
    tick();
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [cfg, every, bump]);
  return j;
}

export function useReveal() {
  const ref = useRef(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver(
      (es) => es.forEach((e) => e.isIntersecting && (e.target.classList.add('in'), io.unobserve(e.target))),
      { threshold: 0.12 },
    );
    el.querySelectorAll('.reveal').forEach((n) => io.observe(n));
    return () => io.disconnect();
  }, []);
  return ref;
}

// ---- the collection ----

// What Omen's collection holds: pieces minted and the newest one's name. Read now and then, and after a mint.
export function useGallery(cfg, every = 60_000) {
  const [g, setG] = useState(null);
  const [bump, setBump] = useState(0);
  useEffect(() => {
    const f = () => setBump((n) => n + 1);
    window.addEventListener('omen:minted', f);
    return () => window.removeEventListener('omen:minted', f);
  }, []);
  useEffect(() => {
    if (!cfg?.gallery) return undefined;
    const rpc = new Rpc(cfg.rpc);
    let stop = false, timer = 0;
    const tick = async () => {
      const acc = await rpc.getAccount(cfg.gallery).catch(() => undefined);
      if (!stop && acc) setG(omen.parseGallery(acc.data));
      if (!stop) timer = setTimeout(tick, every);
    };
    tick();
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [cfg, every, bump]);
  return g;
}

// Whether this browser holds the claim key for a reply's art.
export const canMint = (cfg, index) => !!(cfg?.gallery && claimFor(cfg.mind, index));

// Mints a reply's art to owner: the relayer builds the transaction, the claim key signs it here, the relayer adds its
// own signature and sends it. Resolves with the piece's address and name once the chain shows it.
export async function mint(cfg, index, owner) {
  const c = claimFor(cfg.mind, index);
  if (!c) throw new Error('This browser did not ask for this one, so it cannot mint it.');
  const post = async (body) => {
    const r = await fetch(`${site.relayer}/mint`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || 'The mint did not go through.');
    return j;
  };
  const req = { mind: cfg.mind, index, owner, claim: c.address };
  const prep = await post(req);
  const signature = await signWithClaim(c, omen.b64decode(prep.message));
  const sent = await post({ ...req, blockhash: prep.blockhash, signature: omen.b64encode(signature) });
  const rpc = new Rpc(cfg.rpc);
  for (let i = 0; i < 60; i++) {
    const acc = await rpc.getAccount(sent.piece).catch(() => null);
    const name = acc && omen.parsePieceName(acc.data);
    if (name) {
      const v = { piece: sent.piece, name, signature: sent.signature, owner };
      keepMinted(cfg.mind, index, v);
      window.dispatchEvent(new Event('omen:minted'));
      return v;
    }
    await new Promise((ok) => setTimeout(ok, 1000));
  }
  throw new Error('The mint was sent, but the chain has not shown it yet.');
}
