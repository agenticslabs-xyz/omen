import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { orb } from './Orb.jsx';
import { melody } from '../../../web/art.js';

const SIZE = 32;
// The sphere's colours, purple through blue to cyan.
const PURPLE = [140, 92, 250], BLUE = [59, 115, 250], CYAN = [33, 212, 237];
const NOTE_NAMES = ['C', 'C sharp', 'D', 'E flat', 'E', 'F', 'F sharp', 'G', 'A flat', 'A', 'B flat', 'B'];
const EIGHTH = 0.16; // seconds, about the pace of a reel
const RANGE = 24; // the song's notes run from a fourth below the key to two octaves above that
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
function Dots({ px, known, instant }) {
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
  return <canvas ref={ref} className="art-canvas" aria-hidden="true" />;
}

// ---- song ----

// The song as a line of notes across its 64 steps, high notes higher, filling in as Omen sings. The note playing
// now is lit and a thin line marks it.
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

function Roll({ art, song, at, tall }) {
  const steps = art.art.sng.steps;
  const notes = notesOf(art, song);
  const W = 640, H = tall ? 160 : 96, pad = tall ? 12 : 8;
  return (
    <svg className={`art-roll ${tall ? 'is-tall' : ''}`} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
      {at >= 0 && notes[at] && <rect className="head" x={((notes[at].pos + notes[at].len / 2) / steps) * W - 1} y="0" width="2" height={H} />}
      {notes.map((n, i) => {
        const x = (n.pos / steps) * W;
        const w = Math.max(5, (n.len / steps) * W - 3);
        const y = H - pad - (n.k / RANGE) * (H - 2 * pad);
        const [r, g, b] = colour(n.pos / steps);
        const on = at === i;
        const op = on ? 1 : at >= 0 ? (i < at ? 0.55 : 0.22) : 0.8;
        const hgt = tall ? 10 : 8;
        // Notes come eight to a transaction. Each one fades in a little after the one before it.
        return <rect key={i} x={x} y={y - (on ? hgt : hgt / 2)} width={w} height={on ? hgt * 2 : hgt} rx={hgt / 2} fill={on ? '#fff' : `rgb(${r},${g},${b})`} opacity={op} className={on ? 'on' : undefined} style={{ animationDelay: `${(n.pos % 8) * 60}ms` }} />;
      })}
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
function View({ ex, said, art, a, px, known, status, label, complete, playing, at, toggle, thumb, onClose }) {
  const root = useRef(null), veil = useRef(null), asked = useRef(null), sheet = useRef(null), main = useRef(null), close = useRef(null), sphere = useRef(null), perch = useRef(null);
  const leaving = useRef(false);
  // What grows out of the small preview: the picture or square score showing at this size, or the melody's card.
  const card = () => [...main.current.querySelectorAll('.art-canvas')].find((e) => e.offsetWidth) || main.current;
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
          {a.draws ? (
            <Dots px={px} known={known} instant />
          ) : (
            <>
              <Roll art={art} song={a} at={playing ? at : -1} tall />
              <span className="art-canvas art-mini art-score">
                <Bars art={art} song={a} at={playing ? at : -1} />
              </span>
            </>
          )}
        </div>
        <div className="art-sheet" ref={sheet}>
          {a.draws && a.sings && (
            <div className="art-sheet-roll">
              <Roll art={art} song={a} at={playing ? at : -1} />
            </div>
          )}
          <p className="art-view-said">{said}</p>
          <div className="art-view-row">
            {a.sings && complete ? (
              <button type="button" className="art-play is-big" onClick={toggle} aria-pressed={playing}>
                {playing ? 'Stop' : 'Play song'}
              </button>
            ) : (
              <span className="art-view-status">{status}</span>
            )}
            <span className="art-view-key">{label}</span>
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
export default function ArtPanel({ art, ex, show, live, said }) {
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
  const label = a.sings && a.sung > 0 ? `${NOTE_NAMES[a.tonic % 12]} ${sng.labels[a.mode].toLowerCase()}` : '';
  const status = complete
    ? a.draws ? '32 by 32 dots' : ''
    : show.stage === 'drawing' ? `Drawing row ${Math.min(SIZE, Math.max(a.rows, show.draw.size))} of ${SIZE}`
    : show.stage === 'singing' ? `Singing note ${a.sung} of ${sng.steps}`
    : 'Writing the answer';
  const short = !complete ? (show.stage === 'drawing' ? 'Drawing' : show.stage === 'singing' ? 'Singing' : '') : '';
  return (
    <div className={`art is-on ${complete ? 'is-ready' : ''}`}>
      <button type="button" className={`art-thumb ${a.draws ? '' : 'is-song'}`} ref={thumb} onClick={() => setOpen(true)} aria-label={a.draws ? 'Open the picture' : 'Open the song'} key={ex.startedAt}>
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
        <View ex={ex} said={said} art={art} a={a} px={px} known={known} status={status} label={label} complete={complete} playing={playing} at={at} toggle={toggle} thumb={thumb} onClose={() => setOpen(false)} />
      )}
    </div>
  );
}
