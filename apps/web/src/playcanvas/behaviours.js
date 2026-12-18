// Behaviours: simple "When ..., do ..." rules on a thing, the beginner's
// version of Unity's visual scripting or Unreal's Blueprints. No graphs:
// each rule is one sentence picked from two short lists (TRIGGERS, ACTIONS).
//
// Rules are plain data, saved with the world:
//   { when: one of TRIGGERS, do: one of ACTIONS,
//     seconds?: 1..60 (every), sound?: one of SOUNDS (sound), text?: string (say),
//     signal?: one of SIGNALS (when it gets a signal / send a signal) }
//
// Signals let things set each other off, like Scratch's broadcasts: "when
// it's clicked, send a red signal" on a button and "when it gets a red
// signal, hide or show" on a door. "Collect it" hides a thing and adds a
// point to a score shown at the top of the view (in the headset too).
//
// Things set to "can be pushed" or "bouncy" use physics (physics.js) while
// the world is played; this runner starts and stops it with the rules, and
// "something hits it" comes from the physics engine.
//
// They run while someone plays the world: in the editor when a character is
// being played, and in the VR viewer (headset or not). The same code runs in
// both, because both use AppManager. When play stops, everything they moved
// or hid goes back, like pressing Stop in Unity. "Try it" in the editor runs
// one rule once, straight away.

import * as pc from 'playcanvas';

import { Physics } from './physics.js';

export const TRIGGERS = [
  { id: 'start', label: 'the game starts' },
  { id: 'near', label: 'the player comes near' },
  { id: 'far', label: 'the player walks away' },
  { id: 'touch', label: 'the player bumps into it' },
  { id: 'click', label: "it's clicked" },
  { id: 'hit', label: 'something hits it' },
  { id: 'jump', label: 'the player jumps' },
  { id: 'signal', label: 'it gets a signal' },
  { id: 'every', label: 'every few seconds' },
  { id: 'random', label: 'now and then' }
];

// `group` sorts the list in the panel so it's easy to scan.
export const ACTIONS = [
  { id: 'spin', label: 'spin round', group: 'Move' },
  { id: 'hop', label: 'hop', group: 'Move' },
  { id: 'launch', label: 'launch into the air', group: 'Move' },
  { id: 'dance', label: 'dance', group: 'Move' },
  { id: 'shake', label: 'shake', group: 'Move' },
  { id: 'grow', label: 'grow, then shrink back', group: 'Move' },
  { id: 'wander', label: 'wander about', group: 'Move' },
  { id: 'follow', label: 'follow the player', group: 'Move' },
  { id: 'flee', label: 'run away from the player', group: 'Move' },
  { id: 'face', label: 'turn to face the player', group: 'Move' },
  { id: 'glow', label: 'light up', group: 'Look' },
  { id: 'colour', label: 'change colour', group: 'Look' },
  { id: 'toggle', label: 'hide or show', group: 'Look' },
  { id: 'bounce', label: 'bounce the player up high', group: 'Game' },
  { id: 'collect', label: 'be collected (+1 point)', group: 'Game' },
  { id: 'signal', label: 'send a signal', group: 'Game' },
  { id: 'sound', label: 'play a sound', group: 'Sound and words' },
  { id: 'say', label: 'say something', group: 'Sound and words' }
];

export const SIGNALS = [
  { id: 'red', label: '🔴 red', colour: [0.94, 0.27, 0.27] },
  { id: 'blue', label: '🔵 blue', colour: [0.23, 0.51, 0.96] },
  { id: 'green', label: '🟢 green', colour: [0.13, 0.77, 0.37] },
  { id: 'yellow', label: '🟡 yellow', colour: [0.98, 0.8, 0.08] }
];

export const SOUNDS = [
  { id: 'chime', label: 'Chime' },
  { id: 'pop', label: 'Pop' },
  { id: 'boing', label: 'Boing' },
  { id: 'horn', label: 'Horn' },
  { id: 'tada', label: 'Ta-da' }
];

export const MAX_RULES = 3;
const NEAR = 2.5; // metres: "comes near"
const LEAVE = 3.5; // metres: must go this far away before "near" can fire again
const TOUCH = 0.35; // metres from its edge: "bumps into it"
const UNTOUCH = 1; // metres away before "bumps" can fire again
const HIT_GAP = 0.4; // seconds between two "something hits it" for one thing
const MOVE_TIME = 4; // seconds a "follow" or "run away" lasts
const MOVE_SPEED = 2; // metres per second
const GROW_TIME = 0.7;
const FACE_TIME = 0.4;
const SPIN_TIME = 1; // seconds for one turn
const HOP_TIME = 0.5;
const HOP_HEIGHT = 0.5; // metres
const SAY_TIME = 3; // seconds a speech bubble stays
const DANCE_TIME = 2;
const SHAKE_TIME = 0.5;
const GLOW_TIME = 1;
const WANDER_TIME = 6; // seconds of wandering about
const WANDER_REACH = 3; // metres from where it started
const BOUNCE_HEIGHT = 5; // metres the player is bounced up
const RANDOM_GAP = [2, 8]; // seconds between "now and then"
const MAX_SIGNALS = 50; // per frame, so two things signalling each other can't freeze it

/** Tidies a rule from a file or the panel into a valid one (or null). */
export function cleanRule(rule) {
  if (!rule || typeof rule !== 'object') return null;
  const when = TRIGGERS.some((t) => t.id === rule.when) ? rule.when : null;
  const what = ACTIONS.some((a) => a.id === rule.do) ? rule.do : null;
  if (!when || !what) return null;
  const out = { when, do: what };
  if (when === 'every') out.seconds = Math.min(60, Math.max(1, Math.round(Number(rule.seconds) || 3)));
  if (what === 'sound') out.sound = SOUNDS.some((s) => s.id === rule.sound) ? rule.sound : 'chime';
  if (what === 'say') out.text = String(rule.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 120) || 'Hello!';
  if (when === 'signal' || what === 'signal') out.signal = SIGNALS.some((x) => x.id === rule.signal) ? rule.signal : 'red';
  return out;
}

export function cleanRules(rules) {
  if (!Array.isArray(rules)) return [];
  return rules.map(cleanRule).filter(Boolean).slice(0, MAX_RULES);
}

/** One sentence for a rule, for lists and tests. */
export function describeRule(rule) {
  const when = TRIGGERS.find((t) => t.id === rule.when)?.label;
  let what = ACTIONS.find((a) => a.id === rule.do)?.label;
  if (rule.do === 'say') what = `say "${rule.text}"`;
  if (rule.do === 'sound') what = `play ${SOUNDS.find((s) => s.id === rule.sound)?.label.toLowerCase()}`;
  if (rule.do === 'signal') what = `send a ${rule.signal} signal`;
  let whenText = rule.when === 'every' ? `every ${rule.seconds} seconds` : rule.when === 'random' ? 'now and then' : `when ${when}`;
  if (rule.when === 'signal') whenText = `when it gets a ${rule.signal} signal`;
  return `${whenText[0].toUpperCase()}${whenText.slice(1)}, ${what}`;
}

/**
 * Runs the rules of every thing in an AppManager. `engine.entities` records
 * carry `behaviours` (the rules). Each frame, update(dt) checks whether the
 * world is being played, fires rules whose moment has come, and moves the
 * effects along.
 */
export class BehaviourRunner {
  constructor(engine) {
    this.engine = engine;
    this.running = false;
    this.state = new Map(); // id -> { near: [bool per rule], timers: [s per rule] }
    this.started = new Set(); // ids whose "game starts" rules have run this play
    this.effects = new Map(); // id -> { spin?, hop?, base: { pos, rot } }
    this.hidden = new Set(); // ids hidden by "hide or show"
    this.bubbles = []; // { entity, until, id }
    this.audio = null;
    this.originals = new Map(); // id -> where it was before play moved it (follow, run away)
    this.lastHit = new Map(); // id -> time of its last "something hits it"
    this.signals = []; // colours sent, delivered next frame
    this.score = 0;
    this.scorePanel = null;
    this.recoloured = new Set(); // ids whose materials were copied to light up or recolour
    this.wasRising = false;
    this.physics = new Physics(engine);
    this.physics.onHit = (a, b) => {
      if (a) this.hitBy(a);
      if (b) this.hitBy(b);
    };
    this.clock = 0;
  }

  /** Is the world being played: a character in the editor, or the viewer. */
  shouldRun() {
    const e = this.engine;
    return !!(e.readOnly || e.isInVR?.() || e.activePlayerId);
  }

  /** Where the player is: the headset or viewer camera, else the character. */
  playerPosition({ evenInvisible = false } = {}) {
    const e = this.engine;
    // Invisible (a superpower): nothing notices you (you can still bump
    // into things, so trampolines and buttons work).
    if (!evenInvisible && e.superpowers?.has('invisible')) return null;
    if (e.isInVR?.() || e.readOnly) return e.camera.getPosition();
    return e.getCharacterPosition();
  }

  update(dt) {
    this.clock += dt;
    const run = this.shouldRun();
    if (run && !this.running) this.begin();
    else if (!run && this.running) this.stop();
    if (this.running) {
      // Physics starts once its engine has loaded, and once things that
      // use it have loaded (the viewer starts playing straight away).
      if (!this.physics.world && !this.physics.starting && this.engine.pendingLoads === 0) this.physics.start();
      this.physics.step(dt);
      this.fireRules(dt);
      this.deliverSignals();
      this.watchJumps();
    }
    this.stepEffects(dt);
    this.stepMoves(dt);
    this.stepBubbles();
    this.stepGlows(dt);
    this.placeScore();
  }

  begin() {
    this.running = true;
    this.state.clear();
    this.started.clear();
    this.signals = [];
    this.setScore(0);
  }

  /** Play has stopped: put everything back as it was. */
  stop() {
    this.running = false;
    this.state.clear();
    this.started.clear();
    this.reset();
  }

  /** Puts back whatever the rules moved, turned or hid, and clears bubbles. */
  reset() {
    for (const id of [...this.effects.keys()]) this.endEffect(id);
    for (const [id, o] of this.originals) {
      const record = this.engine.entities.get(id);
      if (!record) continue;
      record.entity.setLocalPosition(o.pos);
      record.entity.setLocalRotation(o.rot);
    }
    this.originals.clear();
    this.moves?.forEach((m, id) => { const r = this.engine.entities.get(id); if (r) r.behaviourMoving = false; });
    this.moves?.clear();
    this.physics.stop();
    for (const id of this.hidden) {
      const record = this.engine.entities.get(id);
      if (record) record.entity.enabled = true;
    }
    this.hidden.clear();
    this.bubbles.forEach((b) => b.entity.destroy());
    this.bubbles = [];
    this.restoreMaterials();
    this.signals = [];
    this.setScore(0);
  }

  stateFor(id) {
    let s = this.state.get(id);
    if (!s) this.state.set(id, (s = { near: [], timers: [], next: [] }));
    return s;
  }

  fireRules(dt) {
    const player = this.playerPosition({ evenInvisible: true });
    const unseen = !!this.engine.superpowers?.has('invisible');
    this.engine.entities.forEach((record, id) => {
      const rules = record.behaviours;
      if (!rules?.length) return;
      // "When the game starts": once per play, also for things that only
      // finish loading after play began (the viewer starts at once).
      if (!this.started.has(id)) {
        this.started.add(id);
        rules.forEach((rule) => { if (rule.when === 'start') this.fire(id, rule); });
      }
      // The player can't trigger "comes near" on itself.
      const isPlayer = id === this.engine.activePlayerId;
      const s = this.stateFor(id);
      const p = this.restingPosition(id) || record.entity.getPosition();
      const box = this.engine.getWorldAabb?.(record.entity);
      // Distance from the player to the thing's edge, on the ground plane.
      let dist = Infinity;
      if (player && !isPlayer) {
        const dx = Math.max(0, Math.abs(player.x - p.x) - (box ? box.halfExtents.x : 0));
        const dz = Math.max(0, Math.abs(player.z - p.z) - (box ? box.halfExtents.z : 0));
        dist = Math.hypot(dx, dz);
      }
      // For "bumps into it", being high above it (bounced up off it) counts
      // as away, so landing on it again bumps it again: a trampoline.
      const above = player && box ? Math.max(0, player.y - (box.center.y + box.halfExtents.y)) : 0;
      rules.forEach((rule, i) => {
        if (unseen && (rule.when === 'near' || rule.when === 'far')) {
          // Invisible: "comes near" / "goes away" wait until you can be seen.
        } else if (rule.when === 'near' || rule.when === 'touch') {
          const [on, off] = rule.when === 'near' ? [NEAR, LEAVE] : [TOUCH, UNTOUCH];
          const d = rule.when === 'touch' ? Math.hypot(dist, above) : dist;
          if (!s.near[i] && d <= on) {
            s.near[i] = true;
            this.fire(id, rule);
          } else if (s.near[i] && d > off) {
            s.near[i] = false;
          }
        } else if (rule.when === 'far') {
          // Fires once the player, having come near, walks away again.
          if (!s.near[i] && dist <= NEAR) s.near[i] = true;
          else if (s.near[i] && dist > LEAVE) {
            s.near[i] = false;
            this.fire(id, rule);
          }
        } else if (rule.when === 'every') {
          s.timers[i] = (s.timers[i] || 0) + dt;
          if (s.timers[i] >= rule.seconds) {
            s.timers[i] -= rule.seconds;
            this.fire(id, rule);
          }
        } else if (rule.when === 'random') {
          s.timers[i] = (s.timers[i] || 0) + dt;
          s.next[i] ??= RANDOM_GAP[0] + Math.random() * (RANDOM_GAP[1] - RANDOM_GAP[0]);
          if (s.timers[i] >= s.next[i]) {
            s.timers[i] = 0;
            s.next[i] = RANDOM_GAP[0] + Math.random() * (RANDOM_GAP[1] - RANDOM_GAP[0]);
            this.fire(id, rule);
          }
        }
      });
    });
  }

  /** Signals sent last frame reach every thing listening for that colour. */
  deliverSignals() {
    if (!this.signals.length) return;
    const now = this.signals.slice(0, MAX_SIGNALS);
    // Signals sent by the things that react now go out next frame, so two
    // things signalling each other take turns instead of freezing the page.
    this.signals = [];
    for (const colour of now) {
      this.engine.entities.forEach((record, id) => {
        record.behaviours?.forEach((rule) => {
          if (rule.when === 'signal' && rule.signal === colour) this.fire(id, rule);
        });
      });
    }
  }

  /** "When the player jumps": the moment the character leaves the ground going up. */
  watchJumps() {
    const e = this.engine;
    const v = e.vertical;
    const rising = !!(v && e.activePlayerId && v.mover === e.activePlayerId && v.airborne && v.vy > 0);
    if (rising && !this.wasRising) {
      e.entities.forEach((record, id) => {
        record.behaviours?.forEach((rule) => { if (rule.when === 'jump') this.fire(id, rule); });
      });
    }
    this.wasRising = rising;
  }

  /** Fires a thing's "when" rules of one kind (click, hit). */
  fireWhen(id, when) {
    const record = this.engine.entities.get(id);
    let fired = false;
    record?.behaviours?.forEach((rule) => {
      if (rule.when === when) {
        this.fire(id, rule);
        fired = true;
      }
    });
    return fired;
  }

  /** Something (a pushed or bouncing thing) started touching `id`. */
  hitBy(id) {
    const last = this.lastHit.get(id) ?? -Infinity;
    if (this.clock - last < HIT_GAP) return;
    this.lastHit.set(id, this.clock);
    this.fireWhen(id, 'hit');
  }

  /**
   * A click while playing (the mouse in the editor or viewer, or pointing a
   * controller and pulling the trigger in VR). Fires the thing's "it's
   * clicked" rules; a thing that can be pushed also gets a flick away from
   * `from`. Returns true if the click did something.
   */
  click(id, from = null) {
    if (!this.running || !id) return false;
    let used = this.fireWhen(id, 'click');
    if (this.physics.isDynamic(id)) {
      const p = this.engine.entities.get(id)?.entity.getPosition();
      const f = from || this.engine.camera.getPosition();
      if (p) {
        const dx = p.x - f.x;
        const dz = p.z - f.z;
        const len = Math.hypot(dx, dz) || 1;
        this.physics.kick(id, { x: dx / len, z: dz / len });
        used = true;
      }
    }
    return used;
  }

  /** Is there anything a click on this thing would do while playing? */
  clickable(id) {
    const record = this.engine.entities.get(id);
    return !!(this.running && record && (this.physics.isDynamic(id) || record.behaviours?.some((r) => r.when === 'click')));
  }

  /** Runs one rule's action on a thing now. */
  fire(id, rule) {
    const record = this.engine.entities.get(id);
    if (!record) return;
    const dynamic = this.physics.isDynamic(id);
    switch (rule.do) {
      case 'spin':
        if (dynamic) this.physics.push(id, { y: 1 });
        this.startEffect(id, 'spin');
        break;
      case 'hop':
        if (dynamic) this.physics.push(id, { y: 3.5 });
        else this.startEffect(id, 'hop');
        break;
      case 'launch':
        if (dynamic) this.physics.push(id, { x: (Math.random() - 0.5) * 2, y: 9, z: (Math.random() - 0.5) * 2 });
        else this.startEffect(id, 'launch');
        break;
      case 'grow':
        this.startEffect(id, 'grow');
        break;
      case 'face':
      case 'follow':
      case 'flee':
        if (!dynamic) this.startMove(id, rule.do);
        else if (rule.do !== 'face') {
          // A pushable thing is nudged towards (or away from) the player.
          const p = record.entity.getPosition();
          const pl = this.playerPosition();
          if (pl) {
            const sign = rule.do === 'follow' ? 1 : -1;
            const dx = pl.x - p.x;
            const dz = pl.z - p.z;
            const len = Math.hypot(dx, dz) || 1;
            this.physics.push(id, { x: (sign * dx * 3) / len, y: 1, z: (sign * dz * 3) / len });
          }
        }
        break;
      case 'dance':
      case 'shake':
        this.startEffect(id, rule.do);
        if (dynamic && rule.do === 'shake') this.physics.push(id, { x: (Math.random() - 0.5) * 2, y: 1, z: (Math.random() - 0.5) * 2 });
        break;
      case 'wander':
        if (!dynamic) this.startMove(id, 'wander');
        else this.physics.push(id, { x: (Math.random() - 0.5) * 4, y: 1, z: (Math.random() - 0.5) * 4 });
        break;
      case 'glow':
        this.glow(id);
        break;
      case 'colour':
        this.recolour(id);
        break;
      case 'bounce':
        if (this.engine.bouncePlayer?.(BOUNCE_HEIGHT)) this.playSound('boing');
        break;
      case 'collect':
        if (!this.hidden.has(id)) {
          this.hidden.add(id);
          record.entity.enabled = false;
          this.setScore(this.score + 1);
          this.playSound('pop');
        }
        break;
      case 'signal':
        this.signals.push(rule.signal);
        break;
      case 'toggle':
        if (this.hidden.has(id)) {
          this.hidden.delete(id);
          record.entity.enabled = true;
        } else {
          this.hidden.add(id);
          record.entity.enabled = false;
        }
        break;
      case 'sound':
        this.playSound(rule.sound);
        break;
      case 'say':
        this.say(id, rule.text);
        break;
      default:
    }
    this.engine.onBehaviourFired?.(id, rule);
  }

  /** "Try it" in the editor: one rule, once, put back a moment later. */
  tryRule(id, rule) {
    const clean = cleanRule(rule);
    if (!clean) return false;
    this.fire(id, clean);
    // Not playing: walking about is only a preview, so it walks back after.
    if (['follow', 'flee', 'face', 'wander'].includes(clean.do) && !this.running) {
      setTimeout(() => {
        if (this.running) return;
        this.moves?.delete(id);
        const o = this.originals.get(id);
        const record = this.engine.entities.get(id);
        if (o && record) {
          record.entity.setLocalPosition(o.pos);
          record.entity.setLocalRotation(o.rot);
          record.behaviourMoving = false;
        }
        this.originals.delete(id);
      }, ((clean.do === 'wander' ? WANDER_TIME : MOVE_TIME) + 0.3) * 1000);
    }
    // Not playing: colours, collecting and signals are only a preview too.
    if (!this.running && ['colour', 'collect'].includes(clean.do)) {
      setTimeout(() => {
        if (this.running) return;
        if (clean.do === 'collect' && this.hidden.has(id)) {
          this.hidden.delete(id);
          const record = this.engine.entities.get(id);
          if (record) record.entity.enabled = true;
          this.setScore(0);
        }
        if (clean.do === 'colour') this.restoreMaterials(id);
      }, 1200);
    }
    if (!this.running && clean.do === 'signal') this.deliverSignals();
    if (clean.do === 'toggle' && !this.running) {
      setTimeout(() => {
        if (this.running || !this.hidden.has(id)) return;
        this.hidden.delete(id);
        const record = this.engine.entities.get(id);
        if (record) record.entity.enabled = true;
      }, 1000);
    }
    return true;
  }

  // ---- Spin and hop: moves on top of where the thing rests --------------

  startEffect(id, kind) {
    const record = this.engine.entities.get(id);
    // The character being played moves itself, and physics moves pushable
    // things; a spin or hop would fight them (growing is fine).
    if (!record || id === this.engine.activePlayerId || this.engine.driving?.vehicleId === id) return;
    if (kind !== 'grow' && this.physics.isDynamic(id)) return;
    let fx = this.effects.get(id);
    if (!fx) {
      fx = { base: { pos: record.entity.getLocalPosition().clone(), rot: record.entity.getLocalRotation().clone(), scale: record.entity.getLocalScale().clone() } };
      this.effects.set(id, fx);
    }
    fx[kind] = 0; // time since it started
  }

  stepEffects(dt) {
    for (const [id, fx] of this.effects) {
      const record = this.engine.entities.get(id);
      if (!record) {
        this.effects.delete(id);
        continue;
      }
      let done = true;
      const e = record.entity;
      if (fx.spin !== undefined) {
        fx.spin += dt;
        const t = Math.min(1, fx.spin / SPIN_TIME);
        const eased = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
        const turn = new pc.Quat().setFromEulerAngles(0, eased * 360, 0);
        e.setLocalRotation(new pc.Quat().mul2(turn, fx.base.rot));
        if (t < 1) done = false;
        else delete fx.spin;
      }
      for (const [kind, time, height] of [['hop', HOP_TIME, HOP_HEIGHT], ['launch', 1.4, 5]]) {
        if (fx[kind] === undefined) continue;
        fx[kind] += dt;
        const t = Math.min(1, fx[kind] / time);
        const lift = 4 * height * t * (1 - t);
        e.setLocalPosition(fx.base.pos.x, fx.base.pos.y + lift, fx.base.pos.z);
        if (t < 1) done = false;
        else delete fx[kind];
      }
      if (fx.dance !== undefined) {
        fx.dance += dt;
        const t = Math.min(1, fx.dance / DANCE_TIME);
        const sway = Math.sin(t * Math.PI * 8) * 25 * Math.sin(Math.PI * t);
        e.setLocalRotation(new pc.Quat().mul2(new pc.Quat().setFromEulerAngles(0, sway, 0), fx.base.rot));
        e.setLocalPosition(fx.base.pos.x, fx.base.pos.y + Math.abs(Math.sin(t * Math.PI * 8)) * 0.12, fx.base.pos.z);
        if (t < 1) done = false;
        else delete fx.dance;
      }
      if (fx.shake !== undefined) {
        fx.shake += dt;
        const t = Math.min(1, fx.shake / SHAKE_TIME);
        const off = Math.sin(fx.shake * 60) * 0.07 * (1 - t);
        e.setLocalPosition(fx.base.pos.x + off, fx.base.pos.y, fx.base.pos.z + off * 0.5);
        if (t < 1) done = false;
        else delete fx.shake;
      }
      if (fx.grow !== undefined) {
        fx.grow += dt;
        const t = Math.min(1, fx.grow / GROW_TIME);
        const k = 1 + 0.5 * Math.sin(Math.PI * t);
        e.setLocalScale(fx.base.scale.x * k, fx.base.scale.y * k, fx.base.scale.z * k);
        if (t < 1) done = false;
        else delete fx.grow;
      }
      if (done) this.endEffect(id);
    }
  }

  endEffect(id) {
    const fx = this.effects.get(id);
    const record = this.engine.entities.get(id);
    if (fx && record) {
      if (!this.physics.isDynamic(id)) {
        record.entity.setLocalPosition(fx.base.pos);
        record.entity.setLocalRotation(fx.base.rot);
      }
      record.entity.setLocalScale(fx.base.scale);
    }
    this.effects.delete(id);
  }

  // ---- Follow, run away, face: moving about on the ground ----------------

  startMove(id, mode) {
    const record = this.engine.entities.get(id);
    if (!record || id === this.engine.activePlayerId || this.engine.driving?.vehicleId === id) return;
    // A spin, hop or shake in progress would put it back where it started
    // (and isn't where it rests): end it first.
    this.endEffect(id);
    if (!this.originals.has(id)) {
      this.originals.set(id, { pos: record.entity.getLocalPosition().clone(), rot: record.entity.getLocalRotation().clone() });
    }
    this.moves ||= new Map();
    this.moves.set(id, { mode, time: 0 });
  }

  stepMoves(dt) {
    if (!this.moves?.size) return;
    const player = this.playerPosition();
    for (const [id, m] of this.moves) {
      const record = this.engine.entities.get(id);
      if (!record || !record.entity.enabled) {
        this.moves.delete(id);
        continue;
      }
      // Can't see the player (invisible): wait until it can.
      if (!player && m.mode !== 'wander') continue;
      m.time += dt;
      const e = record.entity;
      const p = e.getPosition();
      // Wandering: towards a spot near where it started, a new one each time it gets there.
      if (m.mode === 'wander') {
        const home = this.originals.get(id)?.pos || p;
        if (!m.target || Math.hypot(m.target.x - p.x, m.target.z - p.z) < 0.3) {
          const a = Math.random() * Math.PI * 2;
          const r = Math.random() * WANDER_REACH;
          m.target = { x: home.x + Math.cos(a) * r, z: home.z + Math.sin(a) * r };
        }
      }
      const goal = m.mode === 'wander' ? m.target : player;
      const dx = goal.x - p.x;
      const dz = goal.z - p.z;
      const dist = Math.hypot(dx, dz) || 1;
      // Turn to face the way it's going (away from the player when fleeing).
      const away = m.mode === 'flee' ? -1 : 1;
      const yaw = Math.atan2(away * dx, away * dz) * pc.math.RAD_TO_DEG;
      const turn = new pc.Quat().setFromEulerAngles(0, yaw, 0);
      const target = new pc.Quat().mul2(turn, record.baseRotation || pc.Quat.IDENTITY);
      const k = Math.min(1, dt / (m.mode === 'face' ? FACE_TIME * 0.3 : 0.15));
      e.setRotation(new pc.Quat().slerp(e.getRotation(), target, k));
      if (m.mode !== 'face') {
        const keep = (m.mode === 'follow' && dist < 1.2) || (m.mode === 'wander' && dist < 0.05); // close enough: wait there
        if (!keep) {
          const speed = m.mode === 'wander' ? MOVE_SPEED * 0.5 : MOVE_SPEED;
          const step = Math.min(speed * dt, m.mode === 'follow' ? dist - 1.2 : m.mode === 'wander' ? dist : speed * dt);
          const nx = p.x + (away * dx / dist) * step;
          const nz = p.z + (away * dz / dist) * step;
          // Stops at walls and other things, like a wanderer.
          if (!this.engine.isBlockedAt?.(nx, nz, p.y + 0.3, p.y + 1.5, id)) e.setPosition(nx, p.y, nz);
        }
        record.behaviourMoving = !keep;
      }
      if (m.time >= (m.mode === 'face' ? FACE_TIME * 3 : m.mode === 'wander' ? WANDER_TIME : MOVE_TIME)) {
        record.behaviourMoving = false;
        this.moves.delete(id);
      }
    }
  }

  /** Where a thing rests, ignoring a hop in progress (for saving and undo). */
  restingPosition(id) {
    const moved = this.originals.get(id);
    const startOf = this.physics.startPosition(id);
    if (startOf) return startOf;
    if (moved) {
      const parent = this.engine.entities.get(id)?.entity.parent;
      if (!parent || parent === this.engine.app.root) return moved.pos.clone();
      return parent.getWorldTransform().transformPoint(moved.pos, new pc.Vec3());
    }
    const fx = this.effects.get(id);
    if (!fx) return null;
    const parent = this.engine.entities.get(id)?.entity.parent;
    if (!parent || parent === this.engine.app.root) return fx.base.pos.clone();
    return parent.getWorldTransform().transformPoint(fx.base.pos, new pc.Vec3());
  }

  /** Ids being moved by a rule right now (left out of the undo history). */
  busyIds() {
    return new Set([...this.effects.keys(), ...this.hidden, ...this.originals.keys(), ...this.physics.bodies.keys()]);
  }

  // ---- Light up and change colour ---------------------------------------
  // A model's materials can be shared (two copies of the same car), so a
  // thing gets its own copies first; stopping play puts the originals back.

  ownMaterials(id) {
    const record = this.engine.entities.get(id);
    if (!record) return [];
    const mats = [];
    for (const render of record.entity.findComponents('render')) {
      for (const mi of render.meshInstances || []) {
        if (!mi.behaviourOriginal) {
          mi.behaviourOriginal = mi.material;
          const copy = mi.material.clone();
          copy.behaviourEmissive = copy.emissive ? copy.emissive.clone() : new pc.Color(0, 0, 0);
          mi.material = copy;
        }
        mats.push(mi.material);
      }
    }
    this.recoloured.add(id);
    return mats;
  }

  /** Puts back the materials of one thing (or all) as they were before play. */
  restoreMaterials(onlyId = null) {
    for (const id of onlyId ? [onlyId] : [...this.recoloured]) {
      const record = this.engine.entities.get(id);
      for (const render of record?.entity.findComponents('render') || []) {
        for (const mi of render.meshInstances || []) {
          if (mi.behaviourOriginal) {
            mi.material.destroy?.();
            mi.material = mi.behaviourOriginal;
            mi.behaviourOriginal = null;
          }
        }
      }
      this.recoloured.delete(id);
    }
    this.glows = (this.glows || []).filter((g) => onlyId && g.id !== onlyId);
  }

  glow(id) {
    const mats = this.ownMaterials(id).filter((m) => m.emissive);
    if (!mats.length) return;
    this.glows = (this.glows || []).filter((g) => g.id !== id);
    this.glows.push({ id, mats, t: 0 });
  }

  stepGlows(dt) {
    if (!this.glows?.length) return;
    this.glows = this.glows.filter((g) => {
      g.t += dt;
      const k = Math.max(0, Math.sin(Math.PI * Math.min(1, g.t / GLOW_TIME)));
      for (const m of g.mats) {
        const base = m.behaviourEmissive || new pc.Color(0, 0, 0);
        m.emissive = new pc.Color(base.r + (1 - base.r) * k, base.g + (0.85 - base.g) * k, base.b + (0.35 - base.b) * k);
        m.update();
      }
      return g.t < GLOW_TIME;
    });
  }

  /** A bright new colour (a different one each time). */
  recolour(id) {
    const mats = this.ownMaterials(id);
    const hue = Math.random();
    const c = hslToRgb(hue, 0.75, 0.55);
    for (const m of mats) {
      if (m.diffuse) m.diffuse = new pc.Color(c[0], c[1], c[2]);
      // A tint on top, so it shows on textured models too.
      if (m.emissive) {
        m.emissive = new pc.Color(c[0] * 0.35, c[1] * 0.35, c[2] * 0.35);
        m.behaviourEmissive = m.emissive.clone();
      }
      m.update();
    }
  }

  // ---- Score: "be collected" adds a point, shown at the top of the view ---

  setScore(n) {
    if (n === this.score && this.scorePanel) return;
    this.score = n;
    if (!n) {
      this.scorePanel?.entity.destroy();
      this.scorePanel?.texture.destroy();
      this.scorePanel = null;
      return;
    }
    const canvas = this.scorePanel?.canvas || document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 96;
    const g = canvas.getContext('2d');
    g.clearRect(0, 0, 256, 96);
    g.fillStyle = 'rgba(17,24,39,0.82)';
    g.beginPath();
    g.roundRect(4, 4, 248, 88, 44);
    g.fill();
    g.fillStyle = '#FDE68A';
    g.font = '700 52px system-ui, sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(`⭐ ${n}`, 128, 52);
    if (this.scorePanel) {
      this.scorePanel.texture.setSource(canvas);
      return;
    }
    const app = this.engine.app;
    const texture = new pc.Texture(app.graphicsDevice, { width: 256, height: 96, mipmaps: true });
    texture.setSource(canvas);
    const material = new pc.StandardMaterial();
    material.useLighting = false;
    material.emissiveMap = texture;
    material.emissive = new pc.Color(1, 1, 1);
    material.diffuse = new pc.Color(0, 0, 0);
    material.opacityMap = texture;
    material.opacityMapChannel = 'a';
    material.blendType = pc.BLEND_NORMAL;
    material.depthTest = false;
    material.depthWrite = false;
    material.update();
    const entity = new pc.Entity('Score');
    entity.addComponent('render', { type: 'plane', castShadows: false, receiveShadows: false });
    entity.render.meshInstances[0].material = material;
    entity.render.meshInstances[0].drawOrder = 1000;
    entity.setLocalEulerAngles(90, 0, 0);
    this.engine.camera.addChild(entity);
    this.scorePanel = { entity, texture, canvas };
    this.placeScore();
  }

  /** Top middle of the view (lower in a headset, where it's easier to see). */
  placeScore() {
    const panel = this.scorePanel;
    if (!panel) return;
    const d = 1;
    if (this.engine.isInVR?.()) {
      panel.entity.setLocalPosition(0, -0.3, -d);
      panel.entity.setLocalScale(0.18, 1, 0.068);
    } else {
      const fov = (this.engine.camera.camera.fov * Math.PI) / 180;
      const half = Math.tan(fov / 2) * d;
      panel.entity.setLocalPosition(0, half * 0.82, -d);
      panel.entity.setLocalScale(half * 0.32, 1, half * 0.12);
    }
  }

  // ---- Say: a speech bubble in the world, so it shows in the headset too --

  say(id, text) {
    const record = this.engine.entities.get(id);
    if (!record) return;
    this.bubbles.filter((b) => b.id === id).forEach((b) => b.entity.destroy());
    this.bubbles = this.bubbles.filter((b) => b.id !== id);

    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = 160;
    const g = canvas.getContext('2d');
    g.fillStyle = 'rgba(255,255,255,0.96)';
    g.strokeStyle = 'rgba(17,24,39,0.6)';
    g.lineWidth = 6;
    g.beginPath();
    g.roundRect(6, 6, 500, 120, 28);
    g.moveTo(236, 126);
    g.lineTo(256, 154);
    g.lineTo(276, 126);
    g.fill();
    g.stroke();
    g.fillStyle = '#111827';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    // Up to two lines, shrinking the letters for longer messages.
    const words = text.split(' ');
    let size = 44;
    let lines;
    for (; size >= 24; size -= 4) {
      g.font = `600 ${size}px system-ui, sans-serif`;
      lines = [''];
      for (const w of words) {
        const tryLine = lines[lines.length - 1] ? `${lines[lines.length - 1]} ${w}` : w;
        if (g.measureText(tryLine).width <= 460) lines[lines.length - 1] = tryLine;
        else lines.push(w);
      }
      if (lines.length <= 2) break;
    }
    if (lines.length > 2) lines = [lines[0], `${lines.slice(1).join(' ').slice(0, 30)}…`];
    lines.forEach((line, i) => g.fillText(line, 256, 66 + (i - (lines.length - 1) / 2) * (size + 6)));

    const app = this.engine.app;
    const texture = new pc.Texture(app.graphicsDevice, { width: 512, height: 160, mipmaps: true });
    texture.setSource(canvas);
    const material = new pc.StandardMaterial();
    material.useLighting = false;
    material.emissiveMap = texture;
    material.emissive = new pc.Color(1, 1, 1);
    material.diffuse = new pc.Color(0, 0, 0);
    material.opacityMap = texture;
    material.opacityMapChannel = 'a';
    material.blendType = pc.BLEND_NORMAL;
    material.depthWrite = false;
    material.cull = pc.CULLFACE_NONE;
    material.update();

    const entity = new pc.Entity('SpeechBubble');
    entity.addComponent('render', { type: 'plane', castShadows: false, receiveShadows: false });
    entity.render.meshInstances[0].material = material;
    entity.setLocalScale(1.6, 1, 0.5);
    app.root.addChild(entity);
    this.bubbles.push({ entity, id, until: performance.now() + SAY_TIME * 1000, texture, material });
    this.placeBubble(this.bubbles[this.bubbles.length - 1]);
  }

  placeBubble(bubble) {
    const record = this.engine.entities.get(bubble.id);
    if (!record) return;
    const box = this.engine.getWorldAabb(record.entity);
    const top = box ? box.center.y + box.halfExtents.y : record.entity.getPosition().y + 1;
    const p = box ? box.center : record.entity.getPosition();
    bubble.entity.setPosition(p.x, top + 0.45, p.z);
    // Face the viewer: a plane's front is +Y, so stand it up towards the camera.
    const cam = this.engine.camera.getPosition();
    const yaw = Math.atan2(cam.x - p.x, cam.z - p.z) * pc.math.RAD_TO_DEG;
    bubble.entity.setEulerAngles(90, yaw, 0);
  }

  stepBubbles() {
    const now = performance.now();
    this.bubbles = this.bubbles.filter((b) => {
      if (now > b.until || !this.engine.entities.has(b.id)) {
        b.entity.destroy();
        b.texture?.destroy();
        return false;
      }
      this.placeBubble(b);
      return true;
    });
  }

  // ---- Sounds, made on the spot (no files to download) -------------------

  playSound(kind) {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    if (!this.audio) {
      try {
        this.audio = new AudioCtx();
      } catch {
        return;
      }
    }
    const ctx = this.audio;
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    const t = ctx.currentTime + 0.01;
    const tone = (freq, start, length, type = 'sine', volume = 0.25, slideTo = null) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, start);
      if (slideTo) osc.frequency.exponentialRampToValueAtTime(slideTo, start + length);
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(volume, start + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + length);
      osc.connect(gain).connect(ctx.destination);
      osc.start(start);
      osc.stop(start + length + 0.05);
    };
    switch (kind) {
      case 'pop':
        tone(600, t, 0.08, 'sine', 0.35, 180);
        break;
      case 'boing':
        tone(140, t, 0.45, 'triangle', 0.35, 420);
        break;
      case 'horn':
        tone(330, t, 0.35, 'sawtooth', 0.12);
        tone(415, t, 0.35, 'sawtooth', 0.1);
        break;
      case 'tada':
        tone(523, t, 0.15, 'triangle', 0.25);
        tone(659, t + 0.12, 0.15, 'triangle', 0.25);
        tone(784, t + 0.24, 0.5, 'triangle', 0.3);
        break;
      case 'boom': // a superpower's force blast
        tone(90, t, 0.6, 'sawtooth', 0.3, 35);
        tone(180, t, 0.25, 'square', 0.12, 60);
        break;
      case 'whoosh': // a dash
        tone(900, t, 0.2, 'triangle', 0.12, 250);
        break;
      case 'chime':
      default:
        tone(1046, t, 0.9, 'sine', 0.2);
        tone(1568, t + 0.05, 0.7, 'sine', 0.12);
    }
  }

  destroy() {
    this.reset();
    this.audio?.close?.().catch?.(() => {});
    this.audio = null;
  }
}

/** Hue, saturation, lightness (0..1) to [r, g, b] (0..1). */
function hslToRgb(h, s, l) {
  const k = (n) => (n + h * 12) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return [f(0), f(8), f(4)];
}
