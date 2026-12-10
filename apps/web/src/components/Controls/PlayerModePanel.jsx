import React from 'react';
import { JUMP_HEIGHT_MIN, JUMP_HEIGHT_MAX } from '../../playcanvas/AppManager';
import {
  firstSectionStyle,
  sectionStyle,
  sectionLabelStyle,
  hintStyle,
  rowStyle,
  chipStyle,
  chipActiveStyle,
  dangerButtonStyle,
  BORDER,
  TEXT,
  MUTED
} from '../Editor/panelStyles';

const VIEW_MODES = [
  { id: 'normal', label: 'Free' },
  { id: 'third-person', label: 'Behind' },
  { id: 'first-person', label: 'Eyes' }
];

/**
 * PlayerModePanel ("Player" tab of SidePanel)
 * Lets the user pick a placed object to control (movement then drives that
 * object instead of the free-look camera — see AppManager.setActivePlayer /
 * stepCharacterMovement), choose how the camera relates to it, and step
 * back out of player mode at any time.
 */
export function PlayerModePanel({
  objects,
  playerEntityId,
  viewMode,
  onSelectPlayer,
  onExitPlayerMode,
  onChangeViewMode,
  jumpHeight,
  onJumpHeightChange
}) {
  const activeObject = objects.find((o) => o.id === playerEntityId);

  if (objects.length === 0 && !playerEntityId) {
    return (
      <div style={firstSectionStyle}>
        <span style={sectionLabelStyle}>Be a character</span>
        <p style={{ ...hintStyle, marginTop: 0 }}>
          Add an object from the library first. Then choose it here to walk around as it: W and S to walk, ← → to turn.
        </p>
      </div>
    );
  }

  return (
    <div>
      <div style={firstSectionStyle}>
        <span style={sectionLabelStyle}>Be a character</span>
        {!playerEntityId ? (
          <>
            <select
              style={selectStyle}
              value=""
              aria-label="Choose an object to control"
              onChange={(e) => {
                if (e.target.value) onSelectPlayer(e.target.value);
              }}
            >
              <option value="" disabled>
                Choose an object…
              </option>
              {objects.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </select>
            <p style={hintStyle}>Then walk with W and S (or ↑ ↓), turn with ← →.</p>
          </>
        ) : (
          <p style={{ fontSize: '14px', color: TEXT, margin: 0 }}>
            You are the <strong>{activeObject?.name || 'object'}</strong>.
          </p>
        )}
      </div>

      {playerEntityId && (
        <>
          <div style={sectionStyle}>
            <span style={sectionLabelStyle}>Camera</span>
            <div style={rowStyle}>
              {VIEW_MODES.map((mode) => (
                <button
                  key={mode.id}
                  style={mode.id === viewMode ? chipActiveStyle : chipStyle}
                  onClick={() => onChangeViewMode(mode.id)}
                >
                  {mode.label}
                </button>
              ))}
            </div>
          </div>
          {onJumpHeightChange && (
            <div style={sectionStyle}>
              <span style={sectionLabelStyle}>Jump height</span>
              <input
                type="range"
                min="0"
                max="100"
                step="1"
                value={heightToSlider(jumpHeight)}
                onChange={(e) => onJumpHeightChange(sliderToHeight(Number(e.target.value)))}
                aria-label="Jump height"
                aria-valuetext={`up to about ${formatMetres(jumpHeight)}`}
                style={{ width: '100%' }}
              />
              <div style={{ ...rowStyle, justifyContent: 'space-between', fontSize: '11px', color: MUTED }}>
                <span>Normal</span>
                <span>Really high</span>
              </div>
              <p style={hintStyle}>
                Up to about {formatMetres(jumpHeight)}. Tap <strong>Space</strong> for a small hop, hold it to jump all the way.
              </p>
            </div>
          )}
          <div style={{ ...sectionStyle, paddingBottom: 0 }}>
            <button style={dangerButtonStyle} onClick={onExitPlayerMode}>
              Stop being the {activeObject?.name || 'object'}
            </button>
          </div>
        </>
      )}
    </div>
  );
}

const selectStyle = {
  width: '100%',
  padding: '8px',
  fontSize: '13px',
  borderRadius: '8px',
  border: `1px solid ${BORDER}`,
  background: '#FFF',
  color: TEXT
};

// The slider is 0..100; heights grow by the same ratio each step, so the
// "normal" end has fine control and the top still reaches "really high".
const ratio = JUMP_HEIGHT_MAX / JUMP_HEIGHT_MIN;
function sliderToHeight(t) {
  return JUMP_HEIGHT_MIN * Math.pow(ratio, t / 100);
}
function heightToSlider(h) {
  const clamped = Math.min(JUMP_HEIGHT_MAX, Math.max(JUMP_HEIGHT_MIN, Number(h) || JUMP_HEIGHT_MIN));
  return Math.round((Math.log(clamped / JUMP_HEIGHT_MIN) / Math.log(ratio)) * 100);
}
function formatMetres(h) {
  const n = Number(h) || JUMP_HEIGHT_MIN;
  return `${n < 2 ? n.toFixed(1) : Math.round(n)} m`;
}
