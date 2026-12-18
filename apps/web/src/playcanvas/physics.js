// Physics while a world is played, using Rapier (a WebAssembly physics
// engine, loaded only when a world has something that uses it).
//
// Each thing chooses one of three, in the panel ("When it's bumped"):
//   (none)    stays put: other things bump into it, it doesn't move
//   'push'    can be pushed: falls, slides and tips over, a box shape
//   'bouncy'  a ball: rolls and bounces
//
// People and animals (AppManager.isLiving) can be knocked over too, but
// once they've lain still for a moment they get back up on their feet.
//
// Momentum: every thing has a mass from its size and kind (massFor), and
// so do the movers: the player (a 70 kg capsule that follows the character,
// or the headset in VR), each VR hand, and a car being driven. When a mover
// runs into something it gives it the push a collision of those two masses
// at that speed would (a running person sends a ball flying but barely
// rocks a car; a car at speed sends a box tumbling), hitting it at the
// mover's height so tall things tip over. Leaning on something is a steady
// push no stronger than a person's (or an engine's), so a box slides and a
// parked car doesn't. Things too heavy to push stop the player like a wall.
// Between things, Rapier itself keeps momentum. Places are solid using
// their own triangles; everything else is a box. Like behaviours, physics
// only runs while the world is played, and stopping puts every thing back.

import * as pc from 'playcanvas';
import { collectTriangles } from './collisionShape.js';

export const PHYSICS_MODES = ['push', 'bouncy'];

import { STRENGTH_FACTOR } from './superpowers.js';

const PLAYER_MASS = 70; // kg
const HAND_MASS = 3; // kg: about what an arm puts behind a swat
const VEHICLE_MASS = 1100; // kg: a car being driven
const PUSH_FORCE = 450; // newtons: a strong, steady push by a person
const ENGINE_FORCE = 9000; // newtons: a car pushing something along
export const HEAVY_FACTOR = 4; // things this many times the player's mass block the player
const PLAYER_RADIUS = 0.3;
const PLAYER_HALF = 0.5; // half the straight part of the capsule
const HAND_RADIUS = 0.07;
const FALLEN_TILT = 0.6; // radians (about 35 degrees) from upright counts as knocked over
const LIE_STILL = 1.2; // seconds lying fairly still before getting up
const GET_UP_TIME = 0.8; // seconds to get back on its feet

let rapierPromise = null;
/** Loads Rapier once, the first time a played world needs it. */
export function loadRapier() {
  rapierPromise ||= import('@dimforge/rapier3d-compat').then(async (mod) => {
    const R = mod.default || mod;
    await R.init();
    return R;
  });
  return rapierPromise;
}

/**
 * A believable mass (kg) for a thing from its box (half sizes `h`): real
 * shapes fill about a third of their box. People and animals are about as
 * dense as water; balls are mostly air.
 */
export function massFor(h, { bouncy = false, living = false } = {}) {
  let m;
  if (bouncy) {
    const r = Math.max(h.x, h.y, h.z);
    m = 80 * (4 / 3) * Math.PI * r ** 3;
  } else {
    const box = 8 * h.x * h.y * h.z;
    m = (living ? 250 : 105) * box;
  }
  return Math.min(3000, Math.max(0.2, m));
}

export class Physics {
  constructor(engine) {
    this.engine = engine;
    this.R = null;
    this.world = null;
    this.bodies = new Map(); // id -> { body, collider, offset: pc.Vec3, baseRot: pc.Quat, start: { pos, rot } }
    this.colliderOwner = new Map(); // collider handle -> id ('' for places and the ground)
    this.player = null;
    this.hands = [];
    // Things that push others by momentum: { body, collider, mass, force, prev, vel, touching: Set }
    this.movers = [];
    this.starting = false;
    this.generation = 0;
    this.onHit = null; // (idA, idB) when two things start touching
  }

  /** Is anything in the world set to use physics? */
  wanted() {
    for (const record of this.engine.entities.values()) if (record.physics) return true;
    return false;
  }

  isDynamic(id) {
    return this.bodies.has(id);
  }

  /** Starts the physics world (async: Rapier may need loading first). */
  async start() {
    if (this.world || this.starting || !this.wanted()) return;
    this.starting = true;
    const generation = ++this.generation;
    let R;
    try {
      R = await loadRapier();
    } catch (err) {
      console.warn('[physics] could not load Rapier:', err);
      this.starting = false;
      return;
    }
    this.starting = false;
    // Play stopped while it was loading.
    if (generation !== this.generation) return;
    this.R = R;
    this.world = new R.World({ x: 0, y: -9.81, z: 0 });
    this.events = new R.EventQueue(true);
    this.build();
  }

  build() {
    const { R, world, engine } = this;
    // The ground everything stands on (the app's ground is at y = 0).
    const ground = world.createCollider(R.ColliderDesc.cuboid(500, 0.5, 500).setTranslation(0, -0.5, 0));
    this.colliderOwner.set(ground.handle, '');

    engine.entities.forEach((record, id) => {
      if (!record.entity.enabled) return;
      if (record.type === 'environment') {
        this.addPlace(record);
        return;
      }
      if (id === engine.activePlayerId || engine.driving?.vehicleId === id) return;
      const box = engine.getWorldAabb(record.entity);
      if (!box || box.halfExtents.lengthSq() < 1e-8) return;
      const c = box.center;
      const h = box.halfExtents;
      // Wanderers walk about by themselves, so they're not pushed about.
      if (record.physics && !record.wander) {
        const bouncy = record.physics === 'bouncy';
        const desc = R.RigidBodyDesc.dynamic().setTranslation(c.x, c.y, c.z).setCanSleep(true);
        const body = world.createRigidBody(desc);
        const shape = bouncy
          ? R.ColliderDesc.ball(Math.max(h.x, h.y, h.z))
          : R.ColliderDesc.cuboid(Math.max(h.x, 0.02), Math.max(h.y, 0.02), Math.max(h.z, 0.02));
        const living = engine.isLiving(record);
        const mass = massFor(h, { bouncy, living });
        shape
          .setRestitution(bouncy ? 0.75 : living ? 0.05 : 0.2)
          .setFriction(bouncy ? 0.4 : living ? 0.7 : 0.5)
          .setMass(mass)
          .setActiveEvents(R.ActiveEvents.COLLISION_EVENTS);
        const collider = world.createCollider(shape, body);
        // A little air drag and rolling loss, so things coast and then stop.
        body.setAngularDamping(bouncy ? 0.15 : 0.3);
        body.setLinearDamping(0.05);
        const pos = record.entity.getPosition();
        this.bodies.set(id, {
          body,
          collider,
          offset: new pc.Vec3(pos.x - c.x, pos.y - c.y, pos.z - c.z),
          living,
          // A bouncy thing is a ball, whatever it looks like: it rolls, it
          // doesn't get up.
          getsUp: living && !bouncy,
          mass,
          restitution: bouncy ? 0.75 : living ? 0.05 : 0.2,
          halfHeight: bouncy ? Math.max(h.x, h.y, h.z) : Math.max(h.y, 0.02),
          down: 0,
          gettingUp: null,
          baseRot: record.entity.getRotation().clone(),
          start: { pos: record.entity.getLocalPosition().clone(), rot: record.entity.getLocalRotation().clone() }
        });
        this.colliderOwner.set(collider.handle, id);
      } else {
        // Everything else: a solid box things bump into.
        const collider = world.createCollider(
          R.ColliderDesc.cuboid(Math.max(h.x, 0.02), Math.max(h.y, 0.02), Math.max(h.z, 0.02))
            .setTranslation(c.x, c.y, c.z)
            .setActiveEvents(R.ActiveEvents.COLLISION_EVENTS)
        );
        this.colliderOwner.set(collider.handle, id);
      }
    });

    // The player: a capsule that follows the character each frame and
    // pushes things by momentum (see pushByMomentum). It's a sensor: the
    // physics engine only reports what it touches.
    const playerBody = world.createRigidBody(R.RigidBodyDesc.kinematicPositionBased());
    const playerCollider = world.createCollider(
      R.ColliderDesc.capsule(PLAYER_HALF, PLAYER_RADIUS + 0.08).setSensor(true).setActiveCollisionTypes(R.ActiveCollisionTypes.DEFAULT | R.ActiveCollisionTypes.KINEMATIC_FIXED),
      playerBody
    );
    this.player = playerBody;
    this.movers.push({ kind: 'player', body: playerBody, collider: playerCollider, mass: PLAYER_MASS, force: PUSH_FORCE, prev: null, vel: { x: 0, y: 0, z: 0 }, touching: new Set() });
    this.placePlayer(true);
  }

  /** A place is solid using its own triangles (from its model). */
  addPlace(record) {
    const { R, world } = this;
    const input = collectTriangles(record.entity);
    if (!input || input.tris.length < 9) return;
    const origin = record.entity.getPosition();
    const vertices = input.tris;
    const indices = new Uint32Array(vertices.length / 3);
    for (let i = 0; i < indices.length; i++) indices[i] = i;
    try {
      const collider = world.createCollider(R.ColliderDesc.trimesh(vertices, indices).setTranslation(origin.x, origin.y, origin.z));
      this.colliderOwner.set(collider.handle, '');
    } catch (err) {
      console.warn('[physics] place left out:', err);
    }
  }

  /** Where the player's capsule (and, in VR, hands) should be now. */
  placePlayer(teleport = false) {
    const engine = this.engine;
    let feet;
    if (engine.isInVR?.() || engine.readOnly) {
      const head = engine.camera.getPosition();
      feet = { x: head.x, y: Math.max(0, head.y - 1.6), z: head.z };
    } else {
      const p = engine.getCharacterPosition?.();
      if (!p) return;
      feet = { x: p.x, y: p.y, z: p.z };
    }
    const t = { x: feet.x, y: feet.y + PLAYER_HALF + PLAYER_RADIUS, z: feet.z };
    if (teleport) this.player.setTranslation(t, true);
    else this.player.setNextKinematicTranslation(t);

    // VR hands: small balls at each controller.
    if (engine.isInVR?.()) {
      const sources = engine.app.xr?.input?.inputSources || [];
      while (this.hands.length < sources.length) {
        const body = this.world.createRigidBody(this.R.RigidBodyDesc.kinematicPositionBased());
        const collider = this.world.createCollider(this.R.ColliderDesc.ball(HAND_RADIUS).setSensor(true), body);
        this.hands.push(body);
        this.movers.push({ kind: 'hand', body, collider, mass: HAND_MASS, force: 60, prev: null, vel: { x: 0, y: 0, z: 0 }, touching: new Set() });
      }
      sources.forEach((source, i) => {
        const p = source.getPosition?.() || source.getOrigin?.();
        if (p) this.hands[i].setNextKinematicTranslation({ x: p.x, y: p.y, z: p.z });
      });
    }
  }

  step(dt) {
    if (!this.world) return;
    this.placePlayer();
    this.placeVehicle();
    this.stepGettingUp(dt);
    this.world.timestep = Math.min(Math.max(dt, 1 / 120), 1 / 30);
    this.world.step(this.events);
    this.pushByMomentum(this.world.timestep, dt);
    // Things that started touching: tell the behaviours ("something hits it").
    this.events.drainCollisionEvents((h1, h2, started) => {
      if (!started) return;
      const a = this.colliderOwner.get(h1);
      const b = this.colliderOwner.get(h2);
      if (a === undefined || b === undefined) return; // the player or a hand
      this.onHit?.(a, b);
    });
    // Move each thing's model to its body.
    const q = new pc.Quat();
    const off = new pc.Vec3();
    for (const [id, b] of this.bodies) {
      const record = this.engine.entities.get(id);
      if (!record) continue;
      const t = b.body.translation();
      const r = b.body.rotation();
      q.set(r.x, r.y, r.z, r.w);
      q.transformVector(b.offset, off);
      record.entity.setPosition(t.x + off.x, t.y + off.y, t.z + off.z);
      record.entity.setRotation(new pc.Quat().mul2(q, b.baseRot));
      // Fell off the edge of the world: back to where it started.
      if (t.y < -50) {
        b.body.setTranslation({ x: b.start.pos.x, y: b.start.pos.y + 2, z: b.start.pos.z }, true);
        b.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
      }
    }
  }

  /**
   * A car being driven is a mover too (a heavy one): a sensor box the size
   * of the car that follows it.
   */
  placeVehicle() {
    const { R, world, engine } = this;
    const id = engine.driving?.vehicleId || null;
    let mover = this.movers.find((m) => m.kind === 'vehicle');
    if (mover && mover.id !== id) {
      world.removeRigidBody(mover.body);
      this.movers = this.movers.filter((m) => m !== mover);
      mover = null;
    }
    if (!id) return;
    const record = engine.entities.get(id);
    const box = record && engine.getWorldAabb(record.entity);
    if (!box) return;
    if (!mover) {
      const body = world.createRigidBody(R.RigidBodyDesc.kinematicPositionBased().setTranslation(box.center.x, box.center.y, box.center.z));
      const h = box.halfExtents;
      const collider = world.createCollider(R.ColliderDesc.cuboid(h.x + 0.05, h.y, h.z + 0.05).setSensor(true), body);
      mover = { kind: 'vehicle', id, body, collider, mass: VEHICLE_MASS, force: ENGINE_FORCE, prev: null, vel: { x: 0, y: 0, z: 0 }, touching: new Set() };
      this.movers.push(mover);
    }
    mover.body.setNextKinematicTranslation({ x: box.center.x, y: box.center.y, z: box.center.z });
  }

  /** The velocity a mover is going at (or, for the player, trying to). */
  moverVelocity(m, dt) {
    const t = m.body.nextTranslation?.() || m.body.translation();
    const v = m.prev ? { x: (t.x - m.prev.x) / dt, y: (t.y - m.prev.y) / dt, z: (t.z - m.prev.z) / dt } : { x: 0, y: 0, z: 0 };
    m.prev = { x: t.x, y: t.y, z: t.z };
    // Leaning on something it can't move, the player isn't going anywhere
    // but is still pushing: use the speed it's trying to walk at.
    if (m.kind === 'player' && !this.engine.isInVR?.() && !this.engine.readOnly) {
      const want = this.engine.moveVelocity;
      if (want && Math.hypot(want.x, want.z) > Math.hypot(v.x, v.z)) return { x: want.x, y: v.y, z: want.z };
    }
    return v;
  }

  /**
   * Movers hitting things: each pair touching now gets the impulse of a
   * collision between their masses (or, while it keeps touching, a steady
   * push no stronger than the mover's force), at the mover's height.
   */
  pushByMomentum(dt, frameDt = dt) {
    const world = this.world;
    // Super strength: the player (and VR hands) push like STRENGTH_FACTOR people.
    const strong = this.strength();
    for (const m of this.movers) {
      if (m.kind === 'player' || m.kind === 'hand') {
        m.baseMass ??= m.mass;
        m.baseForce ??= m.force;
        m.mass = m.baseMass * strong;
        // Pushing 3 tonnes along takes ~40 kN against the ground's friction.
        m.force = m.baseForce * strong * (strong > 1 ? 5 : 1);
      }
      // Speed from how far it moved this frame (the real frame time, not the
      // physics step's, which is capped).
      const vm = this.moverVelocity(m, Math.max(frameDt, 1e-3));
      m.vel = vm;
      const centre = m.body.translation();
      const nowTouching = new Set();
      world.intersectionPairsWith(m.collider, (other) => {
        const id = this.colliderOwner.get(other.handle);
        const b = id && this.bodies.get(id);
        if (!b || b.gettingUp) return;
        nowTouching.add(other.handle);
        const p = b.body.translation();
        // Pushing away from the mover, along the ground (and a little up for
        // something small, like a kicked ball).
        let nx = p.x - centre.x;
        let nz = p.z - centre.z;
        const len = Math.hypot(nx, nz);
        if (len < 1e-4) return;
        nx /= len;
        nz /= len;
        // Only what the mover is heading into (not something it has already
        // passed, which would be shoved backwards).
        if (vm.x * nx + vm.z * nz <= 0) return;
        const vb = b.body.linvel();
        const closing = (vm.x - vb.x) * nx + (vm.z - vb.z) * nz;
        if (closing <= 0.05) return;
        const reduced = (m.mass * b.mass) / (m.mass + b.mass);
        const first = !m.touching.has(other.handle);
        const j = first ? reduced * (1 + b.restitution) * closing : Math.min(reduced * closing, m.force * dt);
        // Where it's hit: at the mover's middle, within the thing's height.
        const aabb = this.engine.getWorldAabb(this.engine.entities.get(id)?.entity);
        const lo = aabb ? aabb.center.y - aabb.halfExtents.y : p.y;
        const hi = aabb ? aabb.center.y + aabb.halfExtents.y : p.y;
        const hitY = Math.min(hi, Math.max(lo, centre.y));
        const lift = b.mass < m.mass * 0.2 ? 0.25 : 0;
        b.body.applyImpulseAtPoint({ x: nx * j, y: j * lift, z: nz * j }, { x: p.x - nx * 0.05, y: hitY, z: p.z - nz * 0.05 }, true);
      });
      m.touching = nowTouching;
    }
  }

  /** How many people's strength the player has (1, or more with super strength). */
  strength() {
    return this.engine.superpowers?.has('strength') ? STRENGTH_FACTOR : 1;
  }

  /** Too heavy for the player to push: it stops them like a wall. */
  isHeavy(id) {
    const b = this.bodies.get(id);
    return !!b && b.mass > PLAYER_MASS * this.strength() * HEAVY_FACTOR;
  }

  /**
   * People and animals that have been knocked over get back up: lying
   * tipped over and fairly still for LIE_STILL seconds, they're lifted
   * upright (keeping the way they face) onto the ground under them, then
   * let go again.
   */
  stepGettingUp(dt) {
    const { R } = this;
    for (const [id, b] of this.bodies) {
      if (!b.getsUp) continue;
      const body = b.body;
      if (b.gettingUp) {
        const g = b.gettingUp;
        g.t = Math.min(1, g.t + dt / GET_UP_TIME);
        const k = g.t * g.t * (3 - 2 * g.t);
        const rot = new pc.Quat().slerp(g.fromRot, g.toRot, k);
        body.setNextKinematicRotation({ x: rot.x, y: rot.y, z: rot.z, w: rot.w });
        body.setNextKinematicTranslation({
          x: g.from.x + (g.to.x - g.from.x) * k,
          y: g.from.y + (g.to.y - g.from.y) * k + Math.sin(Math.PI * k) * 0.15,
          z: g.from.z + (g.to.z - g.from.z) * k
        });
        if (g.t >= 1) {
          body.setBodyType(R.RigidBodyType.Dynamic, true);
          body.setLinvel({ x: 0, y: 0, z: 0 }, true);
          body.setAngvel({ x: 0, y: 0, z: 0 }, true);
          b.gettingUp = null;
          b.down = 0;
        }
        continue;
      }
      const r = body.rotation();
      const q = new pc.Quat(r.x, r.y, r.z, r.w);
      const up = q.transformVector(pc.Vec3.UP, new pc.Vec3());
      const tilt = Math.acos(Math.max(-1, Math.min(1, up.y)));
      const v = body.linvel();
      const still = Math.hypot(v.x, v.y, v.z) < 0.6;
      b.down = tilt > FALLEN_TILT && still ? b.down + dt : 0;
      if (b.down < LIE_STILL) continue;

      // Upright, facing the way it faces now.
      const fwd = q.transformVector(pc.Vec3.FORWARD, new pc.Vec3());
      if (Math.abs(fwd.y) > 0.9) q.transformVector(pc.Vec3.UP, fwd); // lying face down: use its head's direction
      const yaw = Math.atan2(-fwd.x, -fwd.z) * pc.math.RAD_TO_DEG;
      const toRot = new pc.Quat().setFromEulerAngles(0, yaw, 0);
      // Feet on the ground under it (not on itself).
      const t = body.translation();
      let groundY = 0;
      const ray = new R.Ray({ x: t.x, y: t.y + b.halfHeight * 2 + 0.5, z: t.z }, { x: 0, y: -1, z: 0 });
      const hit = this.world.castRay(ray, 100, true, undefined, undefined, b.collider, body);
      if (hit) groundY = t.y + b.halfHeight * 2 + 0.5 - hit.timeOfImpact;
      b.gettingUp = {
        t: 0,
        from: { x: t.x, y: t.y, z: t.z },
        to: { x: t.x, y: groundY + b.halfHeight + 0.01, z: t.z },
        fromRot: q.clone(),
        toRot
      };
      body.setBodyType(R.RigidBodyType.KinematicPositionBased, true);
      this.onGetUp?.(id);
    }
  }

  /**
   * A kick from the player (a click): a 70 kg person's foot at `speed`
   * m/s, by momentum, so a ball flies and a car barely moves.
   */
  kick(id, dir, speed = 6) {
    const b = this.bodies.get(id);
    if (!b) return false;
    const len = Math.hypot(dir.x, dir.z) || 1;
    const mass = PLAYER_MASS * this.strength();
    const reduced = (mass * b.mass) / (mass + b.mass);
    const j = reduced * (1 + b.restitution) * speed;
    b.body.applyImpulse({ x: (dir.x / len) * j, y: j * 0.35, z: (dir.z / len) * j }, true);
    return true;
  }

  /** A shove (m/s added, whatever its mass) to a thing: behaviours' hops and launches. */
  push(id, { x = 0, y = 0, z = 0 }) {
    const b = this.bodies.get(id);
    if (!b) return false;
    const mass = b.body.mass();
    b.body.applyImpulse({ x: x * mass, y: y * mass, z: z * mass }, true);
    b.body.applyTorqueImpulse({ x: (Math.random() - 0.5) * mass * 0.3, y: (Math.random() - 0.5) * mass * 0.3, z: (Math.random() - 0.5) * mass * 0.3 }, true);
    return true;
  }

  /** Where a thing started this play (for saving and undo while playing). */
  startPosition(id) {
    const b = this.bodies.get(id);
    if (!b) return null;
    const parent = this.engine.entities.get(id)?.entity.parent;
    if (!parent || parent === this.engine.app.root) return b.start.pos.clone();
    return parent.getWorldTransform().transformPoint(b.start.pos, new pc.Vec3());
  }

  /** Stops physics and puts every thing back where it started. */
  stop() {
    this.generation += 1;
    this.starting = false;
    for (const [id, b] of this.bodies) {
      const record = this.engine.entities.get(id);
      if (!record) continue;
      record.entity.setLocalPosition(b.start.pos);
      record.entity.setLocalRotation(b.start.rot);
    }
    this.bodies.clear();
    this.colliderOwner.clear();
    this.hands = [];
    this.movers = [];
    this.player = null;
    this.world?.free();
    this.events?.free();
    this.world = null;
    this.events = null;
  }
}
