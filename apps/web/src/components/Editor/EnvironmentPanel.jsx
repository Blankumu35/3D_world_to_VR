import React, { useRef, useState } from 'react';
import {
  sectionStyle,
  firstSectionStyle,
  sectionLabelStyle,
  hintStyle,
  rowStyle,
  chipStyle,
  chipActiveStyle,
  checkboxLabelStyle,
  numberInputStyle,
  MUTED
} from './panelStyles';

// Shortcuts for the time-of-day slider. Each switches to the automatic sky
// (which follows the time) and jumps to a good-looking moment.
const SKY_PRESETS = [
  { name: '☀️ Day', time: 12 },
  { name: '🌇 Sunset', time: 17.75 },
  { name: '🌙 Night', time: 23 }
];

/** 13.5 -> "13:30" */
function formatTime(hours) {
  const h = Math.floor(hours) % 24;
  const m = Math.round((hours - Math.floor(hours)) * 60);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

const isDaytime = (hours) => hours >= 6 && hours <= 18;

const WEATHER_CHOICES = [
  { id: 'clear', label: '☀️ Clear' },
  { id: 'cloudy', label: '⛅ Cloudy' },
  { id: 'rain', label: '🌧️ Rain' },
  { id: 'storm', label: '⛈️ Storm' },
  { id: 'snow', label: '❄️ Snow' },
  { id: 'fog', label: '🌫️ Fog' }
];

/**
 * EnvironmentPanel ("World" tab of SidePanel)
 * Sky, sun & moon, and ground controls. Talks to AppManager only through
 * the callback props below — nothing here reaches into engineRef directly,
 * same pattern as AssetLibraryPanel's onAddAsset.
 */
export function EnvironmentPanel({
  skyType,
  onSetSkyboxImage,
  onSetDynamicSky,
  onClearSkybox,
  onSetTerrainTexture,
  onClearTerrainTexture,
  timeOfDay,
  shadows,
  onSetTimeOfDay,
  onSetShadows,
  ambience,
  onAmbienceChange,
  weather,
  onWeatherChange,
  graphics,
  onGraphicsChange,
  isBusy
}) {
  const skyFileInputRef = useRef(null);
  const terrainFileInputRef = useRef(null);
  const [flipSky, setFlipSky] = useState(false);
  const [tiling, setTiling] = useState(10);

  const handleSkyFile = (e) => {
    const file = e.target.files?.[0];
    e.target.value = ''; // allow re-picking the same file later
    if (file) onSetSkyboxImage(file, { flipV: flipSky });
  };

  const handleTerrainFile = (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file) onSetTerrainTexture(file, [tiling, tiling]);
  };

  return (
    <div>
      {/* ---- Time of day: drives the sun/moon and the automatic sky ---- */}
      <div style={firstSectionStyle}>
        <span style={sectionLabelStyle}>Time of day</span>
        <div style={rowStyle}>
          {SKY_PRESETS.map((p) => (
            <button
              key={p.name}
              style={chipStyle}
              disabled={isBusy}
              onClick={() => {
                onSetDynamicSky();
                onSetTimeOfDay(p.time);
              }}
            >
              {p.name}
            </button>
          ))}
        </div>
        <label style={{ ...rowStyle, gap: '10px', marginTop: '10px' }}>
          <span aria-hidden="true" style={{ width: '18px', textAlign: 'center' }}>
            {isDaytime(timeOfDay) ? '☀️' : '🌙'}
          </span>
          <input
            type="range"
            min={0}
            max={24}
            step={0.25}
            value={timeOfDay}
            onChange={(e) => onSetTimeOfDay(Number(e.target.value))}
            aria-label="Time of day"
            style={{ flex: 1 }}
          />
          <span style={{ width: '40px', textAlign: 'right', fontSize: '13px', fontVariantNumeric: 'tabular-nums' }}>
            {formatTime(timeOfDay)}
          </span>
        </label>
        <label style={checkboxLabelStyle}>
          <input type="checkbox" checked={shadows} onChange={(e) => onSetShadows(e.target.checked)} />
          Shadows
        </label>
      </div>

      {/* ---- Weather ---- */}
      {onWeatherChange && (
        <div style={sectionStyle}>
          <span style={sectionLabelStyle}>Weather</span>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '6px' }}>
            {WEATHER_CHOICES.map((w) => (
              <button
                key={w.id}
                style={weather === w.id ? chipActiveStyle : chipStyle}
                onClick={() => onWeatherChange(w.id)}
                aria-pressed={weather === w.id}
              >
                {w.label}
              </button>
            ))}
          </div>
          <p style={hintStyle}>
            Walk past the edge of the world, through the shimmering curtain, to step into another dimension.
          </p>
        </div>
      )}

      {/* ---- Life and sound ---- */}
      {ambience && onAmbienceChange && (
        <div style={sectionStyle}>
          <span style={sectionLabelStyle}>Life and sound</span>
          <label style={checkboxLabelStyle}>
            <input type="checkbox" checked={ambience.birds} onChange={(e) => onAmbienceChange({ birds: e.target.checked })} />
            🐦 Birds flying overhead
          </label>
          <label style={checkboxLabelStyle}>
            <input type="checkbox" checked={ambience.sounds} onChange={(e) => onAmbienceChange({ sounds: e.target.checked })} />
            🔊 Nature sounds
          </label>
          {ambience.sounds && (
            <label style={{ ...rowStyle, gap: '8px', fontSize: '13px', marginTop: '4px' }}>
              <span aria-hidden="true">🔈</span>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={ambience.volume}
                onChange={(e) => onAmbienceChange({ volume: Number(e.target.value) })}
                aria-label="Sound volume"
                style={{ flex: 1 }}
              />
              <span aria-hidden="true">🔊</span>
            </label>
          )}
          <p style={hintStyle}>
            Wind and birdsong by day, crickets at night, and footsteps when you walk. Sound starts after your first click.
            To make a character or animal walk about by itself, pick it in 🧸 Things.
          </p>
        </div>
      )}

      {/* ---- Sky ---- */}
      <div style={sectionStyle}>
        <span style={sectionLabelStyle}>Sky</span>
        <div style={rowStyle}>
          <button
            style={chipStyle}
            disabled={isBusy}
            onClick={() => skyFileInputRef.current?.click()}
          >
            Upload photo…
          </button>
          <button style={chipStyle} disabled={isBusy} onClick={onClearSkybox}>
            Plain
          </button>
        </div>
        <label style={checkboxLabelStyle}>
          <input
            type="checkbox"
            checked={flipSky}
            onChange={(e) => setFlipSky(e.target.checked)}
          />
          Photo looks upside down
        </label>
        {skyType === 'image' && (
          <p style={hintStyle}>Your sky photo stays the same at every time of day.</p>
        )}
        {skyType !== 'dynamic' && (
          <button
            style={{ ...chipStyle, width: '100%', marginTop: '8px' }}
            disabled={isBusy}
            onClick={onSetDynamicSky}
          >
            Make the sky follow the time
          </button>
        )}
        <input
          ref={skyFileInputRef}
          type="file"
          accept="image/*"
          style={{ display: 'none' }}
          onChange={handleSkyFile}
        />
      </div>

      {/* ---- Ground ---- */}
      <div style={{ ...sectionStyle, paddingBottom: 0 }}>
        <span style={sectionLabelStyle}>Ground</span>
        <div style={rowStyle}>
          <button
            style={chipStyle}
            disabled={isBusy}
            onClick={() => terrainFileInputRef.current?.click()}
          >
            Upload texture…
          </button>
          <button style={chipStyle} disabled={isBusy} onClick={onClearTerrainTexture}>
            Plain colour
          </button>
        </div>
        <label style={{ ...rowStyle, gap: '8px', marginTop: '8px', fontSize: '13px' }}>
          Repeat texture
          <input
            type="number"
            min={1}
            max={100}
            value={tiling}
            onChange={(e) => setTiling(Number(e.target.value) || 1)}
            style={numberInputStyle}
          />
          <span style={{ fontSize: '12px', color: MUTED }}>times</span>
        </label>
        <input
          ref={terrainFileInputRef}
          type="file"
          accept="image/*"
          style={{ display: 'none' }}
          onChange={handleTerrainFile}
        />
      </div>

      {/* ---- Picture (this computer only, not saved with the world) ---- */}
      {onGraphicsChange && (
        <div style={sectionStyle}>
          <span style={sectionLabelStyle}>Picture on this computer</span>
          <div style={rowStyle}>
            {GRAPHICS_CHOICES.map((g) => (
              <button
                key={g.id}
                style={graphics === g.id ? chipActiveStyle : chipStyle}
                aria-pressed={graphics === g.id}
                onClick={() => onGraphicsChange(g.id)}
              >
                {g.label}
              </button>
            ))}
          </div>
          <p style={{ ...hintStyle, marginBottom: 0 }}>
            Rich adds soft shadows under things, smooth edges and a gentle glow. Pick Simple if moving about feels slow.
            In VR the picture is always simple, to keep the headset smooth.
          </p>
        </div>
      )}
    </div>
  );
}

const GRAPHICS_CHOICES = [
  { id: 'rich', label: '✨ Rich' },
  { id: 'simple', label: '⚡ Simple' }
];

export default EnvironmentPanel;