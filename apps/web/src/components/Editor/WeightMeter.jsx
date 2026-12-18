import React, { useEffect, useRef, useState } from 'react';
import { WORLD_BUDGET } from '../../playcanvas/worldWeight.js';

/**
 * WeightMeter
 * A small green / amber / red badge in the top bar saying whether the world
 * is light enough to run smoothly on a headset. Clicking it shows the three
 * things that make a world heavy, in plain words, and which things in the
 * world weigh the most. `weight` comes from AppManager.measureWorldWeight().
 */
const LABELS = {
  light: { text: 'Light', colour: '#16A34A', tip: 'This world should run smoothly in a headset.' },
  heavy: { text: 'Getting heavy', colour: '#D97706', tip: 'It may stutter in a headset. Taking out a big thing will help.' },
  tooHeavy: { text: 'Too heavy', colour: '#DC2626', tip: 'It will stutter in a headset. Take out or swap the heaviest things below.' }
};

const ROWS = [
  { key: 'triangles', label: 'Detail', unit: '', limit: WORLD_BUDGET.triangles, format: (v) => `${Math.round(v / 1000)}k` },
  { key: 'drawCalls', label: 'Separate parts', unit: '', limit: WORLD_BUDGET.drawCalls, format: (v) => String(v) },
  { key: 'textureMB', label: 'Picture memory', unit: ' MB', limit: WORLD_BUDGET.textureMB, format: (v) => String(Math.round(v)) }
];

export function WeightMeter({ weight }) {
  const [open, setOpen] = useState(false);
  const boxRef = useRef(null);

  // Close the details when clicking anywhere else.
  useEffect(() => {
    if (!open) return undefined;
    const close = (e) => { if (!boxRef.current?.contains(e.target)) setOpen(false); };
    window.addEventListener('pointerdown', close);
    return () => window.removeEventListener('pointerdown', close);
  }, [open]);

  if (!weight) return null;
  const look = LABELS[weight.level] || LABELS.light;

  return (
    <div ref={boxRef} style={{ position: 'relative' }}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        style={badgeStyle}
        aria-expanded={open}
        aria-label={`World weight for a headset: ${look.text}`}
        title="How heavy this world is for a headset"
        data-testid="weight-meter"
        data-level={weight.level}
      >
        <span style={{ ...dotStyle, background: look.colour }} aria-hidden="true" />
        Headset: {look.text}
      </button>
      {open && (
        <div style={popoverStyle} role="dialog" aria-label="World weight">
          <div style={{ fontWeight: 700, marginBottom: 2 }}>How heavy is this world?</div>
          <div style={{ color: '#4B5563', marginBottom: 10 }}>{look.tip}</div>
          {ROWS.map((row) => {
            const value = weight[row.key];
            const [ok, max] = row.limit;
            const fill = Math.min(1, value / max);
            const colour = value <= ok ? '#16A34A' : value <= max ? '#D97706' : '#DC2626';
            return (
              <div key={row.key} style={{ marginBottom: 8 }}>
                <div style={rowHeadStyle}>
                  <span>{row.label}</span>
                  <span style={{ color: '#6B7280' }}>{row.format(value)}{row.unit} of {row.format(max)}{row.unit}</span>
                </div>
                <div style={trackStyle}>
                  <div style={{ ...fillStyle, width: `${fill * 100}%`, background: colour }} />
                  <div style={{ ...okMarkStyle, left: `${(ok / max) * 100}%` }} />
                </div>
              </div>
            );
          })}
          {weight.heaviest.length > 0 && (
            <>
              <div style={{ fontWeight: 600, margin: '10px 0 4px' }}>Heaviest things</div>
              {weight.heaviest.map((h) => (
                <div key={h.id} style={rowHeadStyle}>
                  <span>{h.name}</span>
                  <span style={{ color: '#6B7280' }}>{Math.round(h.share * 100)}%</span>
                </div>
              ))}
            </>
          )}
        </div>
      )}
    </div>
  );
}

const badgeStyle = {
  display: 'flex',
  alignItems: 'center',
  gap: 6,
  padding: '6px 10px',
  borderRadius: 999,
  border: '1px solid rgba(255,255,255,0.2)',
  background: 'rgba(255,255,255,0.06)',
  color: '#E5E7EB',
  cursor: 'pointer',
  fontSize: 13,
  whiteSpace: 'nowrap'
};

const dotStyle = { width: 10, height: 10, borderRadius: '50%', display: 'inline-block' };

const popoverStyle = {
  position: 'absolute',
  top: 'calc(100% + 8px)',
  right: 0,
  width: 260,
  padding: 14,
  borderRadius: 10,
  background: '#fff',
  color: '#111827',
  boxShadow: '0 10px 30px rgba(0,0,0,0.25)',
  zIndex: 50,
  font: '13px system-ui, sans-serif'
};

const rowHeadStyle = { display: 'flex', justifyContent: 'space-between', gap: 8, marginBottom: 3 };
const trackStyle = { position: 'relative', height: 8, borderRadius: 4, background: '#E5E7EB', overflow: 'hidden' };
const fillStyle = { height: '100%', borderRadius: 4 };
const okMarkStyle = { position: 'absolute', top: 0, bottom: 0, width: 2, background: 'rgba(17,24,39,0.35)' };
