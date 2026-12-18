import React, { Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react';
import { LuActivity, LuAudioLines, LuBinary, LuBlocks, LuBrain, LuBrainCircuit, LuCaseUpper, LuCircleCheck, LuCircleX, LuCode, LuCog, LuCpu, LuDatabase, LuFingerprint, LuGlobe, LuImage, LuLayers, LuMessageSquare, LuPalette, LuPenLine, LuRadio, LuRoute, LuScale, LuScanSearch, LuTag } from 'react-icons/lu';
import { orb } from './components/orb-bus.js';

// The sphere brings three.js, the largest part of the page, so it loads after the first paint.
const Orb = lazy(() => import('./components/Orb.jsx'));
import { useConfig, useLive, useProgramFeed, useJournal, useGallery, explorer, ask, recomputeFromLogs, findEvidenceSig, loadModel, loadArt } from './lib/chain.js';
import { WalletPicker, WalletChip } from './components/Wallet.jsx';
import ArtPanel, { primeAudio } from './components/Art.jsx';
import Journal from './components/Journal.jsx';
import { site } from './site.js';
import { replyAddress, b58decode, b58encode, journal as J } from '../../web/omen.js';

// Drawing and singing have their own prompts, since only a question heard as a request to draw or sing makes art.
const SUGGESTIONS = ['Who are you', 'Draw me something', 'Sing me a song', 'How do you work', 'How are you'];
const TX_LIMIT = 1_400_000;
// The heaviest step measured on chain, shown until a live step arrives.
const MEASURED_STEP_CU = 1_213_413;
const fmt = (n) => (n == null ? '' : Number(n).toLocaleString('en-US'));
const plural = (n, w) => `${fmt(n)} ${w}${n === 1 ? '' : 's'}`;
const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : '');

export default function App() {
  const { cfg, error } = useConfig();
  const live = useLive(cfg);
  const feed = useProgramFeed(cfg);
  const journal = useJournal(cfg, feed);
  const gallery = useGallery(cfg);
  const [model, setModel] = useState(null);
  const [art, setArt] = useState(null);
  const [last, setLast] = useState(null);
  const busyRef = useRef(false);
  const slotRef = useRef(null);

  useEffect(() => {
    if (cfg) loadModel(cfg).then(setModel).catch(() => {});
    if (cfg) loadArt(cfg).then(setArt).catch(() => {});
  }, [cfg]);

  // Every transaction the program runs, from anyone, pulses the core. A live value read makes it flare.
  const seen = useRef(new Set());
  useEffect(() => {
    let n = 0, flare = false;
    for (const t of feed.txs) {
      if (seen.current.has(t.signature)) continue;
      seen.current.add(t.signature);
      n++;
      flare ||= t.events.some((e) => e.kind === 'live' || e.kind === 'chain');
    }
    if (seen.current.size > 4000) seen.current = new Set(feed.txs.map((t) => t.signature));
    if (n) orb.pulse(Math.min(2, n));
    if (flare) orb.flash();
  }, [feed.txs]);

  // While nobody here is asking, the core shows Omen's mind.
  useEffect(() => {
    if (!busyRef.current && live.mind?.h) orb.state(live.mind.h);
  }, [live.mind]);

  // The sphere moves with the mood of Omen's latest entry while it is idle.
  const mood = journal?.lastMood != null ? J.MOODS[journal.lastMood] : null;
  useEffect(() => {
    if (mood) orb.mood(mood);
  }, [mood]);

  const stepCu = useMemo(() => {
    for (const t of feed.txs) if (t.cu && t.events.some((e) => e.kind === 'write')) return t.cu;
    return null;
  }, [feed.txs]);

  // The journal shows once its first entry is read, so its parts are watched from then.
  useReveal(!!journal?.entries.length);

  return (
    <div className="page">
      <Top cfg={cfg} />
      <section className="hero" id="top">
        <Suspense fallback={null}>
          <Orb className="hero-orb" fit={slotRef} />
        </Suspense>
        <Talk cfg={cfg} error={error} feed={feed} live={live} mood={mood} gallery={gallery} art={art} busyRef={busyRef} slotRef={slotRef} onDone={setLast} />
      </section>
      <Journal cfg={cfg} j={journal} art={art} />
      <Clm />
      <Specs cfg={cfg} live={live} model={model} art={art} stepCu={stepCu} last={last} />
      <Footer cfg={cfg} slot={live.slot} />
      <ToTop />
      <WalletPicker />
    </div>
  );
}

// Sections fade in as they reach the screen. Content stays visible if this never runs.
function useReveal(more) {
  useEffect(() => {
    const els = document.querySelectorAll('.reveal:not(.in)');
    if (!('IntersectionObserver' in window)) {
      els.forEach((e) => e.classList.add('in'));
      return undefined;
    }
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (!e.isIntersecting) continue;
          e.target.classList.add('in');
          io.unobserve(e.target);
        }
      },
      { rootMargin: '0px 0px -8% 0px' },
    );
    els.forEach((e) => io.observe(e));
    return () => io.disconnect();
  }, [more]);
}

function Top({ cfg }) {
  const [menu, setMenu] = useState(false);
  // Everything in the bar is there from the first paint, so nothing shifts when the config and the journal arrive.
  // A model without a journal or a gallery drops those parts once its config says so.
  const links = [(!cfg || cfg.journal) && ['#journal', 'Journal'], ['#specs', 'Specs'], ['/docs/', 'Docs'], site.github && [site.github, 'GitHub']].filter(Boolean);
  // The phone menu closes on a link, on Escape and on a tap anywhere else.
  useEffect(() => {
    if (!menu) return undefined;
    const onKey = (e) => e.key === 'Escape' && setMenu(false);
    const onDown = (e) => !e.target.closest('.top') && setMenu(false);
    window.addEventListener('keydown', onKey);
    window.addEventListener('pointerdown', onDown);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('pointerdown', onDown);
    };
  }, [menu]);
  const link = ([href, label]) => (
    <a key={label} href={href} onClick={() => setMenu(false)} {...(href.startsWith('http') ? { target: '_blank', rel: 'noreferrer' } : {})}>
      {label}
    </a>
  );
  return (
    <header className="top">
      <div className="brand">
        {site.showCreator && (
          <a href={site.creator.url} target="_blank" rel="noreferrer" className="brand-logo" aria-label={site.creator.name}>
            <img src="/assets/al_logo.png" alt="" />
          </a>
        )}
        <span className="brand-rule" aria-hidden="true" />
        <a href="#top" className="brand-name">
          Omen-1
        </a>
      </div>
      <nav className="top-nav" aria-label="Sections">
        {links.map(link)}
      </nav>
      {(!cfg || cfg.gallery) && <WalletChip />}
      <button type="button" className={`menu-btn ${menu ? 'is-open' : ''}`} onClick={() => setMenu((m) => !m)} aria-expanded={menu} aria-controls="menu" aria-label={menu ? 'Close menu' : 'Open menu'}>
        <span />
        <span />
      </button>
      {menu && (
        <nav id="menu" className="menu" aria-label="Sections">
          {links.map(link)}
        </nav>
      )}
    </header>
  );
}

// ---- asking ----

const STAGE_TEXT = {
  sending: 'Sending your question',
  heard: 'Question received',
  writing: 'Writing the answer',
  drawing: 'Drawing from its mind',
  singing: 'Singing from its mind',
  done: 'Closing the reply',
};

function Talk({ cfg, error, feed, live, mood, gallery, art, busyRef, slotRef, onDone }) {
  const [q, setQ] = useState('');
  const [cur, setCur] = useState(null);
  const [done, setDone] = useState(null);
  const [check, setCheck] = useState(null);
  const [err, setErr] = useState(null);
  const inputRef = useRef(null);
  const asking = useRef(false);
  const app = useAppView();

  const show = useShow(cur ?? done, feed);
  const text = useMemo(() => mergeText(cur ?? done, show), [cur, done, show]);
  const said = text.parts.map((p) => p.s).join('');

  useEffect(() => {
    if (!cur) return;
    orb.think(show.stage === 'writing' || show.stage === 'drawing' || show.stage === 'singing' ? 2 : 1);
    if (cur.reply?.h) orb.state(cur.reply.h);
  }, [cur, show.stage]);

  async function submit(s) {
    const query = (s ?? q).replace(/\s+/g, ' ').trim();
    // One question at a time. The ref closes the gap before the next render hides the form.
    if (!query || asking.current || !cfg) return;
    asking.current = true;
    // The tap that asks also lets the page play a song later, if Omen is asked to sing.
    primeAudio();
    app.open();
    setQ('');
    setErr(null);
    setDone(null);
    setCheck(null);
    busyRef.current = true;
    const startedAt = Date.now();
    setCur({ query, startedAt, sigs: [], reply: null });
    try {
      const out = await ask(cfg, query, (u) => setCur({ query, startedAt, ...u }));
      const fin = { query, startedAt, endedAt: Date.now(), ...out };
      setDone(fin);
      onDone(fin);
      setCheck({ status: 'running' });
      recomputeFromLogs(cfg, out.absorbSigs).then(
        (r) => setCheck({ status: 'done', ...r }),
        (e) => setCheck({ status: 'error', error: e.message }),
      );
    } catch (e) {
      setErr(e.message);
    } finally {
      setCur(null);
      busyRef.current = false;
      asking.current = false;
      orb.think(0);
      setTimeout(() => inputRef.current?.focus({ preventScroll: true }), 0);
    }
  }

  const ex = cur ?? done;
  return (
    <div className={`talk ${ex ? 'is-active' : ''} ${app.on ? 'is-app' : ''}`}>
      {/* On phones a question opens a focused view with only the sphere and the answer. */}
      <div className="app-bar">
        <span className="brand-name">Omen-1</span>
        {!cur && (
          <button type="button" className="app-close" onClick={app.close}>
            Close
          </button>
        )}
      </div>
      <div className="intro">
        <p className="kicker">Omen-1 by {site.creator.name}</p>
        <h1>
          <span>The first CLM</span> <span>on Solana</span>
        </h1>
        <p className="lede">A living language model on Solana that can talk, draw and make music, all on-chain.</p>
      </div>

      <div className="orb-slot" ref={slotRef} aria-hidden="true" />

      <div className="side">{ex ? <Stage show={show} busy={!!cur} /> : <MindList cfg={cfg} live={live} mood={mood} gallery={gallery} />}</div>

      {/* Both regions keep their size from the first paint, so nothing moves when Omen answers. */}
      <div className="console">
        <div className={`screen ${!ex && !(err || error) ? 'is-empty' : ''} ${ex?.reply?.art && art ? 'has-art' : ''}`}>
          {ex ? (
            <div className="answer" key={ex.startedAt}>
              <p className="asked">{ex.query}</p>
              <p className="said">
                {text.parts.map((p, i) => (
                  <span key={i} className={p.live ? 'live-val' : undefined}>
                    {p.s}
                  </span>
                ))}
                {cur && <span className="caret" />}
              </p>
              <Ticks show={show} cfg={cfg} />
              <div className="meta">
                {cur ? show.top && <Candidates top={show.top} /> : <After cfg={cfg} done={done} check={check} txs={show.txs.length} />}
              </div>
            </div>
          ) : err || error ? (
            <p className="warn">{err || 'Omen cannot be reached right now. Try again in a moment.'}</p>
          ) : (
            <p className="screen-empty">Ask Omen a question and his answer will appear here.</p>
          )}
          <ArtPanel cfg={cfg} check={ex === done ? check : null} art={art} ex={ex} show={show} live={!!cur} said={said} />
        </div>
        <div className="controls">
          <form
            className={`ask ${cur ? 'is-off' : ''}`}
            aria-hidden={cur ? true : undefined}
            onSubmit={(e) => {
              e.preventDefault();
              submit();
            }}
          >
            <label htmlFor="q" className="sr">
              Question for Omen
            </label>
            <div className="field">
              <input
                id="q"
                ref={inputRef}
                value={q}
                maxLength={96}
                autoComplete="off"
                onChange={(e) => setQ(e.target.value)}
                disabled={!cfg || !!cur}
                placeholder={cfg ? 'Ask Omen anything' : 'Connecting'}
              />
            </div>
            <button type="submit" className="btn" disabled={!q.trim() || !cfg || !!cur}>
              Ask
            </button>
          </form>
          <div className={`sugs ${cur ? 'is-off' : ''}`} aria-hidden={cur ? true : undefined}>
            {SUGGESTIONS.map((s) => (
              <button key={s} type="button" onClick={() => submit(s)} disabled={!cfg || !!cur}>
                {s}
              </button>
            ))}
          </div>
          {cur && (
            <div className="working" role="status">
              <span className="working-text">{STAGE_TEXT[show.stage]}</span>
              <span className="working-line" aria-hidden="true" />
              <span className="working-count">{plural(show.txs.length, 'transaction')}</span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

// The focused view on phones. It opens with a question and leaves with Close or the back button.
const PHONE = '(max-width: 1040px)';
function useAppView() {
  const [on, setOn] = useState(false);
  useEffect(() => {
    const onPop = () => history.state?.omen !== 'app' && setOn(false);
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) return void (first.current = false);
    const root = document.documentElement;
    root.classList.toggle('app-mode', on);
    if (!on) root.classList.add('app-back');
    window.scrollTo({ top: 0, behavior: 'instant' });
    requestAnimationFrame(() => {
      window.scrollTo({ top: 0, behavior: 'instant' });
      orb.fit();
    });
  }, [on]);
  return {
    on,
    open() {
      if (on || !window.matchMedia(PHONE).matches) return;
      history.pushState({ omen: 'app' }, '');
      setOn(true);
    },
    close() {
      if (history.state?.omen === 'app') history.back();
      else setOn(false);
    },
  };
}

// What the program has said about one reply so far, from the live log feed.
function useShow(ex, feed) {
  return useMemo(() => {
    const out = { stage: 'sending', txs: [], writes: [], lives: [], weighed: null, heard: null, chain: null, top: null, draw: new Map(), sung: 0 };
    if (!ex || ex.index == null) return out;
    const mine = feed.txs.filter((t) => t.index === ex.index && !t.err).sort((a, b) => a.slot - b.slot || a.at - b.at);
    out.txs = mine;
    for (const t of mine) {
      for (const e of t.events) {
        if (e.kind === 'weighed') out.weighed = e.top;
        if (e.kind === 'heard') out.heard = e;
        if (e.kind === 'chain') out.chain = e;
        if (e.kind === 'write') {
          out.writes.push(e);
          if (!out.lastWrite || e.pos >= out.lastWrite.pos) out.lastWrite = e;
        }
        if (e.kind === 'live') out.lives.push(e);
        if (e.kind === 'draw') out.draw.set(e.row, e.px);
        if (e.kind === 'sing') out.sung = Math.max(out.sung, e.pos + 1);
      }
    }
    out.top = out.lastWrite?.top ?? null;
    // Omen draws and sings first, then writes.
    if (out.heard) out.stage = 'heard';
    if (out.draw.size || ex.reply?.phase === 3) out.stage = 'drawing';
    if (out.sung || ex.reply?.phase === 4) out.stage = 'singing';
    if (out.writes.length || ex.reply?.len || (ex.reply?.art && ex.reply.phase === 1)) out.stage = 'writing';
    if (ex.reply?.phase === 2 || ex.endedAt) out.stage = 'done';
    return out;
  }, [ex, feed.txs]);
}

// The answer so far: the reply account's text or the log feed's, whichever is further along. Live values are marked.
function mergeText(ex, show) {
  if (!ex) return { parts: [] };
  const chars = [];
  const liveAt = new Map(show.lives.map((l) => [l.pos, l.value]));
  for (const w of show.writes) {
    if (w.name === 'END' || w.ch === '>' || liveAt.has(w.pos)) continue;
    chars[w.pos] = { s: w.ch };
  }
  for (const [pos, v] of liveAt) [...v].forEach((c, i) => (chars[pos + i] = { s: c, live: true }));
  const fromFeed = [];
  for (let i = 0; i < chars.length && chars[i]; i++) fromFeed.push(chars[i]);
  const acc = ex.reply?.text ?? '';
  const parts = acc.length >= fromFeed.length ? [...acc].map((s, i) => ({ s, live: !!chars[i]?.live })) : fromFeed;
  // Join neighbours of the same kind so the DOM stays small.
  const joined = [];
  for (const p of parts) {
    const t = joined[joined.length - 1];
    if (t && t.live === p.live) t.s += p.s;
    else joined.push({ ...p });
  }
  return { parts: joined };
}

function MindList({ cfg, live, mood, gallery }) {
  const mind = live.mind;
  return (
    <div className="list">
      <p className="list-title">Mind account</p>
      <dl className="rows">
        <div>
          <dt>Questions answered</dt>
          <dd>{fmt(mind?.asks)}</dd>
        </div>
        <div>
          <dt>Created at slot</dt>
          <dd>{mind ? fmt(mind.birthSlot) : ''}</dd>
        </div>
        <div>
          <dt>Age</dt>
          <dd>{mind && live.slot ? `${fmt(live.slot - mind.birthSlot)} slots` : ''}</dd>
        </div>
        {mood && (
          <div>
            <dt>Mood</dt>
            <dd>
              <a href="#journal" className="mood-link">{cap(mood.toLowerCase())}</a>
            </dd>
          </div>
        )}
        {gallery && (
          <div>
            <dt>Collection</dt>
            <dd>
              <a className="mood-link" href={explorer(cfg, 'address', gallery.collection)} target="_blank" rel="noreferrer">
                {gallery.minted === 0 ? 'None minted yet' : plural(gallery.minted, 'piece')}
              </a>
            </dd>
          </div>
        )}
      </dl>
      {cfg && (
        <a className="link list-link" href={explorer(cfg, 'address', cfg.mind)} target="_blank" rel="noreferrer">
          View account
        </a>
      )}
    </div>
  );
}

function Stage({ show, busy }) {
  const max = Math.max(1, ...(show.weighed || []).map((t) => t.score));
  return (
    <div className="stage">
      <div className="list">
        <p className="list-title">Topic</p>
        {show.weighed ? (
          <ul className="topics">
            {show.weighed.map((t, i) => (
              <li key={t.label} className={show.heard?.label === t.label ? 'on' : undefined} style={{ '--d': `${i * 90}ms` }}>
                <span>{cap(t.label.toLowerCase())}</span>
                <i style={{ width: `${Math.max(6, (100 * Math.max(0, t.score)) / max)}%` }} />
              </li>
            ))}
            {show.heard && !show.weighed.some((t) => t.label === show.heard.label) && (
              <li className="on">
                <span>{cap(show.heard.label.toLowerCase())}</span>
                <i style={{ width: '100%' }} />
              </li>
            )}
          </ul>
        ) : (
          <Waiting busy={busy} />
        )}
      </div>
      <div className="list">
        <p className="list-title">Chain</p>
        {show.chain ? (
          <dl className="rows">
            <div>
              <dt>Slot</dt>
              <dd>{show.chain.slot}</dd>
            </div>
            <div>
              <dt>Epoch</dt>
              <dd>
                {show.chain.epoch} <small>{show.chain.percent}%</small>
              </dd>
            </div>
            <div>
              <dt>Time</dt>
              <dd>{show.chain.time} UTC</dd>
            </div>
          </dl>
        ) : (
          <Waiting busy={busy} />
        )}
      </div>
    </div>
  );
}

function Waiting() {
  return (
    <div className="waiting" aria-hidden="true">
      <i />
      <i />
      <i />
    </div>
  );
}

// One thin mark per transaction, each a link to it. Marks that read a live value take the accent.
function Ticks({ show, cfg }) {
  // The row is always there, even before the first transaction, so it holds its height.
  return (
    <div className="ticks" aria-label="Transactions for this answer">
      {show.txs.map((t, i) => (
        <a
          key={t.signature}
          href={cfg ? explorer(cfg, 'tx', t.signature) : undefined}
          target="_blank"
          rel="noreferrer"
          aria-label={`Transaction ${i + 1}`}
          className={`tick ${t.events.some((e) => e.kind === 'live') ? 'is-live' : ''}`}
          title={`Transaction ${i + 1}${t.cu ? `, ${fmt(t.cu)} compute units` : ''}`}
        />
      ))}
    </div>
  );
}

function Candidates({ top }) {
  return (
    <div className="cands">
      <span className="cands-label">Considering</span>
      {top.map((c) => (
        <span key={c.name} className="cand">
          <b>{c.name === 'SPACE' ? 'Space' : c.name === 'END' ? 'End' : c.name}</b>
          <span>{c.p.toFixed(1)}%</span>
        </span>
      ))}
    </div>
  );
}

function After({ cfg, done, check, txs }) {
  const secs = ((done.endedAt - done.startedAt) / 1000).toFixed(1);
  const absorb = done.absorbSigs?.[0];
  return (
    <div className="after">
      <span>{plural(txs || done.sigs.length, 'transaction')}</span>
      <span>{secs} seconds</span>
      {check?.status === 'running' && <span>Verifying</span>}
      {check?.status === 'done' && <span className={check.match ? 'ok' : 'bad'}>{check.match ? 'Verified in your browser' : 'Verification failed'}</span>}
      {check?.status === 'error' && <span>Verification unavailable</span>}
      <span className="after-links">
        {cfg && done.address && (
          <a className="link" href={explorer(cfg, 'address', done.address)} target="_blank" rel="noreferrer">
            Transactions
          </a>
        )}
        {cfg && absorb && (
          <a className="link" href={explorer(cfg, 'tx', absorb)} target="_blank" rel="noreferrer">
            Evidence
          </a>
        )}
      </span>
    </div>
  );
}

// ---- what a CLM is ----

const CLM_POINTS = [
  { icon: LuBlocks, title: 'Runs on chain', text: "Omen's weights are stored in a Solana account, and the network runs them directly." },
  { icon: LuScale, title: 'Agreed by consensus', text: 'Every validator that runs Omen reaches the same answer, so his output is settled like any other transaction.' },
  { icon: LuRadio, title: 'Reads the chain', text: 'Omen reads live data from Solana while it responds, so it can tell you what is happening on the network right now.' },
  { icon: LuScanSearch, title: 'Open to checking', text: 'The reasoning behind every answer is kept in the transaction logs, open for anyone to inspect.' },
];

function Section({ id, kicker, title, intro, children }) {
  return (
    <section id={id} className="section">
      <div className="wrap">
        <div className="section-head">
          <p className="kicker reveal">{kicker}</p>
          <h2 className="reveal">{title}</h2>
          {intro && <p className="section-intro reveal">{intro}</p>}
        </div>
        <div className="section-body">{children}</div>
      </div>
    </section>
  );
}

function Clm() {
  return (
    <Section
      id="clm"
      kicker="What is a CLM"
      title="A language model running on-chain"
      intro="A Consensus Language Model runs on the blockchain itself, with its weights stored in an account and every answer computed by validators, whether it is words, a picture or a melody."
    >
      <div className="points">
        {CLM_POINTS.map(({ icon: Icon, title, text }, i) => (
          <div key={title} className="point reveal" style={{ '--delay': `${i * 70}ms` }}>
            <Icon className="point-icon" aria-hidden="true" />
            <h3>{title}</h3>
            <p>{text}</p>
          </div>
        ))}
      </div>
    </Section>
  );
}

// ---- specs ----

function paramsOf(m) {
  if (!m) return null;
  const { H, V, router: r } = m;
  const gru = 3 * H * V + 3 * H * H + 6 * H + V * H + V;
  const router = r ? r.buckets * r.topics + r.topics : 0;
  const starts = r ? r.topics * H : 0;
  return { gru, router, starts, total: gru + router + starts };
}

function Specs({ cfg, live, model, art, stepCu, last }) {
  const m = model?.model;
  const p = paramsOf(m);
  const cu = stepCu ?? MEASURED_STEP_CU;
  return (
    <Section id="specs" kicker="Specs" title="All of Omen lives on-chain" intro="His weights, memory and program are Solana accounts that anyone can open in the explorer.">
      <div className="specs">
        <Spec icon={LuBrainCircuit} value={p ? fmt(p.total) : ''} label="Parameters">
          {p && (
            <Split
              parts={[
                ['Router', p.router],
                ['Writer', p.gru],
                ['Start states', p.starts],
              ]}
            />
          )}
        </Spec>
        <Spec icon={LuCpu} value={fmt(cu)} label="Compute units per step">
          <Meter value={cu} max={TX_LIMIT} caption={`${Math.round((100 * cu) / TX_LIMIT)}% of the 1.4M transaction limit`} />
        </Spec>
        <Spec icon={LuDatabase} value={model ? `${fmt(Math.round(model.bytes / 1024))} KB` : ''} label="Weights on chain">
          <p className="spec-detail">8-bit integers</p>
        </Spec>
        <Spec icon={LuActivity} value={m ? String(m.H) : ''} label="Hidden units">
          <MindTrace h={live.mind?.h} />
        </Spec>
        <Spec icon={LuRoute} value={m?.router ? fmt(m.router.topics) : ''} label="Topics">
          <p className="spec-detail">{m?.router ? `${fmt(m.router.buckets)} hashed n-gram buckets` : ''}</p>
        </Spec>
        <Spec icon={LuMessageSquare} value={live.mind ? fmt(live.mind.asks) : ''} label="Questions answered" />
      </div>
      <div className="lower">
        <Verify cfg={cfg} live={live} last={last} />
        <ModelCard cfg={cfg} model={model} art={art} params={p} />
      </div>
    </Section>
  );
}

function Spec({ icon: Icon, value, label, children }) {
  return (
    <div className="spec reveal">
      <Icon className="spec-icon" aria-hidden="true" />
      <p className="spec-value">{value || ' '}</p>
      <p className="spec-label">{label}</p>
      <div className="spec-extra">{children}</div>
    </div>
  );
}

// One bar split by share, with its legend.
function Split({ parts }) {
  const total = parts.reduce((s, [, v]) => s + v, 0) || 1;
  return (
    <div className="split">
      <div className="split-bar">
        {parts.map(([k, v], i) => (
          <i key={k} className={`s${i}`} style={{ width: `${(100 * v) / total}%` }} />
        ))}
      </div>
      <ul className="split-legend">
        {parts.map(([k, v], i) => (
          <li key={k}>
            <i className={`s${i}`} aria-hidden="true" />
            <span>{k}</span>
            <b>{fmt(v)}</b>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Meter({ value, max, caption }) {
  return (
    <div className="meter">
      <div className="meter-bar">
        <i style={{ width: `${Math.min(100, (100 * value) / max)}%` }} />
      </div>
      <p className="spec-detail">{caption}</p>
    </div>
  );
}

// The mind's numbers as a trace, redrawn as the account changes.
function MindTrace({ h }) {
  if (!h) return <p className="spec-detail">Loading</p>;
  const n = h.length;
  const w = 2;
  const gap = 1;
  const height = 40;
  return (
    <>
      <svg className="trace" viewBox={`0 0 ${n * (w + gap)} ${height}`} preserveAspectRatio="none" aria-label="Current values of Omen's hidden units">
        {Array.from(h, (v, i) => {
          const a = Math.min(1, Math.abs(v) / 127);
          const bh = Math.max(1, a * (height / 2));
          return <rect key={i} x={i * (w + gap)} y={v >= 0 ? height / 2 - bh : height / 2} width={w} height={bh} className={v >= 0 ? 'up' : 'down'} />;
        })}
      </svg>
      <p className="spec-detail">Live from the mind account</p>
    </>
  );
}

function Verify({ cfg, live, last }) {
  const [st, setSt] = useState({ status: 'idle' });
  async function run() {
    if (!cfg) return;
    setSt({ status: 'running' });
    try {
      let sigs = last?.absorbSigs;
      if (!sigs?.length && live.mind) {
        // The newest reply may still be in progress, so walk back to the newest one with evidence.
        for (let i = live.mind.asks - 1; i >= Math.max(0, live.mind.asks - 6) && !sigs?.length; i--) {
          const [pda] = await replyAddress(b58decode(cfg.program), b58decode(cfg.mind), i);
          const sig = await findEvidenceSig(cfg, b58encode(pda));
          if (sig) sigs = [sig];
        }
      }
      if (!sigs?.length) throw new Error('There is no finished answer yet. Ask Omen something first.');
      setSt({ status: 'done', ...(await recomputeFromLogs(cfg, sigs)) });
    } catch (e) {
      setSt({ status: 'error', error: e.message });
    }
  }
  const results =
    st.status === 'done'
      ? [
          [st.model.computedSha256 === st.model.sha256, 'Weights match the on-chain hash'],
          [st.topicMatch, 'Same topic chosen'],
          [st.textMatch, 'Same answer as on chain'],
          ...(st.art?.picture !== null && st.art ? [[st.art.picture, 'Same picture as on chain']] : []),
          ...(st.art?.song !== null && st.art ? [[st.art.song, 'Same song as on chain']] : []),
        ]
      : [];
  return (
    <div className="box verify reveal">
      <div className="verify-head">
        <div>
          <p className="box-title">Verify it yourself</p>
          <p className="box-text">Your browser loads Omen's on-chain weights and rebuilds his last answer from the transaction logs.</p>
        </div>
        <button type="button" className="btn" onClick={run} disabled={!cfg || st.status === 'running'}>
          {st.status === 'running' ? 'Verifying' : 'Run verification'}
        </button>
      </div>
      {st.status === 'error' && <p className="bad verify-out">{st.error}</p>}
      {st.status === 'done' && (
        <div className="verify-out">
          <ul className="checks">
            {results.map(([ok, t]) => (
              <li key={t} className={ok ? 'ok' : 'bad'}>
                {ok ? <LuCircleCheck aria-hidden="true" /> : <LuCircleX aria-hidden="true" />}
                <span>{t}</span>
              </li>
            ))}
          </ul>
          <p className="verify-said">{st.ev.text}</p>
          <a className="link" href={explorer(cfg, 'tx', st.sig)} target="_blank" rel="noreferrer">
            Evidence transaction
          </a>
        </div>
      )}
    </div>
  );
}

function ModelCard({ cfg, model, art, params }) {
  const a = art?.art;
  const m = model?.model;
  const modelRows = [
    [LuTag, 'Name', params ? `Omen-1-${Math.round(params.total / 1000)}K-Q8` : 'Omen-1'],
    [LuLayers, 'Type', 'Consensus Language Model'],
    [LuCog, 'Engine', site.github ? <a href={site.github} target="_blank" rel="noreferrer" className="link">Omen engine, open source</a> : 'Omen engine'],
    [LuRoute, 'Router', m?.router ? `Hashed n-grams, ${fmt(m.router.buckets)} buckets` : ''],
    [LuPenLine, 'Writer', m ? `Character GRU, ${m.H} hidden units` : ''],
    [LuCaseUpper, 'Alphabet', m ? `${m.V} characters` : ''],
    [LuBinary, 'Precision', '8-bit integer'],
    ...(a ? [[LuImage, 'Image', `${a.pic.size} by ${a.pic.size} pattern network`], [LuAudioLines, 'Audio', `Note GRU, ${a.song.H} hidden units`]] : []),
  ];
  const chainRows = [
    [LuCpu, 'Runtime', 'Solana sBPF'],
    [LuGlobe, 'Network', cfg ? cap(cfg.cluster) : ''],
    [LuCode, 'Program', cfg ? <Addr cfg={cfg} id={cfg.program} /> : ''],
    [LuDatabase, 'Weights account', cfg ? <Addr cfg={cfg} id={cfg.model} /> : ''],
    [LuBrain, 'Mind account', cfg ? <Addr cfg={cfg} id={cfg.mind} /> : ''],
    ...(cfg?.art ? [[LuPalette, 'Art account', <Addr cfg={cfg} id={cfg.art} />]] : []),
    // Two even lines instead of one that wraps unevenly.
    [LuFingerprint, 'Weights SHA-256', model ? <span className="hash">{model.sha256.slice(0, 32)}<br />{model.sha256.slice(32)}</span> : ''],
  ];
  const cols = [
    ['Model', modelRows],
    ['On chain', chainRows],
  ];
  return (
    <div className="box reveal">
      <p className="box-title">Model card</p>
      <div className="card-cols">
        {cols.map(([title, rows]) => (
          <div key={title} className="card-col">
            <p className="card-head">{title}</p>
            <dl className="card-list">
              {rows.map(([Icon, k, v]) => (
                <div key={k}>
                  <dt>
                    <span className="card-icon" aria-hidden="true">
                      <Icon />
                    </span>
                    {k}
                  </dt>
                  <dd>{v}</dd>
                </div>
              ))}
            </dl>
          </div>
        ))}
      </div>
    </div>
  );
}

function Addr({ cfg, id }) {
  return (
    <a href={explorer(cfg, 'address', id)} target="_blank" rel="noreferrer" className="hash link">
      {id}
    </a>
  );
}

// Back to top. It shows once the page is a screen down, its ring follows how far down you are, and near the end it
// rises above the footer so the footer links stay clear.
function ToTop() {
  const ref = useRef(null);
  useEffect(() => {
    const el = ref.current;
    const ring = el.querySelector('.to-top-ring');
    let frame = 0;
    const update = () => {
      frame = 0;
      const y = window.scrollY;
      const max = document.documentElement.scrollHeight - window.innerHeight;
      el.classList.toggle('on', y > window.innerHeight * 0.8);
      ring.style.strokeDashoffset = String(100 - 100 * (max > 0 ? Math.min(1, y / max) : 0));
      const foot = document.querySelector('.foot');
      const lift = foot ? Math.max(0, window.innerHeight - foot.getBoundingClientRect().top) : 0;
      el.style.setProperty('--lift', `${lift}px`);
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    update();
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    return () => {
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      cancelAnimationFrame(frame);
    };
  }, []);
  const toTop = () => window.scrollTo({ top: 0, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  return (
    <button ref={ref} type="button" className="to-top" aria-label="Back to top" onClick={toTop}>
      <svg viewBox="0 0 48 48" aria-hidden="true">
        <circle className="to-top-track" cx="24" cy="24" r="23.25" pathLength="100" />
        <circle className="to-top-ring" cx="24" cy="24" r="23.25" pathLength="100" />
        <path className="to-top-arrow" d="M24 31V17M18 23l6-6 6 6" />
      </svg>
    </button>
  );
}

function Footer({ cfg, slot }) {
  return (
    <footer className="foot">
      <div className="wrap foot-in">
        <span className="readout">
          <span className="readout-dot" aria-hidden="true" />
          <span>{cfg ? cap(cfg.cluster) : 'Connecting'}</span>
          {slot ? <span className="readout-num">Slot {fmt(slot)}</span> : null}
        </span>
        <div className="foot-links">
          {site.github && (
            <a href={site.github} target="_blank" rel="noreferrer" className="foot-link">
              GitHub
            </a>
          )}
          {site.showCreator && (
            <a href={site.creator.url} target="_blank" rel="noreferrer" className="foot-brand">
              <img src="/assets/al_logo.png" alt="" />
              Created by {site.creator.name}
            </a>
          )}
        </div>
      </div>
    </footer>
  );
}
