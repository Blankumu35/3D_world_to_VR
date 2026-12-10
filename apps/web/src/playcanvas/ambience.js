/**
 * Nature sounds for the world, made on the spot with the Web Audio API: no
 * sound files, no downloads, nothing to pay for.
 *
 *   - wind: soft filtered noise that rises and falls;
 *   - birdsong by day: short chirps, trills and whistles from either side;
 *   - crickets at night;
 *   - footsteps while you walk as a character, and an engine hum while you
 *     drive or fly;
 *   - rain, and thunder after lightning (setWeather, thunder);
 *   - past the world's edge, a low dreamy hum, as nature fades away
 *     (setDimension).
 *
 * Day and night follow the world's time of day (setTimeOfDay), fading into
 * each other around sunrise and sunset. Browsers only allow sound after the
 * user has clicked or pressed a key, so it starts on the first one.
 */
export class Ambience {
  constructor() {
    this.enabled = false;
    this.volume = 0.5;
    this.hour = 12;
    this.ctx = null;
    this.timer = null;
    this.nextBird = 0;
    this.nextCricket = [];
    this.stepClock = 0;
    this.weather = 'clear';
    this.dimension = 0;
    this.unlock = () => this.start();
    window.addEventListener('pointerdown', this.unlock);
    window.addEventListener('keydown', this.unlock);
  }

  setEnabled(on) {
    this.enabled = !!on;
    if (this.enabled) this.start();
    this.applyVolume();
  }

  setVolume(v) {
    this.volume = Math.max(0, Math.min(1, Number(v) || 0));
    this.applyVolume();
  }

  setWeather(type) {
    this.weather = type || 'clear';
  }

  /** 0 in the world, 1 deep in the other dimension. */
  setDimension(d) {
    this.dimension = Math.max(0, Math.min(1, d));
  }

  setTimeOfDay(hour) {
    this.hour = ((Number(hour) % 24) + 24) % 24;
  }

  /** 1 in full day, 0 at night, in between around sunrise and sunset. */
  daylight() {
    const h = this.hour;
    const ramp = (x, a, b) => Math.max(0, Math.min(1, (x - a) / (b - a)));
    return Math.min(ramp(h, 5, 7), 1 - ramp(h, 18.5, 20.5));
  }

  /** Builds the sound graph once the browser lets us. */
  start() {
    if (!this.enabled) return;
    if (this.ctx) {
      if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
      return;
    }
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    try {
      this.ctx = new AudioCtx();
    } catch {
      return;
    }
    const ctx = this.ctx;
    this.master = ctx.createGain();
    this.master.gain.value = 0;
    this.master.connect(ctx.destination);

    // A few seconds of noise, looped, shared by wind, footsteps and engine.
    const len = ctx.sampleRate * 3;
    this.noise = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = this.noise.getChannelData(0);
    let brown = 0;
    for (let i = 0; i < len; i++) {
      brown = (brown + 0.02 * (Math.random() * 2 - 1)) / 1.02; // softer than white noise
      data[i] = brown * 3.5;
    }

    // Wind: filtered noise whose loudness drifts.
    const wind = ctx.createBufferSource();
    wind.buffer = this.noise;
    wind.loop = true;
    const windFilter = ctx.createBiquadFilter();
    windFilter.type = 'bandpass';
    windFilter.frequency.value = 500;
    windFilter.Q.value = 0.6;
    this.windGain = ctx.createGain();
    this.windGain.gain.value = 0.15;
    wind.connect(windFilter).connect(this.windGain).connect(this.master);
    wind.start();
    this.windFilter = windFilter;

    // Engine hum (silent until driving).
    this.engineOsc = ctx.createOscillator();
    this.engineOsc.type = 'sawtooth';
    this.engineOsc.frequency.value = 40;
    const engineFilter = ctx.createBiquadFilter();
    engineFilter.type = 'lowpass';
    engineFilter.frequency.value = 300;
    this.engineGain = ctx.createGain();
    this.engineGain.gain.value = 0;
    this.engineOsc.connect(engineFilter).connect(this.engineGain).connect(this.master);
    this.engineOsc.start();

    // Rain: brighter, hissing noise.
    const rain = ctx.createBufferSource();
    rain.buffer = this.noise;
    rain.loop = true;
    rain.playbackRate.value = 2.5;
    const rainFilter = ctx.createBiquadFilter();
    rainFilter.type = 'highpass';
    rainFilter.frequency.value = 900;
    this.rainGain = ctx.createGain();
    this.rainGain.gain.value = 0;
    rain.connect(rainFilter).connect(this.rainGain).connect(this.master);
    rain.start();

    // The other dimension: two slightly out-of-tune low tones that swell.
    this.droneGain = ctx.createGain();
    this.droneGain.gain.value = 0;
    this.droneGain.connect(this.master);
    for (const [freq, type] of [[55, 'sine'], [82.7, 'sine'], [110.4, 'triangle']]) {
      const o = ctx.createOscillator();
      o.type = type;
      o.frequency.value = freq;
      const g = ctx.createGain();
      g.gain.value = type === 'triangle' ? 0.12 : 0.3;
      o.connect(g).connect(this.droneGain);
      o.start();
    }

    // Everything of the normal world goes through here, to fade it out
    // past the edge.
    this.natureGain = ctx.createGain();
    this.natureGain.gain.value = 1;
    this.natureGain.connect(this.master);
    this.windGain.disconnect();
    this.windGain.connect(this.natureGain);
    this.rainGain.disconnect();
    this.rainGain.connect(this.natureGain);

    this.applyVolume();
    // Birds and crickets are scheduled a little ahead, ten times a second.
    this.timer = setInterval(() => this.schedule(), 100);
  }

  applyVolume() {
    if (!this.master) return;
    const target = this.enabled ? this.volume : 0;
    this.master.gain.setTargetAtTime(target, this.ctx.currentTime, 0.3);
  }

  schedule() {
    const ctx = this.ctx;
    if (!ctx || !this.enabled || ctx.state !== 'running') return;
    const now = ctx.currentTime;
    const day = this.daylight();

    // Wind drifts between gusts, a little stronger at night and much
    // stronger in a storm.
    const w = this.weather;
    const windy = w === 'storm' ? 2.6 : w === 'snow' || w === 'rain' ? 1.5 : w === 'cloudy' ? 1.2 : 1;
    const gust = 0.08 + 0.1 * (0.5 + 0.5 * Math.sin(now / 7)) * (0.6 + 0.4 * Math.sin(now / 2.3));
    this.windGain.gain.setTargetAtTime(gust * (1.2 - 0.4 * day) * windy, now, 1.5);
    const rainLevel = w === 'storm' ? 0.22 : w === 'rain' ? 0.14 : 0;
    this.rainGain.gain.setTargetAtTime(rainLevel, now, 1.2);
    // Past the edge: the world's sounds fade, the hum swells and breathes.
    const d = this.dimension;
    this.natureGain.gain.setTargetAtTime(1 - 0.9 * d, now, 0.8);
    this.droneGain.gain.setTargetAtTime(d * (0.09 + 0.04 * Math.sin(now / 3)), now, 0.8);
    this.windFilter.frequency.setTargetAtTime(380 + 250 * Math.sin(now / 5), now, 2);

    // Birds: a phrase every few seconds, more often in full daylight.
    const birdsSing = w !== 'rain' && w !== 'storm' && w !== 'snow';
    if (birdsSing && day > 0.05 && now >= this.nextBird) {
      this.bird(now + 0.05, day);
      this.nextBird = now + 1.2 + Math.random() * (6 - 3 * day);
    }

    // Crickets: three of them, each chirping in its own rhythm.
    const night = 1 - day;
    if (night > 0.05) {
      if (this.nextCricket.length === 0) this.nextCricket = [0, 0.3, 0.7].map((d) => now + d);
      this.nextCricket = this.nextCricket.map((t, i) => {
        if (now < t) return t;
        this.cricket(now + 0.05, night, [-0.6, 0.1, 0.7][i], 4300 + i * 350);
        return now + 0.7 + i * 0.25 + Math.random() * 0.4;
      });
    }
  }

  /** One bird phrase: a trill, a rising chirp or a falling whistle. */
  bird(t, day) {
    const ctx = this.ctx;
    const pan = ctx.createStereoPanner ? ctx.createStereoPanner() : null;
    if (pan) pan.pan.value = Math.random() * 1.6 - 0.8;
    const out = ctx.createGain();
    out.gain.value = 0.08 * day * (0.5 + Math.random() * 0.5);
    if (pan) out.connect(pan).connect(this.natureGain);
    else out.connect(this.natureGain);

    const kind = Math.floor(Math.random() * 3);
    const notes = kind === 0 ? 4 + Math.floor(Math.random() * 5) : 1 + Math.floor(Math.random() * 3);
    const base = 2200 + Math.random() * 2200;
    for (let i = 0; i < notes; i++) {
      const start = t + i * (kind === 0 ? 0.07 : 0.22);
      const dur = kind === 0 ? 0.05 : kind === 1 ? 0.12 : 0.28;
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      const g = ctx.createGain();
      g.gain.setValueAtTime(0, start);
      g.gain.linearRampToValueAtTime(1, start + 0.01);
      g.gain.exponentialRampToValueAtTime(0.001, start + dur);
      if (kind === 2) {
        osc.frequency.setValueAtTime(base * 1.3, start);
        osc.frequency.exponentialRampToValueAtTime(base * 0.7, start + dur);
      } else {
        osc.frequency.setValueAtTime(base, start);
        osc.frequency.exponentialRampToValueAtTime(base * (kind === 0 ? 1.15 : 1.6), start + dur);
      }
      osc.connect(g).connect(out);
      osc.start(start);
      osc.stop(start + dur + 0.02);
    }
  }

  /** One cricket chirp: three quick pulses of a high tone. */
  cricket(t, night, panValue, freq) {
    const ctx = this.ctx;
    const out = ctx.createGain();
    out.gain.value = 0.025 * night;
    if (ctx.createStereoPanner) {
      const pan = ctx.createStereoPanner();
      pan.pan.value = panValue;
      out.connect(pan).connect(this.natureGain);
    } else {
      out.connect(this.natureGain);
    }
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.value = freq;
    const g = ctx.createGain();
    g.gain.value = 0;
    for (let i = 0; i < 3; i++) {
      const s = t + i * 0.045;
      g.gain.setValueAtTime(0, s);
      g.gain.linearRampToValueAtTime(1, s + 0.008);
      g.gain.linearRampToValueAtTime(0, s + 0.03);
    }
    osc.connect(g).connect(out);
    osc.start(t);
    osc.stop(t + 0.2);
  }

  /**
   * Called every frame with what the player is doing: walking speed (m/s,
   * 0 when still or in the air), and driving speed (null when not driving).
   */
  update(dt, { walkSpeed = 0, driveSpeed = null } = {}) {
    const ctx = this.ctx;
    if (!ctx || !this.enabled || ctx.state !== 'running') return;
    const now = ctx.currentTime;

    // Footsteps: faster steps for faster movement.
    if (walkSpeed > 0.3) {
      this.stepClock += dt * Math.min(6, 1.2 + walkSpeed * 0.45);
      if (this.stepClock >= 1) {
        this.stepClock -= 1;
        this.footstep(now + 0.01, Math.min(1, 0.4 + walkSpeed / 10));
      }
    } else {
      this.stepClock = 0.9; // the next step sounds as soon as it moves
    }

    // Engine: pitch and loudness follow the speed.
    const driving = driveSpeed !== null;
    const speed = Math.abs(driveSpeed || 0);
    this.engineOsc.frequency.setTargetAtTime(35 + Math.min(220, speed * 4), now, 0.2);
    this.engineGain.gain.setTargetAtTime(driving ? 0.05 + Math.min(0.12, speed * 0.006) : 0, now, 0.25);
  }

  /** A roll of thunder, `delay` seconds from now (further away: later and softer). */
  thunder(delay = 1) {
    const ctx = this.ctx;
    if (!ctx || !this.enabled || ctx.state !== 'running') return;
    const t = ctx.currentTime + delay;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    src.playbackRate.value = 0.35;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 260;
    const g = ctx.createGain();
    const loud = 0.9 / (0.6 + delay);
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(loud, t + 0.08);
    g.gain.linearRampToValueAtTime(loud * 0.5, t + 0.6);
    g.gain.exponentialRampToValueAtTime(0.001, t + 3.5);
    src.connect(filter).connect(g).connect(this.natureGain);
    src.start(t, Math.random(), 3.6);
  }

  footstep(t, strength) {
    const ctx = this.ctx;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 700 + Math.random() * 300;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.35 * strength, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.09);
    src.connect(filter).connect(g).connect(this.master);
    src.start(t, Math.random() * 2, 0.12);
  }

  destroy() {
    window.removeEventListener('pointerdown', this.unlock);
    window.removeEventListener('keydown', this.unlock);
    clearInterval(this.timer);
    this.timer = null;
    this.ctx?.close().catch(() => {});
    this.ctx = null;
  }
}
