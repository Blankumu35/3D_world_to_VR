import * as pc from 'playcanvas';

// How the 3D view is drawn. Two settings:
//
//   'rich'   - the camera draws into its own buffer first, then adds soft
//              shadows in corners and under things (SSAO, on the ambient
//              light only), a faint glow round bright things (bloom),
//              smoothed edges (4x MSAA) and a slight vignette, then tone
//              maps the result. Costs a few extra passes.
//   'simple' - just tone mapping, done in each material's shader: no extra
//              passes, so it's what a headset gets.
//
// WebXR can't use the extra passes (CameraFrame), so in VR it's always
// 'simple', whatever the setting; leaving VR puts the setting back.
// Both use the same tone mapping, so a world looks the same either way,
// apart from the extras.

export const GRAPHICS_LEVELS = ['rich', 'simple'];

// Neutral keeps colours close to how they're picked in the editor; ACES
// would push them towards orange and crush the darks.
const TONE_MAPPING = pc.TONEMAP_NEUTRAL;
// Tone mapping darkens the middle tones a little; this brings them back to
// about where they were before it. Rich needs a touch more, for what the
// vignette and soft shadows take away.
const EXPOSURE = { rich: 1.32, simple: 1.25 };

export class Graphics {
  constructor(app, camera, level = 'rich') {
    this.app = app;
    this.camera = camera; // the camera component
    this.level = GRAPHICS_LEVELS.includes(level) ? level : 'rich';
    this.inXR = false;
    this.frame = null;
    this.apply();
  }

  setLevel(level) {
    if (!GRAPHICS_LEVELS.includes(level) || level === this.level) return;
    this.level = level;
    this.apply();
  }

  setXR(inXR) {
    if (this.inXR === inXR) return;
    this.inXR = inXR;
    this.apply();
  }

  /** What's actually drawn now: 'rich' or 'simple'. */
  get current() {
    return this.level === 'rich' && !this.inXR ? 'rich' : 'simple';
  }

  apply() {
    const camera = this.camera;
    camera.gammaCorrection = pc.GAMMA_SRGB;
    this.app.scene.exposure = EXPOSURE[this.current];
    if (this.current === 'rich') {
      if (!this.frame) {
        this.frame = new pc.CameraFrame(this.app, camera);
        configure(this.frame);
      } else {
        this.frame.enabled = true;
      }
      this.frame.update();
    } else {
      if (this.frame) this.frame.enabled = false;
      camera.toneMapping = TONE_MAPPING;
    }
  }

  destroy() {
    this.frame?.destroy();
    this.frame = null;
  }
}

function configure(frame) {
  frame.rendering.toneMapping = TONE_MAPPING;
  frame.rendering.samples = 4;
  // Corners, the ground under things, the gap under a car (metres).
  frame.ssao.type = pc.SSAOTYPE_LIGHTING;
  frame.ssao.intensity = 0.4;
  frame.ssao.radius = 0.8;
  frame.ssao.power = 1.2;
  frame.ssao.samples = 12;
  frame.ssao.blurEnabled = true;
  frame.bloom.intensity = 0.012;
  frame.bloom.blurLevel = 12;
  // No colour grading: even a small contrast boost darkens dim scenes (the
  // classroom) noticeably.
  frame.vignette.intensity = 0.15;
  frame.vignette.inner = 0.55;
  frame.vignette.outer = 1.1;
}
