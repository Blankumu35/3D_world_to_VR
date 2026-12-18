import { useState } from 'react';
import { useKeyboardMovement } from './usekeyboardMovement';

/**
 * Turns WASD/arrow-key input into calls on the engine's move-input state.
 * All the actual walking — turning that input into a moving position that
 * respects the current look direction — happens in
 * AppManager.stepCharacterMovement, which needs per-frame engine access this
 * component doesn't have. This stays a thin input adapter, kept in its own
 * folder rather than Editor/ so input handling doesn't get tangled up with
 * the scene-editing UI (library, transform panel).
 *
 * Mount this once, unconditionally, alongside the other editor UI — it has
 * no dependency on what's currently selected and works whether the camera
 * is orbiting or already standing inside an environment.
 */
export function CharacterControls({ onMoveInputChange, driving = null, visible = true, powers = [] }) {
  const [isMoving, setIsMoving] = useState(false);

  useKeyboardMovement((input) => {
    onMoveInputChange?.(input);
    setIsMoving(input.forward || input.backward || input.left || input.right || input.turnLeft || input.turnRight);
  });

  // The keys still work without a character (they walk the camera); the
  // reminder only shows while you're being someone.
  if (!visible) return null;
  let hints = HINTS[driving] || HINTS.walk;
  if (!driving && powers.length) {
    // Superpowers change Space and add keys.
    if (powers.includes('fly')) hints = hints.filter(([k]) => k[0] !== 'Space').concat([[['Space'], 'fly up'], [['C'], 'fly down']]);
    if (powers.includes('blast')) hints = hints.concat([[['F'], 'force blast']]);
    if (powers.includes('dash')) hints = hints.concat([[['Q'], 'dash']]);
  }
  return (
    <div style={{ ...hintStyle, opacity: isMoving ? 0.35 : 0.95 }}>
      {hints.map(([keys, text]) => (
        <span key={text} style={itemStyle}>
          {keys.map((k) => (
            <kbd key={k} style={kbdStyle}>
              {k}
            </kbd>
          ))}
          <span>{text}</span>
        </span>
      ))}
    </div>
  );
}

const HINTS = {
  walk: [
    [['W', 'S'], 'walk'],
    [['←', '→'], 'turn'],
    [['A', 'D'], 'sidestep'],
    [['Shift'], 'run · tap fast to speed up'],
    [['Space'], 'jump']
  ],
  drive: [
    [['W'], 'go'],
    [['S'], 'brake / reverse'],
    [['←', '→'], 'steer'],
    [['Shift'], 'tap fast for speed'],
    [['E'], 'get out']
  ],
  ride: [
    [['W'], 'go'],
    [['S'], 'stop / back'],
    [['←', '→'], 'steer'],
    [['Shift'], 'tap fast for speed'],
    [['Space'], 'jump'],
    [['E'], 'get off']
  ],
  fly: [
    [['W', 'S'], 'faster / slower'],
    [['←', '→'], 'turn'],
    [['Space'], 'up'],
    [['C'], 'down'],
    [['Shift'], 'tap fast for speed'],
    [['E'], 'get out (landed)']
  ]
};

// Bottom of the 3D view (see App's layout).
const hintStyle = {
  position: 'absolute',
  bottom: '12px',
  left: '50%',
  transform: 'translateX(-50%)',
  maxWidth: 'calc(100% - 24px)',
  boxSizing: 'border-box',
  background: 'rgba(17,24,39,0.72)',
  color: '#fff',
  fontSize: '12px',
  padding: '6px 12px',
  borderRadius: '10px',
  pointerEvents: 'none',
  transition: 'opacity 0.2s ease',
  zIndex: 10,
  fontFamily: 'system-ui, sans-serif',
  display: 'flex',
  flexWrap: 'wrap',
  justifyContent: 'center',
  columnGap: '14px',
  rowGap: '4px'
};

const itemStyle = { display: 'inline-flex', alignItems: 'center', gap: '4px', whiteSpace: 'nowrap' };

const kbdStyle = {
  background: 'rgba(255,255,255,0.15)',
  border: '1px solid rgba(255,255,255,0.3)',
  borderRadius: '4px',
  padding: '1px 5px',
  fontSize: '11px',
  fontFamily: 'inherit'
};