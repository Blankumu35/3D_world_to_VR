/**
 * Maps browser KeyboardEvent.code values to the movement actions they
 * trigger. Centralised here so remapping keys later (or adding jump/crouch)
 * is a one-line change rather than a hunt through event handlers.
 */
export const KEY_BINDINGS = {
  forward: ['KeyW', 'ArrowUp'],
  backward: ['KeyS', 'ArrowDown'],
  // A / D step sideways; ← / → turn the character (and the camera behind it).
  left: ['KeyA'],
  right: ['KeyD'],
  turnLeft: ['ArrowLeft'],
  turnRight: ['ArrowRight'],
  running: ['ShiftLeft', 'ShiftRight'],
  // Tap for a small hop, hold to jump higher (up to the Player tab's
  // "Jump height").
  jump: ['Space'],
  // Flying: Space goes up, C comes down.
  descend: ['KeyC'],
  // Superpowers: force blast and dash (only if the character has them).
  blast: ['KeyF'],
  dash: ['KeyQ']
};

/** Returns the movement action a key code maps to, or null if it's unbound. */
export function actionForKey(code) {
  for (const [action, codes] of Object.entries(KEY_BINDINGS)) {
    if (codes.includes(code)) return action;
  }
  return null;
}