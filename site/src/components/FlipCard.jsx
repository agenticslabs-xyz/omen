import React, { useRef, useState } from 'react';
import { LuRotateCw } from 'react-icons/lu';

const still = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

// A picture as a card. It leans toward a mouse and turns over on a click, a tap, Enter or Space. Links on the back
// stay links. onTurn runs on every turn, with true when the back comes up.
export default function FlipCard({ front, back, label, backLabel, onTurn, className = '' }) {
  const card = useRef(null);
  const [over, setOver] = useState(false);
  const [turning, setTurning] = useState(false);
  const lean = (ev) => {
    if (ev.pointerType !== 'mouse' || still()) return;
    const r = card.current.getBoundingClientRect();
    const x = (ev.clientX - r.left) / r.width, y = (ev.clientY - r.top) / r.height;
    const st = card.current.style;
    st.setProperty('--rx', `${((0.5 - y) * 14).toFixed(2)}deg`);
    st.setProperty('--ry', `${((x - 0.5) * 14).toFixed(2)}deg`);
    st.setProperty('--gx', `${(x * 100).toFixed(1)}%`);
    st.setProperty('--gy', `${(y * 100).toFixed(1)}%`);
  };
  const rest = () => {
    for (const k of ['--rx', '--ry']) card.current.style.setProperty(k, '0deg');
  };
  const turn = () => {
    const next = !over;
    setOver(next);
    setTurning(true);
    setTimeout(() => setTurning(false), 700);
    onTurn?.(next);
  };
  return (
    <div
      ref={card}
      className={`flip-card ${over ? 'is-back' : ''} ${turning ? 'is-turning' : ''} ${className}`}
      role="button"
      tabIndex={0}
      aria-pressed={over}
      aria-label={over ? backLabel : label}
      onPointerMove={lean}
      onPointerLeave={rest}
      onClick={(ev) => !ev.target.closest('a') && turn()}
      onKeyDown={(ev) => (ev.key === 'Enter' || ev.key === ' ') && !ev.target.closest('a') && (ev.preventDefault(), turn())}
    >
      <div className="flip-card-in">
        <div className="flip-face">
          {front}
          <span className="flip-glare" aria-hidden="true" />
          <span className="flip-hint" aria-hidden="true">
            <LuRotateCw />
          </span>
        </div>
        <div className="flip-face flip-back" aria-hidden={!over}>
          {back}
        </div>
      </div>
    </div>
  );
}

// The rows on a card's back: a title, label and value pairs, and an optional link at the foot.
export function CardBack({ title, rows, foot }) {
  return (
    <>
      <p className="flip-back-title">{title}</p>
      <dl className="flip-back-rows">
        {rows.filter(([, v]) => v !== null && v !== undefined).map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
      {foot}
    </>
  );
}
