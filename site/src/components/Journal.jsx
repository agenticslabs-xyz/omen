import React, { useEffect, useMemo, useState } from 'react';
import FlipCard, { CardBack } from './FlipCard.jsx';
import { Dots } from './Art.jsx';
import { entryProof, explorer, short } from '../lib/chain.js';
import { artInput, draw, pictureName } from '../../../web/art.js';
import { journal as J } from '../../../web/omen.js';

const ALL_ROWS = new Uint8Array(32).fill(1);
const fmt = (n) => (n == null ? '' : Number(n).toLocaleString('en-US'));
const title = (s) => (s ? s[0] + s.slice(1).toLowerCase() : '');

// The picture an entry drew, rebuilt in the browser from the mind it started with, its slot and its number. It is
// only shown when the rebuilt picture carries the name the chain gave it, so a picture here is the one Omen drew.
function usePicture(art, e) {
  return useMemo(() => {
    const a = art?.art;
    if (!a || !e) return null;
    const px = draw(a.pic, artInput(e.startH, e.slot, e.number));
    return pictureName(a.names, px, a.pic.size) === e.name ? px : null;
  }, [art, e]);
}

function ago(seconds) {
  if (seconds < 90) return 'Just now';
  const m = Math.round(seconds / 60);
  if (m < 60) return `${m} minutes ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} ${h === 1 ? 'hour' : 'hours'} ago`;
  return `${Math.round(h / 24)} days ago`;
}

function span(seconds) {
  const h = Math.floor(seconds / 3600), m = Math.floor((seconds % 3600) / 60);
  return h >= 48 ? `${Math.round(h / 24)} days` : `${h ? `${h}h ` : ''}${m}m`;
}

function until(seconds) {
  if (seconds <= 60) return 'Next entry soon';
  const h = Math.floor(seconds / 3600), m = Math.floor((seconds % 3600) / 60);
  return `Next entry in ${h ? `${h}h ` : ''}${m}m`;
}

// The chain's time now, from the last read and the time since.
function useNow(j) {
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 30_000);
    return () => clearInterval(t);
  }, []);
  return j?.unix ? j.unix + Math.floor((Date.now() - j.readAt) / 1000) : Math.floor(Date.now() / 1000);
}

function Picture({ art, e, className }) {
  const px = usePicture(art, e);
  return px ? <Dots px={px} known={ALL_ROWS} instant className={className} /> : <span className={`art-canvas ${className} is-blank`} aria-hidden="true" />;
}

const when = (unix) => new Date(unix * 1000).toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
// The entry's picture as a card. Its back shows the transactions that wrote the entry and the browser's own check of them.
function EntryCard({ cfg, art, e }) {
  const [proof, setProof] = useState(null);
  const load = (over) => {
    if (!over || proof || !cfg) return;
    setProof({ loading: true });
    entryProof(cfg, e.number).then(setProof, () => setProof({ failed: true }));
  };
  const check = !proof || proof.loading ? 'Checking' : proof.failed ? 'Unavailable' : proof.match == null ? 'Not found' : proof.match ? 'Matches the weights' : 'Does not match';
  const link = (kind, id, text) => (cfg ? <a className="link" href={explorer(cfg, kind, id)} target="_blank" rel="noreferrer">{text}</a> : text);
  return (
    <FlipCard
      label={`Turn over entry ${e.number + 1}`}
      backLabel="Show the picture"
      onTurn={load}
      front={<Picture art={art} e={e} className="entry-canvas" />}
      back={
        <CardBack
          title={`Entry ${fmt(e.number + 1)} on chain`}
          rows={[
            ['Picture', e.name],
            ['Slot', link('block', e.slot, fmt(e.slot))],
            ['Written', when(e.unix)],
            ['Transactions', proof?.count ? fmt(proof.count) : 'Counting'],
            ['Evidence', proof?.evidence ? link('tx', proof.evidence, short(proof.evidence, 6)) : proof?.loading || !proof ? 'Finding' : 'Not found'],
            ['Recomputed here', check],
          ]}
          foot={proof?.address && cfg && <a className="link flip-back-link" href={explorer(cfg, 'address', proof.address)} target="_blank" rel="noreferrer">Entry account</a>}
        />
      }
    />
  );
}

export default function Journal({ cfg, j, art }) {
  const [pick, setPick] = useState(null);
  const now = useNow(j);
  const entries = j?.entries ?? [];
  const e = entries.find((x) => x.number === pick) ?? entries[0];
  // Until the first entry is read, an empty anchor keeps the Journal link in the top bar pointing somewhere.
  if (!e) return <div id="journal" />;
  // What Omen lived through since the entry before: the questions and art requests it answered, and how far its
  // hidden state moved.
  const readings = [
    ['Questions', fmt(e.questions)],
    ['Art requests', fmt(e.artAsks)],
    ['State drift', `${(e.drift / 10).toFixed(1)}%`],
    ['Since last entry', e.number === 0 ? 'First entry' : span(e.seconds)],
  ];
  const state = j.writing ? 'Writing now' : until(J.nextIn(j, now));
  return (
    <section id="journal" className="section">
      <div className="wrap">
        <div className="section-head">
          <p className="kicker reveal">Written on chain</p>
          <h2 className="reveal">Omen's Journal</h2>
          <p className="section-intro reveal">Follow along as Omen documents his existence on Solana</p>
        </div>
        <div className="section-body">
          <div className="reveal">
            <article className="entry" key={e.number}>
              <div className="entry-art">
                <EntryCard cfg={cfg} art={art} e={e} />
              </div>
              <div className="entry-body">
                <p className="entry-when">
                  <span>Entry {fmt(e.number + 1)}</span>
                  {cfg ? (
                    <a className="link" href={explorer(cfg, 'block', e.slot)} target="_blank" rel="noreferrer">
                      {ago(now - e.unix)}
                    </a>
                  ) : (
                    <span>{ago(now - e.unix)}</span>
                  )}
                </p>
                <h3 className="entry-mood">{title(e.moodName)}</h3>
                <p className="entry-name">{e.name}</p>
                <p className="entry-text">{e.text}</p>
                <dl className="entry-readings">
                  {readings.map(([k, v]) => (
                    <div key={k}>
                      <dt>{k}</dt>
                      <dd>{v}</dd>
                    </div>
                  ))}
                </dl>
              </div>
            </article>
          </div>
          <div className="entry-foot reveal">
            {entries.length > 1 && (
              <div className="entry-strip" role="list" aria-label="Earlier entries">
                {entries.map((x) => (
                  <button
                    key={x.number}
                    type="button"
                    role="listitem"
                    className={`entry-chip ${x.number === e.number ? 'on' : ''}`}
                    onClick={() => setPick(x.number)}
                    aria-pressed={x.number === e.number}
                    aria-label={`Entry ${x.number + 1}, ${title(x.moodName)}`}
                  >
                    <Picture art={art} e={x} className="entry-thumb" />
                    <span>{title(x.moodName)}</span>
                  </button>
                ))}
              </div>
            )}
            <p className={`entry-next ${j.writing ? 'is-live' : ''}`}>{state}</p>
          </div>
        </div>
      </div>
    </section>
  );
}
