import React, { useState } from 'react';
import { STARTERS } from '../../starters';

/**
 * WelcomeDialog
 * Choose how to start: one of the ready-made worlds (starters.js) or an
 * empty one. Shown the first time the editor opens (mode 'first', with a
 * "Show me around" option that starts the Tour) and by New (mode 'new',
 * which can be cancelled and warns that the world on screen is replaced).
 *
 * onPick(starter | null, { tour }) — null means an empty world.
 */
export function WelcomeDialog({ mode = 'first', hasContent = false, onPick, onCancel, isBusy }) {
  const first = mode === 'first';
  const [tour, setTour] = useState(first);
  const pick = (starter) => onPick(starter, { tour });

  return (
    <div style={backdropStyle} role="dialog" aria-modal="true" aria-labelledby="welcome-title">
      <div style={cardStyle}>
        <div style={headerStyle}>
          <div>
            <h2 id="welcome-title" style={titleStyle}>
              {first ? 'Build a world, then step inside it' : 'Start a new world'}
            </h2>
            <p style={subtitleStyle}>
              {first
                ? 'Pick a world to start from, or start with an empty one. You can change everything.'
                : hasContent
                  ? 'This replaces the world on screen. Save it first if you want to keep it.'
                  : 'Pick a world to start from, or start with an empty one.'}
            </p>
          </div>
          {onCancel && (
            <button style={closeStyle} onClick={onCancel} aria-label="Cancel">
              ✕
            </button>
          )}
        </div>

        <div style={gridStyle}>
          {STARTERS.map((s) => (
            <button key={s.id} style={starterStyle} onClick={() => pick(s)} disabled={isBusy}>
              <img src={s.image} alt="" style={imageStyle} />
              <span style={nameStyle}>{s.name}</span>
              <span style={blurbStyle}>{s.blurb}</span>
            </button>
          ))}
        </div>

        <div style={footerStyle}>
          <button style={emptyButtonStyle} onClick={() => pick(null)} disabled={isBusy}>
            Start with an empty world
          </button>
          <label style={tourLabelStyle}>
            <input type="checkbox" checked={tour} onChange={(e) => setTour(e.target.checked)} />
            Show me around first
          </label>
          {isBusy && <span style={busyStyle}>Opening…</span>}
        </div>
      </div>
    </div>
  );
}

const backdropStyle = {
  position: 'fixed',
  inset: 0,
  background: 'rgba(10, 12, 20, 0.6)',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  zIndex: 60,
  fontFamily: 'system-ui, sans-serif'
};
const cardStyle = {
  width: 'min(720px, calc(100vw - 40px))',
  maxHeight: 'calc(100vh - 60px)',
  overflowY: 'auto',
  background: '#FFF',
  borderRadius: 16,
  boxShadow: '0 16px 50px rgba(0,0,0,0.35)',
  color: '#334155'
};
const headerStyle = { display: 'flex', alignItems: 'flex-start', gap: 12, padding: '22px 24px 8px' };
const titleStyle = { fontSize: 22, fontWeight: 800, margin: 0, color: '#0F172A' };
const subtitleStyle = { fontSize: 14, color: '#64748B', margin: '6px 0 0' };
const closeStyle = { marginLeft: 'auto', border: 'none', background: 'none', fontSize: 16, cursor: 'pointer', color: '#64748B' };
const gridStyle = { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))', gap: 12, padding: '14px 24px' };
const starterStyle = {
  display: 'flex',
  flexDirection: 'column',
  gap: 4,
  padding: 0,
  paddingBottom: 10,
  border: '1px solid #E2E8F0',
  borderRadius: 12,
  background: '#F8FAFC',
  overflow: 'hidden',
  cursor: 'pointer',
  textAlign: 'left',
  color: 'inherit',
  font: 'inherit'
};
const imageStyle = { width: '100%', aspectRatio: '16 / 10', objectFit: 'cover', display: 'block', background: '#CBD5E1' };
const nameStyle = { fontSize: 15, fontWeight: 700, color: '#0F172A', padding: '4px 10px 0' };
const blurbStyle = { fontSize: 12, color: '#64748B', padding: '0 10px', lineHeight: 1.35 };
const footerStyle = { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 16, padding: '10px 24px 22px' };
const emptyButtonStyle = {
  padding: '10px 16px',
  fontSize: 14,
  fontWeight: 700,
  borderRadius: 8,
  border: '1px solid #CBD5E1',
  background: '#F8FAFC',
  color: '#334155',
  cursor: 'pointer'
};
const tourLabelStyle = { display: 'flex', alignItems: 'center', gap: 8, fontSize: 14, cursor: 'pointer', marginLeft: 'auto' };
const busyStyle = { fontSize: 13, color: '#64748B' };
