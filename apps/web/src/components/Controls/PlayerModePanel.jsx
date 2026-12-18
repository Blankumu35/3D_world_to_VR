import React from 'react';
import { JUMP_HEIGHT_MIN, JUMP_HEIGHT_MAX, SPEED_RANGES, PICKUP_RANGE } from '../../playcanvas/AppManager';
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
import { POWERS } from '../../playcanvas/superpowers';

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
  onJumpHeightChange,
  driving = null,
  movement = null,
  onMovementChange,
  onGetOut,
  powers = [],
  onPowersChange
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
        ) : driving ? (
          <>
            <p style={{ fontSize: '14px', color: TEXT, margin: 0 }}>
              {DRIVING_WORDS[driving.mode]?.icon || '🚗'} The <strong>{driving.driverName}</strong>{' '}
              {DRIVING_WORDS[driving.mode]?.verb || 'is driving'} the <strong>{driving.vehicleName}</strong>.
            </p>
            <p style={hintStyle}>{DRIVING_WORDS[driving.mode]?.hint || DRIVING_WORDS.drive.hint}</p>
            <button style={{ ...chipStyle, marginTop: '6px' }} onClick={onGetOut}>
              {driving.mode === 'ride' ? 'Get off' : 'Get out'}
            </button>
          </>
        ) : (
          <>
            <p style={{ fontSize: '14px', color: TEXT, margin: 0 }}>
              You are the <strong>{activeObject?.name || 'object'}</strong>.
            </p>
            <p style={hintStyle}>Walk up to a car, horse or plane and press E to get in (or on) and go.</p>
          </>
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
          {movement && onMovementChange && (
            <SpeedSettings
              movement={movement}
              name={driving ? driving.vehicleName : activeObject?.name || 'it'}
              onChange={onMovementChange}
            />
          )}
          {onPowersChange && !driving && (
            <SuperpowerSettings powers={powers} onChange={onPowersChange} />
          )}
          {onJumpHeightChange && !driving && (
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

const DRIVING_WORDS = {
  drive: { icon: '🚗', verb: 'is driving', hint: 'W to go, S to brake and reverse, ← → to steer. Press E to get out.' },
  ride: { icon: '🐴', verb: 'is riding', hint: 'W to go, S to stop, ← → to steer, Space to jump. Press E to get off.' },
  fly: { icon: '✈️', verb: 'is flying', hint: 'W faster, S slower, ← → to turn, Space to go up, C to come down. Land, then press E to get out.' }
};

/**
 * Top speed (what tapping Shift again and again builds up to) and pick-up
 * (how quickly). Both sliders are logarithmic, so the everyday speeds get
 * as much room as Superhero and Flash.
 */
/** Toggle chips for the played character's superpowers. */
function SuperpowerSettings({ powers, onChange }) {
  const toggle = (id) => onChange(powers.includes(id) ? powers.filter((p) => p !== id) : [...powers, id]);
  const chosen = POWERS.filter((p) => powers.includes(p.id));
  return (
    <div style={sectionStyle}>
      <span style={sectionLabelStyle}>Superpowers</span>
      <div style={{ ...rowStyle, flexWrap: 'wrap' }} role="group" aria-label="Superpowers">
        {POWERS.map((p) => (
          <button
            key={p.id}
            type="button"
            style={powers.includes(p.id) ? chipActiveStyle : chipStyle}
            aria-pressed={powers.includes(p.id)}
            title={p.hint}
            onClick={() => toggle(p.id)}
          >
            {p.icon} {p.label}
          </button>
        ))}
      </div>
      <p style={hintStyle}>
        {chosen.length
          ? chosen.map((p) => p.hint).join(' ')
          : 'Pick any. They work while you play as it, and are saved with the world.'}
      </p>
    </div>
  );
}

function SpeedSettings({ movement, name, onChange }) {
  const range = SPEED_RANGES[movement.kind] || SPEED_RANGES.character;
  const toSlider = (v) => (100 * Math.log(v / range.min)) / Math.log(range.max / range.min);
  const fromSlider = (t) => range.min * Math.pow(range.max / range.min, t / 100);
  const pToSlider = (p) => (100 * Math.log(p / PICKUP_RANGE.min)) / Math.log(PICKUP_RANGE.max / PICKUP_RANGE.min);
  const pFromSlider = (t) => PICKUP_RANGE.min * Math.pow(PICKUP_RANGE.max / PICKUP_RANGE.min, t / 100);
  const kmh = Math.round(movement.topSpeed * 3.6);
  const named = range.stops.reduce((best, s) => (Math.abs(Math.log(s[1] / movement.topSpeed)) < Math.abs(Math.log(best[1] / movement.topSpeed)) ? s : best));

  return (
    <div style={sectionStyle}>
      <span style={sectionLabelStyle}>Top speed</span>
      <input
        type="range"
        min="0"
        max="100"
        step="1"
        value={Math.round(toSlider(movement.topSpeed))}
        onChange={(e) => onChange({ topSpeed: fromSlider(Number(e.target.value)) })}
        aria-label="Top speed"
        aria-valuetext={`${kmh} kilometres an hour`}
        style={{ width: '100%' }}
      />
      <div style={{ ...rowStyle, flexWrap: 'wrap', marginTop: '6px' }}>
        {range.stops.map(([label, v]) => (
          <button key={label} style={named[0] === label ? chipActiveStyle : chipStyle} onClick={() => onChange({ topSpeed: v })}>
            {label}
          </button>
        ))}
      </div>
      <p style={hintStyle}>
        Up to about <strong>{kmh.toLocaleString()} km/h</strong> ({named[0]}). Tap <strong>Shift</strong> again and again
        to make the {name} go faster and faster; stop tapping and it slows back down.
      </p>

      <span style={{ ...sectionLabelStyle, marginTop: '12px', display: 'block' }}>Pick-up</span>
      <input
        type="range"
        min="0"
        max="100"
        step="1"
        value={Math.round(pToSlider(movement.pickup))}
        onChange={(e) => onChange({ pickup: pFromSlider(Number(e.target.value)) })}
        aria-label="Pick-up"
        aria-valuetext={`${movement.pickup.toFixed(1)} times normal`}
        style={{ width: '100%' }}
      />
      <div style={{ ...rowStyle, justifyContent: 'space-between', fontSize: '11px', color: MUTED }}>
        <span>Gentle</span>
        <span>Normal</span>
        <span>Instant</span>
      </div>
      <p style={hintStyle}>How quickly it speeds up, and how much each tap of Shift adds.</p>
    </div>
  );
}
