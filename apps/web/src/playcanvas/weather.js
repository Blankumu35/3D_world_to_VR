import * as pc from 'playcanvas';

/**
 * Weather: clouds drifting overhead, rain, snow, fog, and storms with
 * lightning. Everything is made here (no image or model files): clouds are
 * clumps of soft spheres, rain and snow are particle systems that follow
 * the camera, so it's always raining (or snowing) wherever you are.
 *
 * The engine reads `state()` to darken the light, grey the sky and set the
 * fog (see AppManager.applyAtmosphere); this module only draws the weather
 * itself.
 */

export const WEATHER_TYPES = ['clear', 'cloudy', 'rain', 'storm', 'snow', 'fog'];

// How each kind of weather looks.
//   clouds: how many; cloudShade: 1 white .. 0 dark grey
//   overcast: 0 sunny .. 1 heavy (dims the sun and greys the sky)
//   fogNear/fogFar: metres where fog starts and where it's complete
const LOOKS = {
  clear: { clouds: 5, cloudShade: 1, overcast: 0, fogNear: 70, fogFar: 340 },
  cloudy: { clouds: 22, cloudShade: 0.85, overcast: 0.45, fogNear: 55, fogFar: 300 },
  rain: { clouds: 26, cloudShade: 0.55, overcast: 0.7, fogNear: 30, fogFar: 230 },
  storm: { clouds: 30, cloudShade: 0.35, overcast: 0.9, fogNear: 20, fogFar: 170 },
  snow: { clouds: 22, cloudShade: 0.9, overcast: 0.55, fogNear: 25, fogFar: 200 },
  fog: { clouds: 0, cloudShade: 0.9, overcast: 0.5, fogNear: 2, fogFar: 45 }
};

const MAX_CLOUDS = 30;
const CLOUD_RANGE = 120; // clouds stay within this of the camera (inside the sky dome)

export class Weather {
  constructor(app) {
    this.app = app;
    this.type = 'clear';
    this.flash = 0; // lightning brightness, fades
    this.nextFlash = 5;
    this.onThunder = null;
    this.wind = new pc.Vec3(1.2, 0, 0.5);

    this.cloudMaterial = new pc.StandardMaterial();
    this.cloudMaterial.diffuse = new pc.Color(1, 1, 1);
    this.cloudMaterial.emissive = new pc.Color(0.35, 0.35, 0.38);
    this.cloudMaterial.useFog = false; // stay visible in the distance
    this.cloudMaterial.update();

    this.cloudRoot = new pc.Entity('Clouds');
    app.root.addChild(this.cloudRoot);
    this.clouds = [];
    for (let i = 0; i < MAX_CLOUDS; i++) this.clouds.push(this.makeCloud(i));

    this.rain = this.makePrecipitation('Rain', {
      numParticles: 3500,
      lifetime: 1.1,
      rate: 0.0003,
      speed: 20,
      size: 0.04,
      stretch: 0.06,
      map: drawStreak(),
      opacity: 0.55
    });
    this.snow = this.makePrecipitation('Snow', {
      numParticles: 3000,
      lifetime: 8,
      rate: 0.0025,
      speed: 1.4,
      size: 0.12,
      stretch: 0,
      map: drawFlake(),
      opacity: 0.9,
      drift: 0.8,
      // Slow flakes start all through a tall column, so there are some at
      // eye level straight away instead of only far overhead.
      column: 16
    });
    this.setType('clear');
  }

  /** A clump of 4–7 flattened spheres. */
  makeCloud(i) {
    const cloud = new pc.Entity(`Cloud ${i + 1}`);
    const puffs = 4 + Math.floor(Math.random() * 4);
    for (let p = 0; p < puffs; p++) {
      const puff = new pc.Entity('puff');
      puff.addComponent('render', { type: 'sphere', castShadows: false, receiveShadows: false });
      puff.render.meshInstances[0].material = this.cloudMaterial;
      const s = 6 + Math.random() * 7;
      puff.setLocalScale(s * 1.4, s * 0.6, s);
      puff.setLocalPosition((p - puffs / 2) * 5 + Math.random() * 3, Math.random() * 2.5, Math.random() * 6 - 3);
      cloud.addChild(puff);
    }
    const size = 0.7 + Math.random() * 0.8;
    cloud.setLocalScale(size, size, size);
    cloud.setPosition((Math.random() * 2 - 1) * CLOUD_RANGE, 45 + Math.random() * 20, (Math.random() * 2 - 1) * CLOUD_RANGE);
    this.cloudRoot.addChild(cloud);
    return cloud;
  }

  makePrecipitation(name, o) {
    const e = new pc.Entity(name);
    const tex = new pc.Texture(this.app.graphicsDevice, { width: o.map.width, height: o.map.height, format: pc.PIXELFORMAT_R8_G8_B8_A8 });
    tex.setSource(o.map);
    const drift = o.drift || 0.15;
    e.addComponent('particlesystem', {
      autoPlay: true,
      loop: true,
      preWarm: true,
      numParticles: o.numParticles,
      lifetime: o.lifetime,
      rate: o.rate,
      rate2: o.rate,
      emitterShape: pc.EMITTERSHAPE_BOX,
      emitterExtents: new pc.Vec3(o.column ? 40 : 50, o.column || 2, o.column ? 40 : 50),
      localSpace: false,
      lighting: false,
      depthWrite: false,
      blendType: pc.BLEND_NORMAL,
      stretch: o.stretch,
      alignToMotion: o.stretch > 0,
      colorMap: tex,
      velocityGraph: new pc.CurveSet([[0, -drift], [0, -o.speed], [0, -drift]]),
      velocityGraph2: new pc.CurveSet([[0, drift], [0, -o.speed * 1.15], [0, drift]]),
      scaleGraph: new pc.Curve([0, o.size]),
      scaleGraph2: new pc.Curve([0, o.size * 1.4]),
      alphaGraph: new pc.Curve([0, 0, 0.1, o.opacity, 0.9, o.opacity, 1, 0])
    });
    e.enabled = false;
    this.app.root.addChild(e);
    return e;
  }

  setType(type) {
    this.type = WEATHER_TYPES.includes(type) ? type : 'clear';
    const look = LOOKS[this.type];
    this.clouds.forEach((c, i) => (c.enabled = i < look.clouds));
    const shade = look.cloudShade;
    this.cloudMaterial.diffuse = new pc.Color(shade, shade, shade * 1.02);
    this.cloudMaterial.emissive = new pc.Color(0.3 * shade, 0.3 * shade, 0.33 * shade);
    this.cloudMaterial.update();
    this.setPrecipitation(this.rain, this.type === 'rain' || this.type === 'storm');
    this.setPrecipitation(this.snow, this.type === 'snow');
    this.flash = 0;
  }

  setPrecipitation(entity, on) {
    if (entity.enabled === on) return;
    entity.enabled = on;
    if (on) entity.particlesystem.reset?.();
  }

  /** What the rest of the world needs to look right: light, sky and fog. */
  state() {
    const look = LOOKS[this.type];
    return { overcast: look.overcast, fogNear: look.fogNear, fogFar: look.fogFar, flash: this.flash, raining: this.rain.enabled, snowing: this.snow.enabled, type: this.type };
  }

  /** Moves the weather with the camera; returns true while lightning is fading (the light needs updating). */
  update(dt, cameraPos) {
    // Rain and snow fall around the camera.
    const above = new pc.Vec3(cameraPos.x, cameraPos.y + 14, cameraPos.z);
    if (this.rain.enabled) this.rain.setPosition(above);
    if (this.snow.enabled) this.snow.setPosition(cameraPos.x, cameraPos.y + 5, cameraPos.z);

    // Clouds drift with the wind and wrap around to stay overhead.
    const windStrength = this.type === 'storm' ? 4 : this.type === 'clear' ? 0.8 : 1.6;
    for (const c of this.clouds) {
      if (!c.enabled) continue;
      const p = c.getPosition();
      let x = p.x + this.wind.x * windStrength * dt;
      let z = p.z + this.wind.z * windStrength * dt;
      if (x - cameraPos.x > CLOUD_RANGE) x -= 2 * CLOUD_RANGE;
      if (x - cameraPos.x < -CLOUD_RANGE) x += 2 * CLOUD_RANGE;
      if (z - cameraPos.z > CLOUD_RANGE) z -= 2 * CLOUD_RANGE;
      if (z - cameraPos.z < -CLOUD_RANGE) z += 2 * CLOUD_RANGE;
      c.setPosition(x, p.y, z);
    }

    // Lightning in a storm: a flash, then thunder a moment later.
    let changed = false;
    if (this.type === 'storm') {
      this.nextFlash -= dt;
      if (this.nextFlash <= 0) {
        this.flash = 1;
        this.nextFlash = 5 + Math.random() * 10;
        const distance = 0.6 + Math.random() * 2.2; // seconds until the thunder
        this.onThunder?.(distance);
      }
    }
    if (this.flash > 0) {
      // Flickers as it fades.
      this.flash = Math.max(0, this.flash - dt * 4) * (Math.random() < 0.2 ? 0.4 : 1);
      changed = true;
    }
    return changed;
  }
}

/** A thin, soft, vertical streak for a raindrop. */
function drawStreak() {
  const c = document.createElement('canvas');
  c.width = 8;
  c.height = 32;
  const ctx = c.getContext('2d');
  const g = ctx.createLinearGradient(0, 0, 0, 32);
  g.addColorStop(0, 'rgba(200,215,235,0)');
  g.addColorStop(0.5, 'rgba(210,225,245,0.9)');
  g.addColorStop(1, 'rgba(200,215,235,0)');
  ctx.fillStyle = g;
  ctx.fillRect(3, 0, 2, 32);
  return c;
}

/** A soft round snowflake. */
function drawFlake() {
  const c = document.createElement('canvas');
  c.width = 32;
  c.height = 32;
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(16, 16, 0, 16, 16, 16);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.5, 'rgba(255,255,255,0.8)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 32, 32);
  return c;
}
