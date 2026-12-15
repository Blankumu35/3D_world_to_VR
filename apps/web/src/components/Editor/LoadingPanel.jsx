import React from 'react';

/**
 * LoadingPanel
 * Over the top of the 3D view while something is loading: each model or
 * place as it downloads (with how much has arrived, when that's known), a
 * place while its floors and walls are worked out, and a character while
 * it learns to move. Items come from AppManager.setLoadingHandler, plus
 * App's own "learning to move" ones. Quick loads never show: everything
 * fades in after a moment.
 *
 * items: [{ key, name, kind, stage, progress (0..1 or null) }]
 */
const MAX_SHOWN = 3;

export function LoadingPanel({ items }) {
  if (!items?.length) return null;
  const shown = items.slice(0, MAX_SHOWN);
  const more = items.length - shown.length;
  return (
    <div style={wrapStyle} role="status" aria-live="polite" aria-label="Loading">
      <style>{KEYFRAMES}</style>
      {shown.map((item) => (
        <div key={item.key} style={rowStyle}>
          <div style={topLineStyle}>
            <span style={iconStyle} aria-hidden="true">{ICONS[item.kind] || '📦'}</span>
            <span style={nameStyle}>{item.name}</span>
            <span style={stageStyle}>
              {item.stage}
              {item.progress != null && item.progress < 1 ? ` ${Math.round(item.progress * 100)}%` : '…'}
            </span>
          </div>
          <div style={trackStyle}>
            {item.progress != null ? (
              <div style={{ ...fillStyle, width: `${Math.max(4, Math.round(item.progress * 100))}%` }} />
            ) : (
              <div style={sweepStyle} />
            )}
          </div>
        </div>
      ))}
      {more > 0 && <div style={moreStyle}>and {more} more…</div>}
    </div>
  );
}

const ICONS = { environment: '🏙️', object: '📦', rig: '🚶' };

const KEYFRAMES = `
@keyframes loading-panel-in { from { opacity: 0; transform: translate(-50%, -6px); } to { opacity: 1; transform: translate(-50%, 0); } }
@keyframes loading-panel-sweep { from { left: -35%; } to { left: 100%; } }
`;

const wrapStyle = {
  position: 'absolute',
  top: 12,
  left: '50%',
  transform: 'translate(-50%, 0)',
  width: 'min(340px, calc(100% - 24px))',
  display: 'flex',
  flexDirection: 'column',
  gap: 8,
  padding: '10px 12px',
  borderRadius: 12,
  background: 'rgba(15, 23, 42, 0.82)',
  color: '#E5E7EB',
  font: '13px system-ui, sans-serif',
  boxShadow: '0 6px 20px rgba(0,0,0,0.25)',
  pointerEvents: 'none',
  zIndex: 5,
  // Quick loads (a cached model) are over before this, so nothing flickers.
  animation: 'loading-panel-in 0.25s ease-out 0.4s both'
};
const rowStyle = { display: 'flex', flexDirection: 'column', gap: 5 };
const topLineStyle = { display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 };
const iconStyle = { flexShrink: 0 };
const nameStyle = { fontWeight: 700, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', minWidth: 0 };
const stageStyle = { marginLeft: 'auto', color: '#94A3B8', whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' };
const trackStyle = { position: 'relative', height: 5, borderRadius: 3, background: 'rgba(255,255,255,0.15)', overflow: 'hidden' };
const fillStyle = { height: '100%', borderRadius: 3, background: '#60A5FA', transition: 'width 0.2s ease-out' };
const sweepStyle = {
  position: 'absolute',
  top: 0,
  width: '35%',
  height: '100%',
  borderRadius: 3,
  background: '#60A5FA',
  animation: 'loading-panel-sweep 1.2s ease-in-out infinite'
};
const moreStyle = { color: '#94A3B8', fontSize: 12 };
