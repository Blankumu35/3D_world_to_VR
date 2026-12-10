import * as pc from 'playcanvas';

/**
 * What lies past the edge of the world. Instead of a wall, the edge is a
 * shimmering curtain of light; walk through it and the world changes around
 * you: the ground becomes a softly glowing grid that goes on and on, the
 * sky turns deep violet, a mist rolls in and glowing motes float about.
 * Walk back through and everything returns to normal.
 *
 * `amount(position)` says how far into the other dimension a point is (0 at
 * the curtain or inside the world, 1 well past it); the engine uses it to
 * blend the sky, light, fog and sounds.
 */
export const DIMENSION_DEPTH = 25; // metres past the curtain until it's fully the other world
const SKIRT = 30; // metres over which the world's ground fades out past the edge

export class Otherworld {
  constructor(app) {
    this.app = app;
    this.bounds = { minX: -60, maxX: 60, minZ: -60, maxZ: 60 };
    this.time = 0;

    // The endless floor beyond the edge, just under the world's own ground.
    const gridTex = texture(app, drawGrid());
    gridTex.addressU = pc.ADDRESS_REPEAT;
    gridTex.addressV = pc.ADDRESS_REPEAT;
    const floorMat = new pc.StandardMaterial();
    floorMat.diffuse = new pc.Color(0.08, 0.06, 0.14);
    floorMat.emissiveMap = gridTex;
    floorMat.emissive = new pc.Color(0.55, 0.45, 1);
    floorMat.emissiveMapTiling = new pc.Vec2(400, 400);
    floorMat.update();
    this.floorMat = floorMat;
    this.floor = new pc.Entity('Otherworld floor');
    this.floor.addComponent('render', { type: 'plane', castShadows: false, receiveShadows: true });
    this.floor.render.meshInstances[0].material = floorMat;
    this.floor.setLocalScale(2400, 1, 2400);
    this.floor.setPosition(0, -0.05, 0);
    app.root.addChild(this.floor);

    // Just past the edge the world's ground carries on and thins away
    // (four strips that fade out), so there's no hard line where it ends.
    const fadeTex = texture(app, drawFade());
    this.skirtMat = new pc.StandardMaterial();
    this.skirtMat.diffuse = new pc.Color(0.3, 0.32, 0.36);
    this.skirtMat.opacityMap = fadeTex;
    this.skirtMat.opacityMapChannel = 'a';
    this.skirtMat.blendType = pc.BLEND_NORMAL;
    this.skirtMat.depthWrite = false;
    this.skirtMat.update();
    this.skirts = [0, 1, 2, 3].map((i) => {
      const e = new pc.Entity(`Edge fade ${i + 1}`);
      e.addComponent('render', { type: 'plane', castShadows: false, receiveShadows: true });
      e.render.meshInstances[0].material = this.skirtMat;
      app.root.addChild(e);
      return e;
    });

    // The curtain: four faint walls of light around the world's edge.
    const veilTex = texture(app, drawVeil());
    veilTex.addressU = pc.ADDRESS_REPEAT;
    this.veilMat = new pc.StandardMaterial();
    this.veilMat.diffuse = new pc.Color(0, 0, 0);
    this.veilMat.useLighting = false;
    this.veilMat.useFog = false;
    this.veilMat.emissiveMap = veilTex;
    this.veilMat.emissive = new pc.Color(0.3, 0.25, 0.45);
    this.veilMat.blendType = pc.BLEND_ADDITIVE; // dark parts of the texture add nothing
    this.veilMat.depthWrite = false;
    this.veilMat.cull = pc.CULLFACE_NONE;
    this.veilMat.update();
    this.veils = [0, 1, 2, 3].map((i) => {
      const e = new pc.Entity(`Veil ${i + 1}`);
      e.addComponent('render', { type: 'plane', castShadows: false, receiveShadows: false });
      e.render.meshInstances[0].material = this.veilMat;
      app.root.addChild(e);
      return e;
    });

    // Glowing motes floating around you on the other side.
    const moteTex = texture(app, drawMote());
    this.motes = new pc.Entity('Motes');
    this.motes.addComponent('particlesystem', {
      autoPlay: true,
      loop: true,
      numParticles: 220,
      lifetime: 7,
      rate: 0.03,
      rate2: 0.05,
      emitterShape: pc.EMITTERSHAPE_BOX,
      emitterExtents: new pc.Vec3(22, 6, 22),
      localSpace: false,
      lighting: false,
      depthWrite: false,
      blendType: pc.BLEND_ADDITIVE,
      colorMap: moteTex,
      velocityGraph: new pc.CurveSet([[0, -0.3], [0, 0.1], [0, -0.3]]),
      velocityGraph2: new pc.CurveSet([[0, 0.3], [0, 0.5], [0, 0.3]]),
      scaleGraph: new pc.Curve([0, 0.08]),
      scaleGraph2: new pc.Curve([0, 0.18]),
      colorGraph: new pc.CurveSet([[0, 0.6], [0, 0.8], [0, 1]]),
      colorGraph2: new pc.CurveSet([[0, 1], [0, 0.5], [0, 0.9]]),
      alphaGraph: new pc.Curve([0, 0, 0.2, 1, 0.8, 1, 1, 0])
    });
    this.motes.enabled = false;
    app.root.addChild(this.motes);

    this.setBounds(this.bounds);
  }

  /** The world's edge: the ground, or the places in it if they're bigger. */
  setBounds(bounds) {
    this.bounds = { ...bounds };
    const { minX, maxX, minZ, maxZ } = this.bounds;
    const w = maxX - minX;
    const d = maxZ - minZ;
    const cx = (minX + maxX) / 2;
    const cz = (minZ + maxZ) / 2;
    const H = 9;
    // A plane lies flat facing +Y; stand it up and turn it to face inwards.
    const place = (e, x, z, length, yaw) => {
      e.setPosition(x, H / 2 - 0.5, z);
      e.setEulerAngles(90, yaw, 0);
      e.setLocalScale(length, 1, H);
    };
    place(this.veils[0], cx, minZ, w, 0);
    place(this.veils[1], cx, maxZ, w, 180);
    place(this.veils[2], minX, cz, d, 90);
    place(this.veils[3], maxX, cz, d, -90);

    // The fading strips lie flat outside each edge; the fade runs outwards.
    const W = SKIRT;
    const flat = (e, x, z, length, yaw) => {
      e.setPosition(x, -0.02, z);
      e.setEulerAngles(0, yaw, 0);
      e.setLocalScale(length, 1, W);
    };
    flat(this.skirts[0], cx, minZ - W / 2, w + 2 * W, 0);
    flat(this.skirts[1], cx, maxZ + W / 2, w + 2 * W, 180);
    flat(this.skirts[2], minX - W / 2, cz, d + 2 * W, -90);
    flat(this.skirts[3], maxX + W / 2, cz, d + 2 * W, 90);
  }

  /** The fading strips match the world's ground. */
  setGroundColor(color) {
    const c = this.skirtMat.diffuse;
    if (Math.abs(c.r - color.r) + Math.abs(c.g - color.g) + Math.abs(c.b - color.b) < 0.01) return;
    this.skirtMat.diffuse = color.clone();
    this.skirtMat.update();
    this.groundColor = color.clone();
    this.glow = -1; // repaint the floor
  }

  /** 0 inside the world (or at the curtain), rising to 1 by DIMENSION_DEPTH past it. */
  amount(p) {
    const { minX, maxX, minZ, maxZ } = this.bounds;
    const out = Math.max(minX - p.x, p.x - maxX, minZ - p.z, p.z - maxZ);
    const t = Math.min(1, Math.max(0, out / DIMENSION_DEPTH));
    return t * t * (3 - 2 * t);
  }

  /** How clearly the curtain shows: faint in fog. */
  setVisibility(v) {
    this.visibility = Math.max(0, Math.min(1, v));
  }

  update(dt, cameraPos, depth) {
    this.time += dt;
    // The curtain shimmers: its light slides sideways and pulses.
    this.veilMat.emissiveMapOffset = new pc.Vec2((this.time * 0.02) % 1, 0);
    const pulse = (0.75 + 0.25 * Math.sin(this.time * 1.3)) * (this.visibility ?? 1);
    this.veilMat.emissive = new pc.Color(0.22 * pulse, 0.18 * pulse, 0.4 * pulse);
    this.veilMat.update();
    // The grid is faint from the world, and glows once you're in it.
    // From inside the world the floor beyond looks like more of the same
    // ground, with the grid barely there; in the other dimension it goes
    // dark and the grid glows.
    const glow = 0.12 + 0.88 * depth;
    if (Math.abs((this.glow ?? -1) - glow) > 0.01) {
      this.glow = glow;
      this.floorMat.emissive = new pc.Color(0.55 * glow, 0.45 * glow, 1 * glow);
      const g = this.groundColor || new pc.Color(0.3, 0.32, 0.36);
      const k = depth;
      this.floorMat.diffuse = new pc.Color(g.r + (0.08 - g.r) * k, g.g + (0.06 - g.g) * k, g.b + (0.14 - g.b) * k);
      this.floorMat.update();
    }
    // Motes only on the other side.
    const wantMotes = depth > 0.15;
    if (this.motes.enabled !== wantMotes) this.motes.enabled = wantMotes;
    if (wantMotes) this.motes.setPosition(cameraPos.x, cameraPos.y + 1, cameraPos.z);
  }
}

function texture(app, canvas) {
  const t = new pc.Texture(app.graphicsDevice, { width: canvas.width, height: canvas.height, format: pc.PIXELFORMAT_R8_G8_B8_A8, mipmaps: true });
  t.setSource(canvas);
  return t;
}

/** One tile of the glowing grid: thin bright lines on dark. */
function drawGrid() {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#05030c';
  ctx.fillRect(0, 0, 128, 128);
  ctx.strokeStyle = 'rgba(170,140,255,0.9)';
  ctx.lineWidth = 2;
  ctx.strokeRect(0, 0, 128, 128);
  ctx.strokeStyle = 'rgba(120,200,255,0.25)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(64, 0);
  ctx.lineTo(64, 128);
  ctx.moveTo(0, 64);
  ctx.lineTo(128, 64);
  ctx.stroke();
  return c;
}

/**
 * The curtain: soft vertical rays of light on black (black adds nothing,
 * as it's drawn additively), brightest near the ground, fading upwards.
 */
function drawVeil() {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 128;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, 256, 128);
  for (let i = 0; i < 70; i++) {
    const x = Math.random() * 256;
    const w = 1 + Math.random() * 5;
    const a = 0.15 + Math.random() * 0.45;
    ctx.fillStyle = `rgba(255,255,255,${a})`;
    ctx.fillRect(x, 0, w, 128);
  }
  // Darken towards the top (texture v runs top to bottom of the canvas).
  const fade = ctx.createLinearGradient(0, 0, 0, 128);
  fade.addColorStop(0, 'rgba(0,0,0,1)');
  fade.addColorStop(0.6, 'rgba(0,0,0,0.5)');
  fade.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = fade;
  ctx.fillRect(0, 0, 256, 128);
  return c;
}

/** Opaque at one end, see-through at the other, for the ground's fade. */
function drawFade() {
  const c = document.createElement('canvas');
  c.width = 4;
  c.height = 64;
  const ctx = c.getContext('2d');
  const g = ctx.createLinearGradient(0, 0, 0, 64);
  g.addColorStop(0, 'rgba(255,255,255,0)');
  g.addColorStop(1, 'rgba(255,255,255,1)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 4, 64);
  return c;
}

function drawMote() {
  const c = document.createElement('canvas');
  c.width = c.height = 32;
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(16, 16, 0, 16, 16, 16);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.3, 'rgba(255,255,255,0.6)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 32, 32);
  return c;
}
