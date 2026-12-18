import React, { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { orb } from './Orb.jsx';
import FlipCard, { CardBack } from './FlipCard.jsx';
import { explorer, short, canMint, mint } from '../lib/chain.js';
import { mintedFor } from '../lib/claim.js';
import { pickWallet, useWallet } from '../lib/wallet.js';
import { melody } from '../../../web/art.js';

const SIZE = 32;
// The sphere's colours, purple through blue to cyan.
const PURPLE = [140, 92, 250], BLUE = [59, 115, 250], CYAN = [33, 212, 237];
const EIGHTH = 0.16; // seconds, about the pace of a reel
const RANGE = 24; // the song's notes run from a fourth below the key to two octaves above that
const HOME = 5; // the key note's place in that range, and again an octave up
const SCALES = { MAJOR: [0, 2, 4, 5, 7, 9, 11], DORIAN: [0, 2, 3, 5, 7, 9, 10], MIXOLYDIAN: [0, 2, 4, 5, 7, 9, 10], MINOR: [0, 2, 3, 5, 7, 8, 10] };
const EASE = 'cubic-bezier(0.22, 1, 0.36, 1)';

function colour(k) {
  const [a, b, t] = k < 0.5 ? [PURPLE, BLUE, k * 2] : [BLUE, CYAN, (k - 0.5) * 2];
  return a.map((v, i) => Math.round(v + (b[i] - v) * t));
}

// ---- sound ----
// Browsers only let a page make sound after a tap. Asking is a tap, so the ask button opens the audio here and a song
// can play by itself when Omen finishes singing.
let audio = null;
export function primeAudio() {
  try {
    audio ||= new (window.AudioContext || window.webkitAudioContext)();
    if (audio.state === 'suspended') audio.resume();
  } catch {
    audio = null;
  }
}
const canPlay = () => audio?.state === 'running';

// Plays a tune with a soft plucked tone. The sphere pulses on every note and onNote hears which note sounds.
function play(tune, onNote, onEnd) {
  primeAudio();
  const ctx = audio;
  if (!ctx) return () => {};
  const out = ctx.createGain();
  out.gain.value = 0.9;
  const lp = ctx.createBiquadFilter();
  lp.type = 'lowpass';
  lp.frequency.value = 2600;
  lp.connect(out).connect(ctx.destination);
  const timers = [];
  const t0 = ctx.currentTime + 0.06;
  let t = t0;
  tune.forEach((n, i) => {
    const f = 440 * 2 ** ((n.pitch - 69) / 12);
    const len = n.len * EIGHTH;
    for (const [type, mul, peak] of [['triangle', 1, 0.16], ['sine', 2, 0.035]]) {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = type;
      o.frequency.value = f * mul;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(peak, t + 0.012);
      g.gain.exponentialRampToValueAtTime(0.0001, t + Math.max(0.12, len * 0.95));
      o.connect(g).connect(lp);
      o.start(t);
      o.stop(t + len + 0.05);
    }
    timers.push(setTimeout(() => { orb.pulse(0.35); onNote(i); }, (t - ctx.currentTime) * 1000));
    t += len;
  });
  timers.push(setTimeout(() => onEnd(), (t - ctx.currentTime) * 1000 + 120));
  return () => {
    timers.forEach(clearTimeout);
    // Fade out quickly instead of cutting, then drop the notes still scheduled.
    out.gain.setTargetAtTime(0, ctx.currentTime, 0.02);
    setTimeout(() => out.disconnect(), 150);
  };
}

// ---- picture ----

// The picture as dots: each dot's size and light come from its brightness, its colour from its colour value.
// Rows fade in as they arrive. Rows not drawn yet show as faint points, so the space is there from the start.
// With instant, rows already drawn when it first shows appear at once.
export function Dots({ px, known, instant, className = '' }) {
  const ref = useRef(null);
  const at = useRef(new Float64Array(SIZE));
  const first = useRef(true);
  useEffect(() => {
    const cv = ref.current;
    if (!cv) return undefined;
    let raf = 0;
    const paint = () => {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const w = cv.clientWidth;
      if (!w) return;
      if (cv.width !== Math.round(w * dpr)) {
        cv.width = Math.round(w * dpr);
        cv.height = Math.round(w * dpr);
      }
      const g = cv.getContext('2d');
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, w, w);
      const cell = w / SIZE;
      const now = performance.now();
      let moving = false;
      for (let r = 0; r < SIZE; r++) {
        const t = known?.[r] ? Math.min(1, (now - at.current[r]) / 450) : 0;
        if (known?.[r] && t < 1) moving = true;
        for (let c = 0; c < SIZE; c++) {
          const cx = (c + 0.5) * cell, cy = (r + 0.5) * cell;
          if (t < 1) {
            g.fillStyle = 'rgba(255,255,255,0.07)';
            g.beginPath();
            g.arc(cx, cy, cell * 0.12, 0, Math.PI * 2);
            g.fill();
          }
          if (t > 0) {
            const v = px[r * SIZE + c];
            const b = (v & 15) / 15;
            const [cr, cg, cb] = colour((v >> 4) / 15);
            g.fillStyle = `rgba(${cr},${cg},${cb},${(0.18 + 0.82 * b) * t})`;
            g.beginPath();
            g.arc(cx, cy, cell * (0.1 + 0.34 * b), 0, Math.PI * 2);
            g.fill();
          }
        }
      }
      if (moving) raf = requestAnimationFrame(paint);
    };
    // Rows that arrive together, from transactions that landed at once, are revealed one after another.
    const now = performance.now();
    if (!known) at.current.fill(0);
    let k = 0;
    for (let r = 0; r < SIZE; r++) if (known?.[r] && !at.current[r]) at.current[r] = instant && first.current ? now - 1000 : now + 55 * k++;
    first.current = false;
    paint();
    const ro = new ResizeObserver(paint);
    ro.observe(cv);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, [px, known, instant]);
  return <canvas ref={ref} className={`art-canvas ${className}`} aria-hidden="true" />;
}

// ---- song ----

// The notes sung so far, each with its start step, length in steps and place in the pitch range.
function notesOf(art, song) {
  const vocab = art.art.song.vocab;
  const notes = [];
  let pos = 0;
  for (const c of song.notes) {
    const ch = vocab[c];
    if (ch === '-') {
      if (notes.length) notes[notes.length - 1].len++;
    } else notes.push({ pos, len: 1, k: ch.charCodeAt(0) - 65 });
    pos++;
  }
  return notes;
}

// The song as a signal on a grid of its own scale: each note a level step at its pitch, a line through the melody
// and a soft fill beneath it, coloured along the song. The key note's lines are brighter and its fifth's a little.
// Every song shares one pitch window, so the grid stays still while notes arrive. A leap wider than a fifth breaks
// the line and gets a faint dotted link instead, so a melody that jumps between registers stays readable.
// While Omen sings, a cursor marks where the next note goes. While it plays, what has sounded is lit, what is to
// come is dim, and the note sounding is white.
function Signal({ art, song, at, tall, live }) {
  const box = useRef(null);
  const [size, setSize] = useState({ w: 640, h: tall ? 160 : 64 });
  useLayoutEffect(() => {
    const el = box.current;
    const fit = () => setSize((o) => (o.w === el.clientWidth && o.h === el.clientHeight ? o : { w: el.clientWidth || o.w, h: el.clientHeight || o.h }));
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const id = 's' + useId().replace(/[^a-zA-Z0-9]/g, '');
  const steps = art.art.sng.steps;
  const notes = notesOf(art, song);
  const { w, h } = size;
  const [T, R, B, L] = tall ? [22, 6, 10, 6] : [6, 4, 6, 4];
  const x = (p) => L + (p / steps) * (w - L - R);
  const y = (k) => T + ((RANGE + 0.5 - k) / (RANGE + 1)) * (h - T - B);
  const known = song.sung > 0;
  const scale = SCALES[art.art.sng.labels[song.mode]] || SCALES.MAJOR;

  const grid = [];
  for (let k = 0; k <= RANGE; k++) {
    const d = (((k - HOME) % 12) + 12) % 12;
    if (known ? !scale.includes(d) : d % 4 !== 0) continue;
    const c = !known ? 'rgba(255,255,255,.04)' : d === 0 ? 'rgba(120,166,255,.34)' : d === 7 ? 'rgba(120,166,255,.14)' : 'rgba(255,255,255,.045)';
    grid.push(<line key={'k' + k} x1={L} x2={w - R} y1={y(k)} y2={y(k)} stroke={c} />);
  }
  for (let b = 0; b <= 8; b++) {
    const xb = x((b * steps) / 8);
    grid.push(<line key={'b' + b} x1={xb} x2={xb} y1={T - (tall ? 6 : 0)} y2={h - B} stroke="rgba(255,255,255,.075)" />);
    if (tall && b < 8) grid.push(<text key={'n' + b} x={xb + 4} y={T - 9} className="art-signal-bar">{b + 1}</text>);
    if (tall && b < 8) for (let q = 2; q < 8; q += 2) grid.push(<line key={'q' + b + q} x1={x((b * steps) / 8 + (q * steps) / 64)} x2={x((b * steps) / 8 + (q * steps) / 64)} y1={h - B - 3} y2={h - B} stroke="rgba(255,255,255,.16)" />);
  }

  const pts = notes.map((n, i) => ({ i, k: n.k, x0: x(n.pos), x1: x(n.pos + n.len), y: y(n.k), c: `rgb(${colour(n.pos / steps).join(',')})`, jump: i > 0 && Math.abs(n.k - notes[i - 1].k) > 7 }));
  let line = '', fill = '', run = [];
  const flush = () => {
    if (run.length > 1) fill += `M${run[0].x0},${h - B}` + run.map((p) => `L${p.x0},${p.y}L${p.x1},${p.y}`).join('') + `L${run[run.length - 1].x1},${h - B}Z`;
    run = [];
  };
  pts.forEach((p, i) => {
    line += (i === 0 || p.jump ? `M${p.x0},${p.y}` : `L${p.x0},${p.y}`) + `L${p.x1},${p.y}`;
    if (p.jump) flush();
    run.push(p);
  });
  flush();
  const body = (
    <>
      {pts.filter((p) => p.jump).map((p) => <line key={'j' + p.i} x1={p.x0} x2={p.x0} y1={pts[p.i - 1].y} y2={p.y} stroke={p.c} strokeOpacity=".22" strokeDasharray="2 3" />)}
      <path d={fill} fill={`url(#${id}f)`} />
      <path d={line} fill="none" stroke={`url(#${id}g)`} strokeWidth="1.8" strokeLinejoin="round" />
      {pts.map((p) => (p.i === at ? null : <circle key={'d' + p.i} cx={p.x0} cy={p.y} r="1.7" fill={p.c} />))}
    </>
  );
  const playing = at >= 0 && pts[at];
  const xp = playing ? x(notes[at].pos + notes[at].len / 2) : 0;
  const cursor = live && known && !playing ? x(song.sung) : null;
  return (
    <svg ref={box} className={`art-roll ${tall ? 'is-tall' : ''}`} viewBox={`0 0 ${w} ${h}`} aria-hidden="true">
      <defs>
        <linearGradient id={id + 'g'} x1={L} x2={w - R} y1="0" y2="0" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor={`rgb(${colour(0).join(',')})`} />
          <stop offset=".5" stopColor={`rgb(${colour(0.5).join(',')})`} />
          <stop offset="1" stopColor={`rgb(${colour(1).join(',')})`} />
        </linearGradient>
        <linearGradient id={id + 'f'} x1="0" x2="0" y1={T} y2={h - B} gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#5a7dff" stopOpacity=".2" />
          <stop offset="1" stopColor="#5a7dff" stopOpacity="0" />
        </linearGradient>
        <linearGradient id={id + 't'} x1="0" x2="1">
          <stop offset="0" stopColor="#78a6ff" stopOpacity="0" />
          <stop offset="1" stopColor="#78a6ff" stopOpacity=".16" />
        </linearGradient>
        {playing && (
          <>
            <clipPath id={id + 'a'}><rect x="0" y="0" width={xp} height={h} /></clipPath>
            <clipPath id={id + 'b'}><rect x={xp} y="0" width={w} height={h} /></clipPath>
          </>
        )}
      </defs>
      {grid}
      {cursor !== null && <line className="art-signal-cursor" x1={cursor} x2={cursor} y1={T} y2={h - B} />}
      {playing ? (
        <>
          <rect x={xp - 36} y={T} width="36" height={Math.max(0, h - T - B)} fill={`url(#${id}t)`} />
          <line x1={xp} x2={xp} y1={T - 2} y2={h - B + 2} stroke="rgba(255,255,255,.55)" />
          <g clipPath={`url(#${id}a)`}>{body}</g>
          <g clipPath={`url(#${id}b)`} opacity=".3">{body}</g>
          <line x1={pts[at].x0 + 1} x2={pts[at].x1 - 1} y1={pts[at].y} y2={pts[at].y} stroke="#fff" strokeWidth="2.6" strokeLinecap="round" />
          <circle cx={pts[at].x0} cy={pts[at].y} r="9" fill="rgba(160,196,255,.16)" />
          <circle cx={pts[at].x0} cy={pts[at].y} r="3.2" fill="#fff" />
        </>
      ) : (
        body
      )}
    </svg>
  );
}

// The song in a square: its eight bars stacked as eight rows, high notes a little higher within their row.
// A note held past the end of a bar carries on at the start of the next row.
function Bars({ art, song, at }) {
  const steps = art.art.sng.steps;
  const per = 8, rows = Math.ceil(steps / per);
  const S = 160, rowH = S / rows, cellW = S / per;
  const notes = notesOf(art, song);
  const parts = [];
  notes.forEach((n, i) => {
    let p = n.pos, left = n.len;
    while (left > 0) {
      const row = Math.floor(p / per), col = p % per, len = Math.min(left, per - col);
      parts.push({ i, row, col, len, k: n.k, pos: p });
      p += len;
      left -= len;
    }
  });
  return (
    <svg className="art-bars" viewBox={`0 0 ${S} ${S}`} aria-hidden="true">
      {parts.map((b, j) => {
        const on = at === b.i;
        const [r, g, bl] = colour(b.pos / steps);
        const y = b.row * rowH + rowH / 2 - (b.k / RANGE - 0.5) * rowH * 0.8;
        const op = on ? 1 : at >= 0 ? (b.i < at ? 0.55 : 0.22) : 0.85;
        return <rect key={j} x={b.col * cellW + 1.5} y={y - 2.5} width={b.len * cellW - 3} height="5" rx="2.5" fill={on ? '#fff' : `rgb(${r},${g},${bl})`} opacity={op} className={on ? 'on' : undefined} style={{ animationDelay: `${(b.pos % 8) * 60}ms` }} />;
      })}
    </svg>
  );
}

// ---- the art screen ----

const fmt = (n) => Number(n).toLocaleString('en-US');

// Minting a finished piece to the visitor's wallet. Only the browser that asked holds the claim key, so the button
// shows for its own art only, once the reply has closed and the art is kept in the gallery. Without a wallet it
// opens the picker first.
function useMint(cfg, ex, ready) {
  const { account } = useWallet();
  const [state, setState] = useState({ step: 'idle' });
  const index = ex?.index;
  useEffect(() => {
    const done = cfg && index != null ? mintedFor(cfg.mind, index) : null;
    setState(done ? { step: 'done', ...done } : { step: 'idle' });
  }, [cfg, index]);
  const able = ready && cfg && index != null && canMint(cfg, index);
  const go = async () => {
    try {
      setState({ step: 'connect' });
      const acc = account || (await pickWallet());
      if (!acc) return setState({ step: 'idle' });
      setState({ step: 'minting' });
      const v = await mint(cfg, index, acc.address);
      setState({ step: 'done', ...v });
    } catch (e) {
      setState({ step: 'error', error: e.message });
    }
  };
  return { ...state, able, go, account };
}

function MintButton({ m }) {
  if (!m.able || m.step === 'done') return null;
  const busy = m.step === 'connect' || m.step === 'minting';
  return (
    <button type="button" className="art-play is-big is-mint" onClick={m.go} disabled={busy}>
      {m.step === 'minting' ? 'Minting' : m.step === 'connect' ? 'Connecting' : 'Mint'}
    </button>
  );
}

// What the row says about minting: an offer, the result or what went wrong.
function MintNote({ cfg, m }) {
  if (m.step === 'done')
    return (
      <span className="art-view-status is-minted">
        Minted as{' '}
        <a className="link" href={explorer(cfg, 'address', m.piece)} target="_blank" rel="noreferrer">
          {m.name}
        </a>
      </span>
    );
  if (m.step === 'error') return <span className="art-view-status bad">{m.error}</span>;
  if (!m.able) return null;
  if (m.step === 'minting') return <span className="art-view-status">Adding it to Omen's collection</span>;
  return <span className="art-view-status">Keep it as an NFT</span>;
}

// The back of a finished picture: its name and how the chain made it, with the browser's check of the answer.
function PictureBack({ cfg, check, ex, a, minted }) {
  const r = ex.reply;
  const link = (kind, id, text) => (cfg ? <a className="link" href={explorer(cfg, kind, id)} target="_blank" rel="noreferrer">{text}</a> : text);
  const verdict = !check || check.status === 'running' ? 'Checking' : check.status === 'error' ? 'Unavailable' : check.match ? 'Matches the weights' : 'Does not match';
  return (
    <CardBack
      title="Picture on chain"
      rows={[
        ['Name', a.picName || 'Unnamed'],
        ['Drawn', `${SIZE} by ${SIZE} dots in ${SIZE / 8} transactions`],
        ...(a.sings ? [['Song', a.songName || 'Unnamed']] : []),
        ['Reply', r ? <>#{fmt(r.index + 1)} in slot {link('block', r.slot, fmt(r.slot))}</> : null],
        ['Evidence', check?.sig ? link('tx', check.sig, short(check.sig, 6)) : null],
        ['Recomputed here', verdict],
        ['Minted as', minted ? link('address', minted.piece, minted.name) : null],
      ]}
    />
  );
}

// Moves a box between another box's rectangle and where it sits now, by transform only.
function flip(el, from, reverse) {
  const to = el.getBoundingClientRect();
  const s = from.width / to.width;
  const dx = from.left + from.width / 2 - (to.left + to.width / 2);
  const dy = from.top + from.height / 2 - (to.top + to.height / 2);
  const away = `translate(${dx}px, ${dy}px) scale(${s})`;
  const frames = [{ transform: away }, { transform: 'none' }];
  const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  return el.animate(reverse ? frames.reverse() : frames, { duration: still ? 1 : reverse ? 380 : 560, easing: EASE, fill: 'both' });
}

// The answer's picture or song on its own screen. It grows out of the small one in the answer and folds back into it.
function View({ cfg, check, ex, said, art, a, px, known, status, complete, live, playing, at, toggle, thumb, onClose }) {
  const m = useMint(cfg, ex, complete && !live);
  const root = useRef(null), veil = useRef(null), asked = useRef(null), sheet = useRef(null), main = useRef(null), close = useRef(null), sphere = useRef(null), perch = useRef(null);
  const leaving = useRef(false);
  // What grows out of the small preview: the picture or square score showing at this size, or the melody's card.
  const card = () => main.current.querySelector('.flip-card') || [...main.current.querySelectorAll('.art-canvas')].find((e) => e.offsetWidth) || main.current;
  useLayoutEffect(() => {
    // Omen's sphere comes along, small above the picture or melody, and pulses as letters, rows and notes land.
    // It is drawn smaller than its space so a pulse can bloom without touching the picture.
    orb.borrow(sphere.current, () => perch.current.getBoundingClientRect(), 0.78);
    orb.flash();
    const from = thumb.current?.getBoundingClientRect();
    if (from && main.current) flip(card(), from, false);
    // The blur and the words fade in. The sphere and the picture stay solid and travel from the answer to their places.
    veil.current.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 320, easing: 'ease-out', fill: 'both' });
    asked.current.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 420, delay: 80, easing: 'ease-out', fill: 'both' });
    sheet.current.animate([{ opacity: 0, transform: 'translateY(18px)' }, { opacity: 1, transform: 'none' }], { duration: 520, delay: 80, easing: EASE, fill: 'both' });
    close.current?.focus({ preventScroll: true });
    return () => orb.giveBack();
  }, [thumb]);
  const leave = () => {
    if (leaving.current) return;
    leaving.current = true;
    // The sphere flies home above the fading blur and is handed back when the screen closes.
    orb.homeward();
    const from = thumb.current?.getBoundingClientRect();
    const done = [veil.current.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 380, easing: 'ease-in', fill: 'both' }).finished];
    asked.current.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 200, easing: 'ease-in', fill: 'both' });
    sheet.current.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 200, easing: 'ease-in', fill: 'both' });
    if (from && main.current) done.push(flip(card(), from, true).finished);
    Promise.all(done).then(onClose, onClose);
    thumb.current?.focus({ preventScroll: true });
  };
  useEffect(() => {
    const k = (e) => e.key === 'Escape' && leave();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  });
  const kind = a.draws && a.sings ? 'picture and song' : a.draws ? 'picture' : 'song';
  return createPortal(
    <div className={`art-view ${a.draws ? 'is-picture' : 'is-song'}${a.draws && a.sings ? ' is-both' : ''}`} ref={root} role="dialog" aria-modal="true" aria-label={`Omen's ${kind}`} onClick={(e) => e.target === e.currentTarget && leave()}>
      <div className="art-veil" ref={veil} />
      <div className="art-orb" ref={sphere} />
      <div className="art-sheet-wrap">
        <p className="art-view-asked" ref={asked}>{ex.query}</p>
        <div className="art-view-orb" ref={perch} />
        <div className="art-main" ref={main}>
          {a.draws && complete ? (
            <FlipCard
              label={`Turn over ${a.picName || 'the picture'}`}
              backLabel="Show the picture"
              front={<Dots px={px} known={known} instant />}
              back={<PictureBack cfg={cfg} check={check} ex={ex} a={a} minted={m.step === 'done' ? m : null} />}
            />
          ) : a.draws ? (
            <Dots px={px} known={known} instant />
          ) : (
            <>
              <Signal art={art} song={a} at={playing ? at : -1} live={!complete} tall />
              <span className="art-canvas art-mini art-score">
                <Bars art={art} song={a} at={playing ? at : -1} />
              </span>
            </>
          )}
        </div>
        <div className="art-sheet" ref={sheet}>
          {/* The names Omen gave its art, once it has made it. The lines are there from the start, so nothing moves. */}
          <div className={`art-view-names ${a.draws && a.sings ? 'is-two' : ''}`}>
            {a.draws && <p className={`art-view-name ${a.picName ? 'in' : ''}`}>{a.picName}</p>}
            {a.sings && <p className={`art-view-name ${a.draws ? 'is-second' : ''} ${a.songName ? 'in' : ''}`}>{a.songName}</p>}
          </div>
          {a.draws && a.sings && (
            <div className="art-sheet-roll">
              <Signal art={art} song={a} at={playing ? at : -1} live={!complete} />
            </div>
          )}
          <p className="art-view-said">{said}</p>
          <div className="art-view-row">
            {a.sings && complete ? (
              <button type="button" className="art-play is-big" onClick={toggle} aria-pressed={playing}>
                {playing ? 'Stop' : 'Play song'}
              </button>
            ) : !complete || status ? (
              <span className="art-view-status">{status}</span>
            ) : null}
            <MintButton m={m} />
            <span className="art-view-key">{a.sings && complete && status ? <span className="art-view-status">{status}</span> : <MintNote cfg={cfg} m={m} />}</span>
            <button type="button" className="art-play is-big is-quiet" ref={close} onClick={leave}>
              Close
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}

// The art of an answer that asked for it: a small picture or melody beside the text, and its own screen.
export default function ArtPanel({ cfg, check, art, ex, show, live, said }) {
  const a = ex?.reply?.art;
  const sng = art?.art?.sng;
  const [playing, setPlaying] = useState(false);
  const [at, setAt] = useState(-1);
  const [open, setOpen] = useState(false);
  const stop = useRef(null);
  const thumb = useRef(null);
  const opened = useRef(null), played = useRef(null);

  // What is known of the picture: rows from the reply account, and rows the live feed has already shown.
  const { px, known } = useMemo(() => {
    if (!a?.draws) return { px: null, known: null };
    const p = new Uint8Array(SIZE * SIZE);
    const k = new Uint8Array(SIZE);
    for (let r = 0; r < a.rows; r++) { p.set(a.px.subarray(r * SIZE, (r + 1) * SIZE), r * SIZE); k[r] = 1; }
    for (const [r, row] of show.draw) { p.set(row.subarray(0, SIZE), r * SIZE); k[r] = 1; }
    return { px: p, known: k };
  }, [a, show.draw]);

  const complete = !!(a && sng && (a.draws ? a.rows >= SIZE : true) && (a.sings ? a.sung === sng.steps : true));
  const tune = useMemo(() => (a?.sings && complete ? melody(art.art, a.notes, a.tonic) : null), [a, complete, art]);
  const halt = () => {
    stop.current?.();
    stop.current = null;
    setPlaying(false);
    setAt(-1);
  };
  const toggle = () => {
    if (playing) return halt();
    setPlaying(true);
    stop.current = play(tune, setAt, halt);
  };
  useEffect(() => () => stop.current?.(), []);
  // A new answer stops the old song and closes its screen.
  useEffect(() => {
    halt();
    setOpen(false);
  }, [ex?.startedAt]);
  // A live answer that will draw or sing moves onto its own screen as soon as the reply shows it, so the text is
  // written there and the picture fills in row by row in full view.
  useEffect(() => {
    if (live && a && sng && opened.current !== ex.startedAt) {
      opened.current = ex.startedAt;
      setOpen(true);
    }
  }, [live, a, sng, ex?.startedAt]);
  // A song that was just sung plays once by itself, if the page may make sound.
  useEffect(() => {
    if (tune && open && canPlay() && played.current !== ex.startedAt && opened.current === ex.startedAt) {
      played.current = ex.startedAt;
      setPlaying(true);
      stop.current = play(tune, setAt, halt);
    }
  }, [tune, open, ex?.startedAt]);

  if (!a || !sng) return null;
  // Omen draws and sings first, names what it made, then writes about it.
  const status = !complete
    ? show.stage === 'singing' || (a.sings && !a.draws) ? `Singing note ${a.sung} of ${sng.steps}` : `Drawing row ${Math.min(SIZE, Math.max(a.rows, show.draw.size))} of ${SIZE}`
    : live ? 'Writing' : '';
  const short = !complete ? (a.draws && a.rows < SIZE ? 'Drawing' : 'Singing') : '';
  return (
    <div className={`art is-on ${complete && !live ? 'is-ready' : ''}`}>
      <button type="button" className={`art-thumb ${a.draws ? '' : 'is-song'}`} ref={thumb} onClick={() => setOpen(true)} aria-label={(a.draws ? a.picName : a.songName) || (a.draws ? 'Open the picture' : 'Open the song')} title={(a.draws ? a.picName : a.songName) || undefined} key={ex.startedAt}>
        {a.draws ? <Dots px={px} known={known} /> : <span className="art-canvas art-mini"><Bars art={art} song={a} at={playing ? at : -1} /></span>}
      </button>
      <div className="art-row">
        {a.sings && complete ? (
          <button type="button" className="art-play" onClick={toggle} aria-pressed={playing}>
            {playing ? 'Stop' : 'Play song'}
          </button>
        ) : complete ? (
          <button type="button" className="art-play" onClick={() => setOpen(true)}>
            Open
          </button>
        ) : (
          <span className="art-state">{short}</span>
        )}
      </div>
      {open && (
        <View cfg={cfg} check={check} ex={ex} said={said} art={art} a={a} px={px} known={known} status={status} complete={complete} live={live} playing={playing} at={at} toggle={toggle} thumb={thumb} onClose={() => setOpen(false)} />
      )}
    </div>
  );
}
