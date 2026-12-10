/**
 * Shows what pressing E will do right now ("Press E to get in the Car",
 * "Press E to talk to the Guide"), and any short message an interaction
 * produced. The engine works out the nearest thing in reach
 * (AppManager.updateInteractionPrompt); this only draws it.
 */
export function InteractionHud({ prompt, message, speed = null }) {
  const showSpeed = speed && speed.speed > 0.3;
  if (!prompt && !message && !showSpeed) return null;
  return (
    <div style={wrapStyle} aria-live="polite">
      {message && <div style={messageStyle}>{message}</div>}
      {showSpeed && (
        <div style={speedStyle} data-testid="speed-meter">
          <span>{speed.boost > 0.02 ? '⚡' : '🏃'} {Math.round(speed.speed * 3.6)} km/h</span>
          <span style={boostTrackStyle} aria-hidden="true">
            <span style={{ ...boostFillStyle, width: `${Math.round(speed.boost * 100)}%` }} />
          </span>
        </div>
      )}
      {prompt && (
        <div style={promptStyle} data-testid="interaction-prompt">
          {prompt.waiting ? (
            prompt.label
          ) : (
            <>
              Press <kbd style={kbdStyle}>E</kbd> to {lowerFirst(prompt.label)}
            </>
          )}
        </div>
      )}
    </div>
  );
}

function lowerFirst(text) {
  return text ? text.charAt(0).toLowerCase() + text.slice(1) : text;
}

const wrapStyle = {
  position: 'absolute',
  bottom: '72px',
  left: '50%',
  transform: 'translateX(-50%)',
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  gap: '8px',
  pointerEvents: 'none',
  zIndex: 10,
  fontFamily: 'system-ui, sans-serif'
};

const promptStyle = {
  background: 'rgba(17,24,39,0.85)',
  color: '#fff',
  fontSize: '14px',
  fontWeight: 600,
  padding: '8px 16px',
  borderRadius: '999px'
};

const messageStyle = {
  background: 'rgba(255,255,255,0.95)',
  color: '#111827',
  fontSize: '14px',
  padding: '10px 16px',
  borderRadius: '12px',
  maxWidth: '420px',
  textAlign: 'center',
  boxShadow: '0 4px 16px rgba(0,0,0,0.2)'
};

const kbdStyle = {
  background: 'rgba(255,255,255,0.2)',
  border: '1px solid rgba(255,255,255,0.4)',
  borderRadius: '4px',
  padding: '0 6px',
  margin: '0 2px'
};

const speedStyle = {
  display: 'flex',
  alignItems: 'center',
  gap: '8px',
  background: 'rgba(17,24,39,0.75)',
  color: '#fff',
  fontSize: '13px',
  fontWeight: 600,
  padding: '5px 12px',
  borderRadius: '999px',
  fontVariantNumeric: 'tabular-nums'
};

const boostTrackStyle = {
  width: '70px',
  height: '6px',
  borderRadius: '3px',
  background: 'rgba(255,255,255,0.25)',
  overflow: 'hidden'
};

const boostFillStyle = {
  display: 'block',
  height: '100%',
  background: 'linear-gradient(90deg, #FACC15, #F97316)',
  transition: 'width 0.1s linear'
};
