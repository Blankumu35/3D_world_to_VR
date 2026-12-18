import React from 'react';
import { WeightMeter } from './WeightMeter';

/**
 * ScenePanel
 * Name the world, start a new one, save it, or open a saved one. "Save
 * world" stores it on the world server ("My worlds"); "Open world" shows
 * WorldsDialog with every saved world. App.jsx does the saving and opening;
 * this component only collects the clicks. `lastSaved` is when this world
 * was last saved; `lastAutosave` the last automatic save to this browser.
 * "View in VR" opens ViewInVRDialog (via onViewInVR). Undo and redo step
 * through the engine's history (also Ctrl+Z / Ctrl+Y, handled in App).
 * WeightMeter shows how heavy the world is for a headset.
 */
export function ScenePanel({
  title,
  onTitleChange,
  onNew,
  onSave,
  onOpen,
  onViewInVR,
  lastSaved,
  lastAutosave,
  isBusy,
  guideOpen,
  onToggleGuide,
  onShowTour,
  onUndo,
  onRedo,
  canUndo,
  canRedo,
  worldWeight
}) {
  const time = (d) => d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

  return (
    <div style={barStyle}>
      <span style={logoStyle} aria-hidden="true">🌍</span>
      <input
        type="text"
        value={title}
        maxLength={60}
        onChange={(e) => onTitleChange(e.target.value)}
        placeholder="Name your world"
        aria-label="World name"
        style={inputStyle}
      />
      <div style={groupStyle} data-tour="save">
        <button style={buttonStyle} onClick={onNew} disabled={isBusy}>
          New
        </button>
        <button style={buttonStyle} onClick={onOpen} disabled={isBusy}>
          Open
        </button>
        <button style={buttonStyle} onClick={onSave} disabled={isBusy}>
          Save
        </button>
      {onUndo && (
        <div style={{ ...groupStyle, marginLeft: 6 }}>
          <button
            style={canUndo ? iconButtonStyle : disabledIconStyle}
            onClick={onUndo}
            disabled={!canUndo}
            title="Undo (Ctrl+Z)"
            aria-label="Undo"
          >
            ↶
          </button>
          <button
            style={canRedo ? iconButtonStyle : disabledIconStyle}
            onClick={onRedo}
            disabled={!canRedo}
            title="Redo (Ctrl+Y)"
            aria-label="Redo"
          >
            ↷
          </button>
        </div>
      )}
      </div>
      {(lastSaved || lastAutosave) && (
        <span style={statusStyle} aria-live="polite">
          {lastSaved ? `Saved ${time(lastSaved)}` : `Autosaved ${time(lastAutosave)}`}
        </span>
      )}
      <div style={{ ...groupStyle, marginLeft: 'auto' }}>
        <WeightMeter weight={worldWeight} />
        {onShowTour && (
          <button style={iconButtonStyle} onClick={onShowTour} title="Show me around" aria-label="Show me around">
            ?
          </button>
        )}
        {onToggleGuide && (
          <button style={guideOpen ? activeButtonStyle : buttonStyle} onClick={onToggleGuide} aria-pressed={!!guideOpen}>
            💬 Ask the guide
          </button>
        )}
        <button style={vrButtonStyle} onClick={onViewInVR} disabled={isBusy} data-tour="vr">
          🥽 View in VR
        </button>
      </div>
    </div>
  );
}

// A full-width bar across the top of the page (see App's layout).
const barStyle = {
  height: '100%',
  boxSizing: 'border-box',
  display: 'flex',
  gap: 10,
  alignItems: 'center',
  padding: '0 14px',
  background: '#111827',
  color: '#E5E7EB',
  font: '13px system-ui, sans-serif'
};

const logoStyle = { fontSize: 20 };

const groupStyle = { display: 'flex', gap: 6, alignItems: 'center' };

const inputStyle = {
  width: 180,
  padding: '6px 10px',
  borderRadius: 6,
  border: '1px solid rgba(255,255,255,0.2)',
  background: 'rgba(255,255,255,0.08)',
  color: '#fff',
  fontSize: 14,
  fontWeight: 600
};

const buttonStyle = {
  padding: '6px 12px',
  borderRadius: 6,
  border: '1px solid rgba(255,255,255,0.2)',
  background: 'rgba(255,255,255,0.06)',
  color: '#E5E7EB',
  cursor: 'pointer',
  fontSize: 13,
  whiteSpace: 'nowrap'
};

const iconButtonStyle = { ...buttonStyle, padding: '4px 10px', fontSize: 16, lineHeight: '18px' };

const disabledIconStyle = { ...iconButtonStyle, opacity: 0.35, cursor: 'default' };

const activeButtonStyle = { ...buttonStyle, background: 'rgba(255,255,255,0.2)', color: '#fff' };

const vrButtonStyle = {
  ...buttonStyle,
  border: '1px solid #3B82F6',
  background: '#2563EB',
  color: '#fff',
  fontWeight: 600
};

const statusStyle = { color: '#9CA3AF', whiteSpace: 'nowrap', fontSize: 12 };
