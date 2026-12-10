import React, { useEffect, useState } from 'react';
import { GRID_SIZE } from '../../playcanvas/AppManager';
import {
  firstSectionStyle,
  sectionStyle,
  sectionLabelStyle,
  hintStyle,
  rowStyle,
  chipStyle,
  dangerButtonStyle,
  numberInputStyle,
  BLUE,
  BORDER,
  SURFACE,
  TEXT,
  MUTED
} from './panelStyles';

/**
 * TransformPanel ("Things" tab of SidePanel, when something is selected)
 * Controlled UI for the selected object's name, size, rotation and position,
 * plus "Save to My things", which keeps it (at this size and turn) as a card
 * in the left panel to reuse in any world.
 * "All things" goes back to the list (SceneListPanel) by deselecting.
 * Junior mode: large slider thumbs and plain words, everything the child
 * needs and nothing more. Values flow down from App state; every change
 * calls back up so the engine remains the single source of truth.
 */
export function TransformPanel({
  selection,
  onRename,
  onBack,
  onPositionChange,
  onRotationChange,
  onScaleLevelChange,
  onDropToGround,
  onFocus,
  onDelete,
  onSaveToLibrary,
  onMakeItMove
}) {
  if (!selection) {
    return (
      <div style={firstSectionStyle}>
        <span style={sectionLabelStyle}>Nothing selected</span>
        <p style={{ ...hintStyle, marginTop: 0 }}>Click an object to move, turn or resize it.</p>
        <ul style={tipListStyle}>
          <li><strong>Drag</strong> an object to move it</li>
          <li><strong>Right-drag</strong> an object to turn it</li>
          <li><strong>Drag</strong> empty space to look around</li>
          <li><strong>Scroll</strong> to zoom (Shift for faster)</li>
        </ul>
      </div>
    );
  }

  const [x, y, z] = selection.position;
  const [rx, ry, rz] = selection.rotation;

  const handleAxis = (axis, value) => {
    const next = [...selection.position];
    next[axis] = Number(value);
    onPositionChange(next);
  };

  const handleRotAxis = (axis, value) => {
    const next = [...selection.rotation];
    next[axis] = Number(value);
    onRotationChange(next);
  };

  return (
    <div>
      <style>{sliderCss}</style>

      {/* ---- Which thing, and its name ---- */}
      <div style={firstSectionStyle}>
        <button style={backButtonStyle} onClick={onBack}>
          ← All things
        </button>
        <NameField key={selection.id} name={selection.name} type={selection.type} onRename={onRename} />
      </div>

      {/* ---- Size ---- */}
      <div style={sectionStyle}>
        <div style={{ ...rowStyle, justifyContent: 'space-between', marginBottom: '8px' }}>
          <span style={{ ...sectionLabelStyle, margin: 0 }}>Size</span>
          <span style={{ fontSize: '12px', color: MUTED }}>
            {formatFactor(selection.scaleFactor)} ·{' '}
            <button style={linkButtonStyle} onClick={() => onScaleLevelChange(0)}>
              reset
            </button>
          </span>
        </div>
        <div style={{ ...rowStyle, gap: '8px' }}>
          <button
            style={stepButtonStyle}
            aria-label="Smaller"
            onClick={() => onScaleLevelChange(selection.scaleLevel - 5)}
          >
            −
          </button>
          <input
            className="jr-slider"
            type="range"
            min="-100"
            max="100"
            step="1"
            value={selection.scaleLevel}
            onChange={(e) => onScaleLevelChange(Number(e.target.value))}
            aria-label="Size"
            style={{ flex: 1 }}
          />
          <button
            style={stepButtonStyle}
            aria-label="Bigger"
            onClick={() => onScaleLevelChange(selection.scaleLevel + 5)}
          >
            +
          </button>
        </div>
      </div>

      {/* ---- Rotation ---- */}
      <div style={sectionStyle}>
        <span style={sectionLabelStyle}>Turn</span>
        <AxisSlider axis="X" color="#EF4444" value={rx} min={0} max={360} step={1} suffix="°" onChange={(v) => handleRotAxis(0, v)} />
        <AxisSlider axis="Y" color="#22C55E" value={ry} min={0} max={360} step={1} suffix="°" onChange={(v) => handleRotAxis(1, v)} />
        <AxisSlider axis="Z" color="#3B82F6" value={rz} min={0} max={360} step={1} suffix="°" onChange={(v) => handleRotAxis(2, v)} />
        <div style={{ ...rowStyle, marginTop: '4px' }}>
          <button style={chipStyle} onClick={() => handleRotAxis(1, (ry + 90) % 360)}>
            ↻ Turn 90°
          </button>
          <button style={chipStyle} onClick={() => onRotationChange([0, 0, 0])}>
            ↺ Straighten
          </button>
        </div>
      </div>

      {/* ---- Position ---- */}
      {/* X/Z step in whole grid cells (see GRID_SIZE in AppManager.js) —
          the engine snaps to the grid regardless, so showing finer
          precision here would just be misleading. Y stays free/continuous:
          height isn't part of the grid. */}
      <div style={sectionStyle}>
        <span style={sectionLabelStyle}>Position</span>
        <AxisSlider axis="X" color="#EF4444" value={x} min={-25} max={25} step={GRID_SIZE} onChange={(v) => handleAxis(0, v)} />
        <AxisSlider axis="Y" color="#22C55E" value={y} min={0} max={20} step={0.1} onChange={(v) => handleAxis(1, v)} />
        <AxisSlider axis="Z" color="#3B82F6" value={z} min={-25} max={25} step={GRID_SIZE} onChange={(v) => handleAxis(2, v)} />
        <div style={{ ...rowStyle, marginTop: '4px' }}>
          <button style={chipStyle} onClick={() => onPositionChange([0, y, 0])}>
            Centre
          </button>
          <button style={chipStyle} onClick={onDropToGround}>
            On ground
          </button>
          <button style={chipStyle} onClick={onFocus}>
            Look at it
          </button>
        </div>
      </div>

      {selection.type !== 'environment' && (selection.animated || (onMakeItMove && selection.source === 'generated')) && (
        <div style={sectionStyle}>
          <span style={sectionLabelStyle}>Moving</span>
          {selection.animated ? (
            <p style={{ ...hintStyle, marginTop: 0 }}>
              🏃 This one moves. Pick it in the 🎮 Player tab and walk around to see it walk.
            </p>
          ) : (
            <MakeItMoveButton key={selection.id} onMakeItMove={onMakeItMove} />
          )}
        </div>
      )}

      {onSaveToLibrary && (
        <div style={sectionStyle}>
          <SaveToLibraryButton key={selection.id} type={selection.type} onSave={onSaveToLibrary} />
        </div>
      )}

      <div style={{ ...sectionStyle, paddingBottom: 0 }}>
        <button style={dangerButtonStyle} onClick={onDelete}>
          🗑️ Remove object
        </button>
      </div>
    </div>
  );
}

/**
 * "Make it move": asks the server to rig this AI-made model and shows each
 * stage ("Adding bones", "Teaching it to move") while it works. When it's
 * done, App swaps in the moving version, which reselects it, so this button
 * disappears and the "This one moves" note shows instead.
 */
function MakeItMoveButton({ onMakeItMove }) {
  const [state, setState] = useState({ status: 'idle', message: '' }); // idle | working | error

  const handleClick = async () => {
    setState({ status: 'working', message: 'Starting…' });
    try {
      await onMakeItMove((job) => {
        if (job?.stage) setState({ status: 'working', message: `${job.stage}… ${job.progress ?? 0}%` });
      });
    } catch (err) {
      setState({ status: 'error', message: err.message || 'It could not learn to move.' });
    }
  };

  return (
    <>
      <button style={moveButtonStyle} onClick={handleClick} disabled={state.status === 'working'}>
        {state.status === 'working' ? '⏳ Working on it' : '🦴 Make it move'}
      </button>
      <p style={{ ...hintStyle, color: state.status === 'error' ? '#B91C1C' : MUTED }}>
        {state.message || 'Gives characters and animals bones, so they can stand, walk and run. Takes about a minute.'}
      </p>
    </>
  );
}

/**
 * "Save to My things". Shows saving / saved / the error in place, so the
 * child sees what happened without a pop-up. Keyed on the selected id, so
 * picking another thing resets it.
 */
function SaveToLibraryButton({ type, onSave }) {
  const [state, setState] = useState({ status: 'idle', message: '' }); // idle | saving | saved | error

  const handleClick = async () => {
    setState({ status: 'saving', message: '' });
    try {
      const item = await onSave();
      setState({ status: 'saved', message: `"${item?.name}" is in My things, on the left.` });
    } catch (err) {
      setState({ status: 'error', message: err.message || 'It could not be saved.' });
    }
  };

  const label = {
    idle: '⭐ Save to My things',
    saving: '⏳ Saving…',
    saved: '✅ Saved! Save again',
    error: '⭐ Try saving again'
  }[state.status];

  return (
    <>
      <button style={saveButtonStyle} onClick={handleClick} disabled={state.status === 'saving'}>
        {label}
      </button>
      <p style={{ ...hintStyle, color: state.status === 'error' ? '#B91C1C' : MUTED }}>
        {state.message ||
          `Keeps this ${type === 'environment' ? 'place' : 'thing'} at this size and turn, so you can use it again in any world.`}
      </p>
    </>
  );
}

/**
 * Name box. Keeps its own text while typing (so spaces at the end aren't
 * trimmed away mid-word) and saves it on Enter or when you click away.
 * Keyed on the selected id, so picking another thing starts fresh.
 */
function NameField({ name, type, onRename }) {
  const [text, setText] = useState(name || '');
  useEffect(() => setText(name || ''), [name]);

  const commit = () => {
    const clean = text.replace(/\s+/g, ' ').trim();
    if (clean && clean !== name) onRename(clean);
    else setText(name || ''); // empty or unchanged: put the old name back
  };

  return (
    <label style={{ display: 'block', marginTop: '10px' }}>
      <span style={sectionLabelStyle}>{type === 'environment' ? 'Place name' : 'Name'}</span>
      <input
        type="text"
        value={text}
        maxLength={60}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur();
          if (e.key === 'Escape') {
            setText(name || '');
            e.currentTarget.blur();
          }
        }}
        style={nameInputStyle}
      />
    </label>
  );
}

function formatFactor(factor) {
  if (factor >= 1) return `${factor.toFixed(2)}× bigger`;
  return `${(1 / factor).toFixed(2)}× smaller`;
}

function AxisSlider({ axis, color, value, min, max, step, suffix = '', onChange }) {
  const wholeStep = step >= 1;
  return (
    <div style={{ ...rowStyle, gap: '8px', marginBottom: '8px' }}>
      <span style={{ ...axisBadgeStyle, background: color }} aria-hidden="true">{axis}</span>
      <input
        className="jr-slider"
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-label={`${axis} ${suffix ? 'turn' : 'position'}`}
        style={{ flex: 1, minWidth: 0 }}
      />
      <input
        type="number"
        value={Number(value).toFixed(wholeStep ? 0 : 1)}
        step={step}
        onChange={(e) => onChange(e.target.value)}
        aria-label={`${axis} value`}
        style={numberInputStyle}
      />
      <span style={{ width: '8px', fontSize: '12px', color: MUTED }}>{suffix}</span>
    </div>
  );
}

// Big round thumbs for small hands; the track itself stays slim.
const sliderCss = `
  .jr-slider { -webkit-appearance: none; appearance: none; height: 8px; border-radius: 999px; background: #E2E8F0; outline: none; }
  .jr-slider:focus-visible { outline: 2px solid ${BLUE}; outline-offset: 4px; }
  .jr-slider::-webkit-slider-thumb { -webkit-appearance: none; width: 22px; height: 22px; border-radius: 50%; background: ${BLUE}; border: 3px solid #fff; box-shadow: 0 1px 3px rgba(0,0,0,0.35); cursor: pointer; }
  .jr-slider::-moz-range-thumb { width: 22px; height: 22px; border-radius: 50%; background: ${BLUE}; border: 3px solid #fff; box-shadow: 0 1px 3px rgba(0,0,0,0.35); cursor: pointer; }
`;

const axisBadgeStyle = {
  width: '24px',
  height: '24px',
  borderRadius: '6px',
  color: '#fff',
  fontSize: '12px',
  fontWeight: 700,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  flexShrink: 0
};

const stepButtonStyle = {
  width: '34px',
  height: '34px',
  fontSize: '18px',
  fontWeight: 700,
  lineHeight: 1,
  borderRadius: '8px',
  border: `1px solid ${BORDER}`,
  background: SURFACE,
  color: TEXT,
  cursor: 'pointer',
  flexShrink: 0
};

const linkButtonStyle = {
  background: 'none',
  border: 'none',
  color: BLUE,
  fontSize: '12px',
  cursor: 'pointer',
  padding: 0
};

const backButtonStyle = {
  background: 'none',
  border: 'none',
  padding: 0,
  color: BLUE,
  fontSize: '13px',
  fontWeight: 600,
  cursor: 'pointer'
};

const nameInputStyle = {
  width: '100%',
  boxSizing: 'border-box',
  padding: '8px 10px',
  fontSize: '15px',
  fontWeight: 600,
  borderRadius: '8px',
  border: `1px solid ${BORDER}`,
  color: TEXT
};

const tipListStyle = { margin: '10px 0 0', paddingLeft: '18px', fontSize: '12px', color: MUTED, lineHeight: 1.8 };

const saveButtonStyle = {
  ...chipStyle,
  width: '100%',
  minHeight: '40px',
  border: '1px solid #FCD34D',
  background: '#FFFBEB',
  color: '#92400E'
};

const moveButtonStyle = {
  ...chipStyle,
  width: '100%',
  minHeight: '40px',
  border: '1px solid #A7F3D0',
  background: '#ECFDF5',
  color: '#065F46'
};
