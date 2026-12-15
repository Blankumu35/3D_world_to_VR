import React, { useCallback, useEffect, useLayoutEffect, useState } from 'react';

/**
 * Tour
 * A short walk round the editor: each step lights up one part of the page
 * (found by its data-tour attribute) with a few words next to it. Next and
 * Back step through, Esc or "Skip" ends it. Started from WelcomeDialog
 * ("Show me around first") or the top bar's "?" button.
 */
const STEPS = [
  {
    target: 'library',
    title: 'Add things',
    text: 'Click a thing or a place to add it, or drag it into the world. "Make" creates a new 3D model from a few words or a picture.'
  },
  {
    target: 'view',
    title: 'Move things about',
    text: 'Drag an object to move it and right-drag to turn it. Drag empty space to look around, and scroll to zoom.'
  },
  {
    target: 'panel',
    title: 'Change things',
    text: 'Click something to resize it, turn it into a vehicle or make it move. "World" changes the sky, the weather and the time of day.'
  },
  {
    target: 'tab-player',
    title: 'Play',
    text: 'Pick a character here and walk about with W A S D. Next to a car, press E to get in and drive.'
  },
  {
    target: 'save',
    title: 'Save, and undo',
    text: 'Save keeps your world in My worlds. Made a mistake? ↶ undoes it (Ctrl+Z).'
  },
  {
    target: 'vr',
    title: 'Step inside',
    text: 'When you are ready, View in VR opens your world on a headset.'
  }
];

const PAD = 6; // space around the lit-up part
const BUBBLE_WIDTH = 300;

export function Tour({ onClose }) {
  const [index, setIndex] = useState(0);
  const [rect, setRect] = useState(null);
  const step = STEPS[index];
  const last = index === STEPS.length - 1;

  const measure = useCallback(() => {
    const el = document.querySelector(`[data-tour="${step.target}"]`);
    setRect(el ? el.getBoundingClientRect() : null);
  }, [step.target]);

  useLayoutEffect(measure, [measure]);
  useEffect(() => {
    window.addEventListener('resize', measure);
    const onKey = (e) => {
      if (e.key === 'Escape') onClose();
      else if (e.key === 'ArrowRight' || e.key === 'Enter') last ? onClose() : setIndex((i) => i + 1);
      else if (e.key === 'ArrowLeft') setIndex((i) => Math.max(0, i - 1));
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('resize', measure);
      window.removeEventListener('keydown', onKey);
    };
  }, [measure, last, onClose]);

  const spot = rect && {
    left: rect.left - PAD,
    top: rect.top - PAD,
    width: rect.width + PAD * 2,
    height: rect.height + PAD * 2
  };

  return (
    <div style={layerStyle} role="dialog" aria-modal="true" aria-label="Tour of the editor">
      {spot ? <div style={{ ...spotStyle, ...spot }} /> : <div style={dimStyle} />}
      <div style={{ ...bubbleStyle, ...placeBubble(spot) }} aria-live="polite">
        <div style={countStyle}>
          {index + 1} of {STEPS.length}
        </div>
        <h3 style={bubbleTitleStyle}>{step.title}</h3>
        <p style={bubbleTextStyle}>{step.text}</p>
        <div style={buttonRowStyle}>
          <button style={skipStyle} onClick={onClose}>
            {last ? 'Close' : 'Skip'}
          </button>
          {index > 0 && (
            <button style={backStyle} onClick={() => setIndex(index - 1)}>
              Back
            </button>
          )}
          <button style={nextStyle} onClick={() => (last ? onClose() : setIndex(index + 1))} autoFocus>
            {last ? 'Start building' : 'Next'}
          </button>
        </div>
      </div>
    </div>
  );
}

/** Puts the bubble beside the lit-up part, on whichever side has room. */
function placeBubble(spot) {
  const w = window.innerWidth;
  const h = window.innerHeight;
  const gap = 14;
  if (!spot) return { left: (w - BUBBLE_WIDTH) / 2, top: h / 3 };
  const clampTop = (t) => Math.min(Math.max(12, t), h - 220);
  const clampLeft = (l) => Math.min(Math.max(12, l), w - BUBBLE_WIDTH - 12);
  if (spot.left + spot.width + gap + BUBBLE_WIDTH < w && spot.width < w / 2) {
    return { left: spot.left + spot.width + gap, top: clampTop(spot.top + 20) };
  }
  if (spot.left - gap - BUBBLE_WIDTH > 0 && spot.width < w / 2) {
    return { left: spot.left - gap - BUBBLE_WIDTH, top: clampTop(spot.top + 20) };
  }
  if (spot.top + spot.height + gap + 200 < h) {
    return { left: clampLeft(spot.left + spot.width / 2 - BUBBLE_WIDTH / 2), top: spot.top + spot.height + gap };
  }
  return { left: clampLeft(spot.left + spot.width / 2 - BUBBLE_WIDTH / 2), top: clampTop(spot.top + spot.height / 2 - 90) };
}

const layerStyle = { position: 'fixed', inset: 0, zIndex: 70, fontFamily: 'system-ui, sans-serif' };
const dimStyle = { position: 'absolute', inset: 0, background: 'rgba(10, 12, 20, 0.55)' };
const spotStyle = {
  position: 'absolute',
  borderRadius: 10,
  boxShadow: '0 0 0 9999px rgba(10, 12, 20, 0.55)',
  outline: '2px solid #60A5FA',
  transition: 'all 0.25s ease',
  pointerEvents: 'none'
};
const bubbleStyle = {
  position: 'absolute',
  width: BUBBLE_WIDTH,
  boxSizing: 'border-box',
  padding: '14px 16px',
  background: '#FFF',
  borderRadius: 12,
  boxShadow: '0 10px 30px rgba(0,0,0,0.3)',
  color: '#334155',
  transition: 'left 0.25s ease, top 0.25s ease'
};
const countStyle = { fontSize: 11, fontWeight: 700, color: '#2563EB', textTransform: 'uppercase', letterSpacing: 0.5 };
const bubbleTitleStyle = { margin: '4px 0 6px', fontSize: 17, fontWeight: 800, color: '#0F172A' };
const bubbleTextStyle = { margin: 0, fontSize: 14, lineHeight: 1.45 };
const buttonRowStyle = { display: 'flex', gap: 8, marginTop: 14, alignItems: 'center' };
const baseButton = { padding: '7px 12px', fontSize: 13, fontWeight: 700, borderRadius: 8, cursor: 'pointer' };
const skipStyle = { ...baseButton, border: 'none', background: 'none', color: '#64748B', padding: '7px 4px', marginRight: 'auto' };
const backStyle = { ...baseButton, border: '1px solid #CBD5E1', background: '#F8FAFC', color: '#334155' };
const nextStyle = { ...baseButton, border: 'none', background: '#2563EB', color: '#FFF' };
