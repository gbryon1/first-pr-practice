import React, { useEffect, useRef, useState } from 'react';
import { getDemo, loopTime } from '../lib/hover.js';

// Thumbnails are rendered one at a time between frames so opening a tab never freezes the UI.
const queue = [];
let pumping = false;
function schedule(fn) {
  queue.push(fn);
  if (pumping) return;
  pumping = true;
  const step = () => {
    const f = queue.shift();
    if (f) f();
    if (queue.length) setTimeout(step, 0); else pumping = false;
  };
  setTimeout(step, 0);
}

const same = (a, b) => a && b && JSON.stringify(a) === JSON.stringify(b);

/** Animated demo of `hover` on the built-in sample scene. `still` shows a static thumbnail when not active. */
export function Demo({ hover, active, still = true }) {
  const [thumb, setThumb] = useState(null);
  const canvasRef = useRef(null);

  useEffect(() => {
    if (!still) return undefined;
    let alive = true;
    schedule(() => { const d = getDemo(); if (d && alive) setThumb(d.thumbnail(hover)); });
    return () => { alive = false; };
  }, [JSON.stringify(hover), still]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!active) return undefined;
    const d = getDemo();
    const canvas = canvasRef.current;
    if (!d || !canvas) return undefined;
    const ctx = canvas.getContext('2d');
    const since = performance.now();
    const { win, still: st } = d.build(hover);
    let raf;
    const tick = (now) => {
      raf = requestAnimationFrame(tick);
      ctx.drawImage(d.render(hover, win ? loopTime(win, since, now) : st), 0, 0, canvas.width, canvas.height);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [active, JSON.stringify(hover)]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className={`demo ${active ? 'playing' : ''}`}>
      {thumb && <img src={thumb} alt="" draggable={false} />}
      {active && <canvas ref={canvasRef} width={320} height={180} />}
    </div>
  );
}

/**
 * A tile that previews itself while hovered: on the tile (optional demo animation)
 * and on the user's own footage in the main player (via actions.setHover).
 */
export default function HoverTile({ hover, actions, onClick, className = '', demo = false, still = true, disabled, children, ...rest }) {
  const [hot, setHot] = useState(false);
  const timer = useRef();

  const enter = () => {
    setHot(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => actions.setHover(hover), 120);
  };
  const leave = () => {
    setHot(false);
    clearTimeout(timer.current);
    actions.setHover((h) => (same(h, hover) ? null : h));
  };
  useEffect(() => () => clearTimeout(timer.current), []);

  return (
    <button
      type="button"
      className={className}
      disabled={disabled}
      onMouseEnter={enter}
      onMouseLeave={leave}
      onClick={(e) => { clearTimeout(timer.current); actions.setHover(null); onClick && onClick(e); }}
      {...rest}
    >
      {demo && <Demo hover={hover} active={hot && !disabled} still={still} />}
      {children}
    </button>
  );
}
