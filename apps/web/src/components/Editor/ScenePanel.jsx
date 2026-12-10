import React from 'react';

/**
 * ScenePanel
 * Name the world, start a new one, save it, or open a saved one. "Save
 * world" stores it on the world server ("My worlds"); "Open world" shows
 * WorldsDialog with every saved world. App.jsx does the saving and opening;
 * this component only collects the clicks. `lastSaved` is when this world
 * was last saved; `lastAutosave` the last automatic save to this browser.
 * "View in VR" opens ViewInVRDialog (via onViewInVR).
 */
export function ScenePanel({ title, onTitleChange, onNew, onSave, onOpen, onViewInVR, lastSaved, lastAutosave, isBusy }) {
  const time = (d) => d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

  return (
    <div style={panelStyle}>
      <input
        type="text"
        value={title}
        maxLength={60}
        onChange={(e) => onTitleChange(e.target.value)}
        placeholder="Name your world"
        aria-label="World name"
        style={inputStyle}
      />
      <button style={buttonStyle} onClick={onNew} disabled={isBusy}>
        New world
      </button>
      <button style={buttonStyle} onClick={onSave} disabled={isBusy}>
        Save world
      </button>
      <button style={buttonStyle} onClick={onOpen} disabled={isBusy}>
        Open world
      </button>
      <button style={vrButtonStyle} onClick={onViewInVR} disabled={isBusy}>
        🥽 View in VR
      </button>
      {(lastSaved || lastAutosave) && (
        <span style={statusStyle} aria-live="polite">
          {lastSaved ? `Saved ${time(lastSaved)}` : `Autosaved ${time(lastAutosave)}`}
        </span>
      )}
    </div>
  );
}

const panelStyle = {
  position: 'absolute',
  top: 16,
  left: '50%',
  transform: 'translateX(-50%)',
  display: 'flex',
  gap: 6,
  alignItems: 'center',
  padding: 8,
  borderRadius: 8,
  background: 'rgba(20, 20, 26, 0.82)',
  color: '#eee',
  font: '12px system-ui, sans-serif',
  zIndex: 10
};

const inputStyle = {
  width: 130,
  padding: '5px 8px',
  borderRadius: 4,
  border: '1px solid rgba(255,255,255,0.25)',
  background: 'rgba(255,255,255,0.08)',
  color: '#eee',
  fontSize: 12
};

const buttonStyle = {
  padding: '5px 10px',
  borderRadius: 4,
  border: '1px solid rgba(255,255,255,0.25)',
  background: 'rgba(255,255,255,0.08)',
  color: '#eee',
  cursor: 'pointer',
  fontSize: 12,
  whiteSpace: 'nowrap'
};

const vrButtonStyle = {
  ...buttonStyle,
  border: '1px solid #3B82F6',
  background: '#2563EB',
  color: '#fff',
  fontWeight: 600
};

const statusStyle = { marginLeft: 4, color: '#9aa4c2', whiteSpace: 'nowrap' };