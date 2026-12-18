// Superpowers for the character being played. Each character can have any of
// these (picked in the Player tab, saved with the world); they work while
// you play as it.
//
//   fly        Space flies up, C comes down; let go of both and it hovers
//   jump       jumps several times higher
//   speed      walks and runs several times faster
//   strength   pushes and kicks like a giant (physics.js uses its mass)
//   blast      F throws every pushable thing nearby away from it
//   dash       Q shoots it forward a few metres (it stops at walls)
//   invisible  see-through, and things with "comes near", "follow" and the
//              like don't notice it (behaviours.js)
//
// Moving (fly, jump, speed) happens in AppManager.stepCharacterMovement;
// this module has the list, the strength numbers, and the one-off powers
// (blast, dash) with their effects.

import * as pc from 'playcanvas';

export const POWERS = [
  { id: 'fly', label: 'Fly', icon: '🦅', hint: 'Hold Space to fly up, C to come down.' },
  { id: 'jump', label: 'Super jump', icon: '🦘', hint: 'Jumps several times higher.' },
  { id: 'speed', label: 'Super speed', icon: '⚡', hint: 'Walks and runs several times faster.' },
  { id: 'strength', label: 'Super strength', icon: '💪', hint: 'Pushes a car like a box and kicks things across the world.' },
  { id: 'blast', label: 'Force blast', icon: '💥', key: 'F', hint: 'Press F to throw everything pushable nearby away.' },
  { id: 'dash', label: 'Dash', icon: '💨', key: 'Q', hint: 'Press Q to shoot forward.' },
  { id: 'invisible', label: 'Invisible', icon: '👻', hint: "See-through, and other things don't notice you." }
];

export const SPEED_FACTOR = 3; // super speed: walks and runs this many times faster
export const STRENGTH_FACTOR = 40; // super strength: as heavy (and as strong a push) as 40 people
export const SUPER_JUMP = 12; // metres, at least
export const FLY_CLIMB = 5; // metres per second up or down
const BLAST_RADIUS = 7; // metres
const BLAST_SPEED = 14; // m/s given to a light thing right next to it
const BLAST_COOLDOWN = 0.8; // seconds
const DASH_DISTANCE = 6; // metres
const DASH_COOLDOWN = 0.5;
const SEE_THROUGH = 0.3; // how solid an invisible character looks

/** Tidies a list of power ids from a file or the panel. */
export function cleanPowers(list) {
  if (!Array.isArray(list)) return [];
  return POWERS.map((p) => p.id).filter((id) => list.includes(id));
}

/**
 * The one-off powers (blast, dash) and the invisible look, for an
 * AppManager. update(dt) runs every frame.
 */
export class Superpowers {
  constructor(engine) {
    this.engine = engine;
    this.cooldown = { blast: 0, dash: 0 };
    this.rings = []; // blast shockwaves: { entity, material, t }
    this.seeThrough = null; // id whose materials were made see-through
  }

  /** The powers of whoever is being played (a character, or the one you are in VR). */
  active() {
    const e = this.engine;
    const id = e.activePlayerId || (e.isInVR?.() ? e.xrHiddenId : null);
    const record = id && e.entities.get(id);
    if (!record || e.driving) return new Set();
    return new Set(record.powers || []);
  }

  has(power) {
    return this.active().has(power);
  }

  update(dt) {
    this.cooldown.blast = Math.max(0, this.cooldown.blast - dt);
    this.cooldown.dash = Math.max(0, this.cooldown.dash - dt);
    this.stepRings(dt);
    this.updateLook();
  }

  /** A power key (F, Q, or a VR controller's grip) was pressed. */
  use(power) {
    if (!this.has(power)) return false;
    if (power === 'blast') return this.blast();
    if (power === 'dash') return this.dash();
    return false;
  }

  // ---- Force blast --------------------------------------------------------

  blast() {
    if (this.cooldown.blast > 0) return false;
    this.cooldown.blast = BLAST_COOLDOWN;
    const e = this.engine;
    const centre = e.isInVR?.() ? e.camera.getPosition() : e.getCharacterPosition();
    if (!centre) return false;
    const runner = e.behaviourRunner;
    const physics = runner?.physics;
    let thrown = 0;
    if (physics?.world) {
      for (const [id, b] of physics.bodies) {
        const t = b.body.translation();
        const dx = t.x - centre.x;
        const dz = t.z - centre.z;
        const d = Math.hypot(dx, dz);
        if (d > BLAST_RADIUS) continue;
        const fall = 1 - d / BLAST_RADIUS;
        const nx = d > 1e-3 ? dx / d : 0;
        const nz = d > 1e-3 ? dz / d : 1;
        // A shove like a big collision: light things fly, heavy ones slide.
        const speed = BLAST_SPEED * fall * Math.min(1, 300 / (b.mass + 30));
        physics.push(id, { x: nx * speed, y: speed * 0.45, z: nz * speed });
        runner.hitBy(id);
        thrown += 1;
      }
    }
    this.ring(centre);
    runner?.playSound('boom');
    return thrown >= 0;
  }

  /** An expanding ring on the ground, so you can see the blast. */
  ring(centre) {
    const app = this.engine.app;
    const material = new pc.StandardMaterial();
    material.useLighting = false;
    material.emissive = new pc.Color(0.55, 0.8, 1);
    material.diffuse = new pc.Color(0, 0, 0);
    material.opacity = 0.6;
    material.blendType = pc.BLEND_ADDITIVE;
    material.depthWrite = false;
    material.cull = pc.CULLFACE_NONE;
    material.update();
    const entity = new pc.Entity('Blast');
    entity.addComponent('render', { type: 'torus', castShadows: false, receiveShadows: false });
    entity.render.meshInstances[0].material = material;
    entity.setPosition(centre.x, centre.y + 0.3, centre.z);
    entity.setLocalScale(0.5, 0.2, 0.5);
    app.root.addChild(entity);
    this.rings.push({ entity, material, t: 0 });
  }

  stepRings(dt) {
    if (!this.rings.length) return;
    this.rings = this.rings.filter((r) => {
      r.t += dt / 0.45;
      const k = Math.min(1, r.t);
      const size = 0.5 + k * BLAST_RADIUS * 2;
      r.entity.setLocalScale(size, 0.2 + k, size);
      r.material.opacity = 0.6 * (1 - k);
      r.material.update();
      if (k >= 1) {
        r.entity.destroy();
        return false;
      }
      return true;
    });
  }

  // ---- Dash ---------------------------------------------------------------

  /** Shoots the character forward, stopping at walls (like walking, only fast). */
  dash() {
    const e = this.engine;
    const id = e.activePlayerId;
    const record = id && e.entities.get(id);
    if (!record || this.cooldown.dash > 0 || e.isInVR?.()) return false;
    this.cooldown.dash = DASH_COOLDOWN;
    const ry = record.rotation[1] * pc.math.DEG_TO_RAD;
    const fx = Math.sin(ry);
    const fz = Math.cos(ry);
    const body = e.playerBody(record);
    const pos = record.entity.getPosition().clone();
    const feet = pos.y - body.feetOffset;
    const stepLen = 0.2;
    for (let s = 0; s < DASH_DISTANCE / stepLen; s++) {
      const next = e.resolveMove(pos.x, pos.z, new pc.Vec3(fx * stepLen, 0, fz * stepLen), id, feet, feet + body.height);
      if (next.x === pos.x && next.z === pos.z) break;
      pos.x = next.x;
      pos.z = next.z;
    }
    e.clampToWorld?.(pos, e.characterRadius);
    record.entity.setPosition(pos.x, pos.y, pos.z);
    e.emitTransform(id);
    e.updateCamera();
    e.behaviourRunner?.playSound('whoosh');
    return true;
  }

  // ---- Invisible: a see-through look --------------------------------------

  updateLook() {
    const e = this.engine;
    const want = this.has('invisible') ? e.activePlayerId || e.xrHiddenId : null;
    if (want === this.seeThrough) return;
    if (this.seeThrough) this.setSeeThrough(this.seeThrough, false);
    if (want) this.setSeeThrough(want, true);
    this.seeThrough = want;
  }

  setSeeThrough(id, on) {
    const record = this.engine.entities.get(id);
    for (const render of record?.entity.findComponents('render') || []) {
      for (const mi of render.meshInstances || []) {
        if (on && !mi.powerOriginal) {
          mi.powerOriginal = mi.material;
          const copy = mi.material.clone();
          copy.opacity = SEE_THROUGH;
          copy.blendType = pc.BLEND_NORMAL;
          copy.depthWrite = false;
          copy.update();
          mi.material = copy;
        } else if (!on && mi.powerOriginal) {
          mi.material.destroy?.();
          mi.material = mi.powerOriginal;
          mi.powerOriginal = null;
        }
      }
    }
  }

  destroy() {
    if (this.seeThrough) this.setSeeThrough(this.seeThrough, false);
    this.seeThrough = null;
    this.rings.forEach((r) => r.entity.destroy());
    this.rings = [];
  }
}
