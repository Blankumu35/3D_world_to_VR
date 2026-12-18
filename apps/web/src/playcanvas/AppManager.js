import * as pc from 'playcanvas';
import {
  buildColumns,
  collectTriangles,
  shapeKey,
  forEachSpanInCircle,
  orientedCorners,
  BOX_EDGES,
  ENVIRONMENT_DETAIL
} from './collisionShape.js';
import { rasterize } from './heightColumns.js';
import { Ambience } from './ambience.js';
import { Birds } from './birds.js';
import { Weather, WEATHER_TYPES } from './weather.js';
import { Otherworld } from './otherworld.js';
import { Graphics } from './graphics.js';
import { measureWorld } from './worldWeight.js';
import { BehaviourRunner, cleanRules } from './behaviours.js';
import { getAssetById } from '../assets/AssetLibrary.js';
import { Superpowers, cleanPowers, SPEED_FACTOR, SUPER_JUMP, FLY_CLIMB } from './superpowers.js';
import { raycastEnvironment, selectPart, buildPartEntity, removeFromEnvironment, putBackInEnvironment, PART_REACH } from './environmentParts.js';
import { validateScene } from '../../../../shared/scene/validateScene.js';
import { migrateScene, CURRENT_SCENE_VERSION } from '../../../../shared/scene/migrate.js';

/**
 * Converts a -100..100 slider level into a scale multiplier.
 * Multiplicative rather than linear, so a given slider movement always
 * changes the object by the same *percentage* regardless of its current
 * size — a large object and a tiny one both respond usefully.
 *   level    0 -> 1x (imported size)
 *   level  100 -> 16x
 *   level -100 -> 1/16x
 */
export const SCALE_LEVEL_BASE = 2;
export const SCALE_LEVEL_DIVISOR = 25;

export function levelToFactor(level) {
  return Math.pow(SCALE_LEVEL_BASE, level / SCALE_LEVEL_DIVISOR);
}

export function factorToLevel(factor) {
  return (Math.log(factor) / Math.log(SCALE_LEVEL_BASE)) * SCALE_LEVEL_DIVISOR;
}

const DEFAULT_GROUND_COLOR = [0.28, 0.32, 0.38];

// Scene files store colours as "#rrggbb"; the engine uses [r, g, b] in 0..1.
function rgbToHex(rgb) {
  return '#' + rgb.map((c) => Math.round(c * 255).toString(16).padStart(2, '0')).join('');
}
function hexToRgb(hex) {
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
}
const round4 = (n) => Math.round(n * 10000) / 10000;

// The turn ring and size knob on a selected thing.
const HANDLE_COLOR = new pc.Color(0.2, 0.6, 1);
const HANDLE_ACTIVE_COLOR = new pc.Color(1, 0.8, 0.2);
const HANDLE_SIZE_COLOR = new pc.Color(1, 0.55, 0.15);

// How many changes undo can go back.
const HISTORY_LIMIT = 50;
// How often (seconds) the editor checks whether something has changed.
const HISTORY_CHECK_EVERY = 0.4;

// Lighting a new world starts with: midday sun, shadows on.
const DEFAULT_LIGHTING = { timeOfDay: 12, shadows: true };

function defaultEnvironmentState() {
  return {
    sky: { type: 'dynamic' },
    ground: { type: 'color', color: rgbToHex(DEFAULT_GROUND_COLOR) },
    lighting: { ...DEFAULT_LIGHTING },
    ambience: { ...DEFAULT_AMBIENCE },
    weather: { type: 'clear' }
  };
}

// The other dimension past the world's edge: its sky and mist.
const OTHERWORLD_SKY = { top: [10, 4, 32], bottom: [70, 32, 110] };
const OTHERWORLD_AMBIENT = [0.22, 0.14, 0.38];
// The camera's top-to-bottom view angle (degrees), and the most it opens up
// to when the 3D view is narrow (fitFieldOfView).
const BASE_FOV = 45;
const MAX_FOV = 70;

// How far players and vehicles can go in any direction (the other dimension goes on a long way).
const FAR_LIMIT = 1000;

// Life and sound in a new world: birds overhead and nature sounds, on.
export const DEFAULT_AMBIENCE = { birds: true, sounds: true, volume: 0.5 };

const lerp = (a, b, t) => a + (b - a) * t;
const lerp3 = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
const smoothstep = (edge0, edge1, x) => {
  const t = Math.min(Math.max((x - edge0) / (edge1 - edge0), 0), 1);
  return t * t * (3 - 2 * t);
};

/**
 * Works out where the sun or moon is and what light it gives, for a time of
 * day in hours (0–24). Kept as a plain function, separate from the engine,
 * so it's easy to reason about and test.
 *
 *   06:00–18:00  the sun rises in the east, peaks at noon, sets in the west
 *   18:00–06:00  the moon follows the same path, lower and dimmer
 *
 * Returns { body: 'sun' | 'moon', elevation (deg), azimuth (deg),
 *           color [r,g,b], intensity, ambient [r,g,b] }.
 */
export function computeSkyLight(timeOfDay) {
  const t = ((timeOfDay % 24) + 24) % 24;
  const isDay = t >= 6 && t <= 18;
  // 0 at rise, 1 at set
  const progress = isDay ? (t - 6) / 12 : (((t - 18) + 24) % 24) / 12;
  const arc = Math.sin(progress * Math.PI); // 0 at the horizon, 1 overhead
  const maxElevation = isDay ? 70 : 50;
  // Never quite on the horizon: a light skimming the ground gives a dark
  // scene and stretched, flickering shadows.
  const elevation = Math.max(15, arc * maxElevation);
  const azimuth = 90 + progress * 180; // east -> south -> west

  if (isDay) {
    const day = smoothstep(10, 35, arc * maxElevation); // 0 = low sun, 1 = high
    return {
      body: 'sun',
      elevation,
      azimuth,
      color: lerp3([1.0, 0.55, 0.3], [1.0, 0.97, 0.9], day),
      intensity: lerp(0.9, 1.15, day),
      ambient: lerp3([0.42, 0.33, 0.33], [0.4, 0.42, 0.46], day)
    };
  }
  return {
    body: 'moon',
    elevation,
    azimuth,
    color: [0.62, 0.72, 1.0],
    intensity: 0.5,
    // Kept fairly bright on purpose: a night scene children can't see
    // anything in isn't much fun to build.
    ambient: [0.2, 0.22, 0.34]
  };
}

/**
 * Sky colours through the day, as [hour, topColour, horizonColour]. The
 * automatic ("dynamic") sky blends between the two nearest entries, so
 * moving the time-of-day slider fades the sky smoothly. 24:00 repeats
 * 00:00 so the night wraps round.
 */
const SKY_KEYFRAMES = [
  [0, '#02040a', '#141a30'],
  [4.5, '#060a1a', '#1b2240'],
  [5.5, '#1a2350', '#5a4a72'],
  [6.25, '#2b3a67', '#f2a07b'], // sunrise
  [7.5, '#4a7fc1', '#f5d6b8'],
  [9, '#3f7fd1', '#cfe3f5'],
  [12, '#3b82d6', '#dbeaf7'], // noon
  [16, '#4a86cf', '#e2e8f0'],
  [17.25, '#3d4f86', '#f6b26b'], // golden hour
  [18, '#2b3a67', '#f0956a'], // sunset
  [19, '#1b2147', '#6b4a6e'], // dusk
  [20.5, '#070b1c', '#1b2540'],
  [24, '#02040a', '#141a30']
];

const hexToRgb255 = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const rgb255ToHex = (rgb) => '#' + rgb.map((c) => Math.round(c).toString(16).padStart(2, '0')).join('');

/** Sky gradient for a time of day: { top, bottom } as "#rrggbb". */
export function computeSkyColors(timeOfDay) {
  const t = Math.min(Math.max(timeOfDay, 0), 24);
  let i = 0;
  while (i < SKY_KEYFRAMES.length - 2 && SKY_KEYFRAMES[i + 1][0] <= t) i++;
  const [h0, top0, bottom0] = SKY_KEYFRAMES[i];
  const [h1, top1, bottom1] = SKY_KEYFRAMES[i + 1];
  const k = h1 === h0 ? 0 : (t - h0) / (h1 - h0);
  return {
    top: rgb255ToHex(lerp3(hexToRgb255(top0), hexToRgb255(top1), k)),
    bottom: rgb255ToHex(lerp3(hexToRgb255(bottom0), hexToRgb255(bottom1), k))
  };
}

/**
 * Junior mode places everything on a fixed lattice: world units per grid
 * cell, applied to x/z only (never y — height comes from dropToGround /
 * normaliseAndGround, not the grid). This is not a toggle; every placement
 * path snaps unconditionally. Exported so TransformPanel's position sliders
 * can step in whole cells instead of drifting out of sync with this value.
 */
export const GRID_SIZE = 1;

/**
 * Horizontal radius (world units) used to test the walking character
 * against placed-object AABBs — see the Collision section below.
 */
export const CHARACTER_RADIUS = 0.4;

// Jumping (world units are metres). The Player tab's "Jump height" slider
// picks a maximum between JUMP_HEIGHT_MIN ("normal") and JUMP_HEIGHT_MAX
// ("really high"). A tap reaches JUMP_TAP_SHARE of it (at least
// JUMP_TAP_MIN); holding the key reaches all of it.
export const JUMP_HEIGHT_MIN = 1;
export const JUMP_HEIGHT_MAX = 8;
export const DEFAULT_JUMP_HEIGHT = 1;
const JUMP_TAP_SHARE = 0.25;
const JUMP_TAP_MIN = 0.3;
const GRAVITY = 25; // m/s²; stronger than real (9.8) so jumps feel snappy, not floaty
// Walking backwards (S / ↓) is slower than forwards, as people and animals
// are, and Shift doesn't make it a run. The walk clip plays in reverse at
// the same fraction of its speed, so the feet keep pace with the ground.
const BACKWARD_SPEED = 0.55;
// Characters walk up ledges up to a quarter of their own height without
// jumping (a kerb for a person), at most STEP_HEIGHT, and fall off edges
// higher than that. Anything taller is a wall unless they jump onto it.
const STEP_HEIGHT = 0.3;
const STEP_SHARE = 0.25;
// Ramps and slopes up to about 40 degrees can be walked and driven up: the
// ground may rise this much per metre moved, on top of the step height.
const MAX_SLOPE = 0.84;
// The flat ground everything stands on.
const FLOOR_Y = 0;
// Height of the free-look viewpoint's eye above its "feet".
const VIEWPOINT_EYE_HEIGHT = 1.6;
// Vehicles (m/s, m/s², degrees per second). Steering turns faster the
// faster it goes, up to full lock at steerFullSpeed; reversing flips it, as
// in a real car. Flying (and riding) can turn slowly on the spot (minGrip).
const VEHICLE = {
  drive: { maxSpeed: 9, boostSpeed: 14, reverseSpeed: 3.5, accel: 6, brake: 14, coastDrag: 1.2, steerRate: 90, steerFullSpeed: 4 },
  ride: { maxSpeed: 5, boostSpeed: 9, reverseSpeed: 1.5, accel: 5, brake: 10, coastDrag: 2, steerRate: 120, steerFullSpeed: 1.5, minGrip: 0.4 },
  fly: { maxSpeed: 14, boostSpeed: 24, reverseSpeed: 3, accel: 5, brake: 8, coastDrag: 0.6, steerRate: 70, steerFullSpeed: 6, minGrip: 0.4, climbRate: 5 }
};
export const VEHICLE_MODES = ['drive', 'ride', 'fly'];

// Top speeds (m/s) the Player tab's "Top speed" slider runs between, with
// named stops. Characters start at an ordinary run; vehicles at their usual
// boosted speed. Tapping Shift again and again builds up to the top speed.
export const SPEED_RANGES = {
  character: { min: 7, max: 250, stops: [['Normal', 7], ['Athlete', 12], ['Superhero', 60], ['Flash', 250]] },
  drive: { min: 14, max: 300, stops: [['Normal', 14], ['Race car', 90], ['Flash', 300]] },
  ride: { min: 9, max: 250, stops: [['Normal', 9], ['Racehorse', 20], ['Superhero', 60], ['Flash', 250]] },
  fly: { min: 24, max: 300, stops: [['Normal', 24], ['Jet', 120], ['Flash', 300]] }
};
// "Pick-up": how quickly speed builds (and how much each Shift tap adds).
export const PICKUP_RANGE = { min: 0.25, max: 4 };
const BOOST_PER_TAP = 0.15; // share of the way to top speed, at pick-up 1
const BOOST_HOLD = 0.5; // seconds after a tap before the boost starts fading
const BOOST_FADE = 0.35; // per second
const MAX_SUBSTEPS = 80;
const WANDER_RADIUS = 7; // metres from where it started
const WANDER_TURN = 140; // degrees per second
const VEHICLE_REACH = 1.2; // how close a character must be to a vehicle's side to get in
const FLY_CEILING = 150; // metres
const PART_PICK_COLOR = new pc.Color(1, 0.55, 0.1);

const SELECTION_COLOR = new pc.Color(1, 0.78, 0.2);
const RAY_COLOR_OK = new pc.Color(0.35, 0.8, 1);
const RAY_COLOR_BAD = new pc.Color(1, 0.35, 0.35);
const RAY_COLOR_IDLE = new pc.Color(1, 1, 1);

/**
 * AppManager
 * Owns the PlayCanvas application and exposes an imperative API the React
 * layer drives. Selection, dragging, rotating and orbiting live here (they
 * need per-frame engine access); React owns UI state and reads/writes
 * transforms through the setters below.
 */
export class AppManager {
  /**
   * @param {HTMLCanvasElement} canvasElement
   * @param {object} callbacks - onSelectionChange, onTransformChange, ...
   * @param {{ readOnly?: boolean }} options - readOnly: the VR viewer. You
   *   can look around and walk, but clicking never selects or moves objects.
   */
  constructor(canvasElement, callbacks = {}, options = {}) {
    this.canvas = canvasElement;
    this.app = null;
    this.camera = null;
    this.readOnly = !!options.readOnly;
    // 'rich' | 'simple' (see graphics.js). Phones and headsets start simple.
    this.graphicsLevel = options.graphics || (pc.platform.mobile ? 'simple' : 'rich');

    /**
     * @type {Map<string, {
     *   entity: pc.Entity,
     *   baseRotation: pc.Quat, // the model's own root rotation (kept)
     *   baseScale: number,     // scale chosen at import time (normalised)
     *   scaleLevel: number,    // -100..100, user-facing
     *   rotation: number[],    // user euler degrees [x, y, z], on top of baseRotation
     *   name: string,
     *   type: 'object' | 'environment',
     *   assetRef: { source: string, id: string } | null, // null = can't be saved
     *   localSource: File | Blob | string | null, // only while assetRef is null
     *   animation: { names, idle, walk, run, current } | null, // rigged models only
     *   vehicle: boolean, // characters can get in and drive it
     *   interactable: { label: string, action: object } | null
     * }>}
     */
    this.entities = new Map();
    this.selectedId = null;

    this.onSelectionChange = callbacks.onSelectionChange || null;
    this.onTransformChange = callbacks.onTransformChange || null;
    this.onPlayerChange = callbacks.onPlayerChange || null;
    // Called with listSceneItems() whenever something is added, removed,
    // renamed or changes role, so the "Things" list stays in sync.
    this.onEntitiesChange = callbacks.onEntitiesChange || null;

    // "Active player": character movement (below) drives this entity
    // instead of the free-look camera. playerView controls how the camera
    // relates to it — see setPlayerView / updateCamera.
    this.activePlayerId = null;
    this.playerView = 'third-person'; // 'normal' | 'third-person' | 'first-person'

    this.orbit = { yaw: 25, pitch: -20, dist: 10 };
    this.orbitTarget = new pc.Vec3(0, 1, 0);

    // When set, the camera "stands" at this fixed point (e.g. the centre of
    // a just-added environment) instead of orbiting around orbitTarget from
    // a distance — see updateCamera(). Mouse-drag still steers yaw/pitch as
    // normal, so it behaves like looking around from where you're standing.
    // Character movement (below) walks this same point around, so standing
    // still and walking use one shared position rather than two.
    this.insideTarget = null;

    // Character movement: WASD/arrow-key state is written by the Controls
    // component via setMoveInput(); stepCharacterMovement() reads it once
    // per frame. Speeds are in world units/second.
    this.walkSpeed = 3;
    this.runSpeed = 7;
    // Built up by tapping Shift again and again: 0 (none) to 1 (top speed).
    this.boost = { level: 0, sinceTap: Infinity };
    this.onSpeedChange = null;
    this.lastSpeedReport = 0;
    this.characterRadius = CHARACTER_RADIUS;
    this.moveInput = {
      forward: false,
      backward: false,
      left: false,
      right: false,
      running: false,
      turnLeft: false, // ← arrow
      turnRight: false, // → arrow
      jump: false, // Space
      descend: false, // C (flying)
      blast: false, // F (superpower)
      dash: false // Q (superpower)
    };
    // Current ground velocity (world units/s). Input sets a target and this
    // eases towards it, so starts, stops and changes of direction are smooth.
    this.moveVelocity = new pc.Vec3();
    // Jumping: a press starts a jump at full strength (reaching jumpHeight);
    // letting go early cuts it short, so a tap is a small hop and holding
    // goes all the way up. See stepJump().
    this.jumpHeight = DEFAULT_JUMP_HEIGHT;
    this.jumpRequested = false;
    // Up-and-down state of whoever is walking (see stepVertical):
    // { mover, vy, airborne, cut, takeoff } — takeoff = feet height when it left the ground.
    this.vertical = null;
    this.padJumpWasDown = false;
    this.turnSpeed = 150; // degrees per second, for ← / →
    this.stepHeight = STEP_HEIGHT; // set per frame from the walker's height
    // Set while a character is driving a vehicle: { vehicleId, driverId, speed }.
    this.driving = null;
    this.onDrivingChange = null;
    // Set while picking something to take out of an environment.
    this.partPick = null;
    this.onPartPickChange = null;

    this.pointer = {
      down: false,
      mode: null, // 'orbit' | 'drag' | 'rotate'
      lastX: 0,
      lastY: 0,
      moved: false
    };

    // Skybox entity (see the Skybox section) — null until a sky is shown.
    // The gradient canvas/texture are made once and redrawn in place, so
    // dragging the time slider doesn't create a new GPU texture per frame.
    this.skybox = null;
    this.gradientCanvas = null;
    this.gradientTexture = null;

    // What the sky and ground are currently set to, in scene-file form, so
    // serializeScene() can save it. Kept up to date by the setters below.
    this.environmentState = defaultEnvironmentState();

    // Directional light and the visible sun/moon disc (see the Sun & moon
    // section). Created in init().
    this.sun = null;
    this.celestial = null;
    this.celestialDir = new pc.Vec3(0, 1, 0);

    // Title and creation time of the world being edited (see loadScene).
    this.sceneMeta = { title: 'My world', createdAt: new Date().toISOString() };

    // Called with (entityId, action) when the player presses E near an
    // interactable. The app decides what each action type does.
    this.interactionHandler = null;

    // Interaction: entities can be marked with setInteractable(); the
    // nearest one within interactRadius of the character is tracked here
    // and reported through onInteractionPromptChange so the UI can show a
    // "Press E to ..." hint. See the Interaction section.
    this.interactRadius = 2;
    this.activeInteractableId = null;
    this.onInteractionPromptChange = callbacks.onInteractionPromptChange || null;

    // VR (see the XR section). The camera is moved under xrRig while a
    // headset session runs: the headset moves the camera *inside* the rig,
    // and teleporting / snap turning move the rig itself.
    this.xrRig = null;
    this.teleportMarker = null;
    this.xrHiddenId = null;
    this.inVR = false;
    this.onXRChange = callbacks.onXRChange || null;
    this.xrState = {
      aiming: null,        // the XrInputSource currently aiming, or null
      aimingBy: null,      // 'trigger' | 'stick'
      target: null,        // pc.Vec3 where the ray ends
      targetValid: false,
      turnArmed: new Map() // inputSource -> false until the stick re-centres
    };
    this.teleportRange = 15;
    this.snapTurnDegrees = 30;

    this.init();
  }

  // ------------------------------------------------------------------
  // Setup
  // ------------------------------------------------------------------

  /**
   * Lets the UI learn when the nearest interactable object changes, called
   * with `{ id, label }` or `null`. A setter rather than a constructor-only
   * callback because this feature was added after Canvas3D's callback
   * plumbing was written — call it once, right after the engine instance
   * is available (same moment App.jsx captures engineRef).
   */
  setInteractionPromptHandler(fn) {
    this.onInteractionPromptChange = fn || null;
  }

  /** Same idea for the "Things" list: fn(items) on every change. */
  setEntitiesChangeHandler(fn) {
    this.onEntitiesChange = fn || null;
    this.emitEntitiesChange();
  }

  init() {
    if (!this.canvas) return;

    this.app = new pc.Application(this.canvas, {
      mouse: new pc.Mouse(this.canvas),
      // `pc.Touch` is an event wrapper, not an input device — the device
      // class is `pc.TouchDevice`. Only attach it on touch-capable devices.
      touch: pc.platform.touch ? new pc.TouchDevice(this.canvas) : undefined
    });

    // Fill/resolution must be set before start(), or the first frame renders
    // at the default canvas size.
    // The canvas fills its own box in the page (between the side panels),
    // not the whole window; resizeHandler keeps the drawing size matched.
    this.app.setCanvasFillMode(pc.FILLMODE_NONE);
    this.app.setCanvasResolution(pc.RESOLUTION_AUTO);

    this.camera = new pc.Entity('MainCamera', this.app);
    this.camera.addComponent('camera', {
      clearColor: new pc.Color(0.15, 0.15, 0.2),
      farClip: 500,
      nearClip: 0.05
    });
    this.app.root.addChild(this.camera);
    this.updateCamera();
    // Tone mapping, soft shadows, glow (see graphics.js).
    this.graphics = new Graphics(this.app, this.camera.camera, this.graphicsLevel);

    // The sun (or moon): one directional light, moved and recoloured by
    // applyLighting(). Shadow settings are a compromise for Quest headsets:
    // a 2048 map covering 60 units around the camera.
    this.sun = new pc.Entity('SunLight', this.app);
    this.sun.addComponent('light', {
      type: 'directional',
      color: new pc.Color(1, 1, 1),
      intensity: 1,
      castShadows: true,
      shadowResolution: 2048,
      shadowDistance: 60,
      shadowBias: 0.2,
      normalOffsetBias: 0.05
    });
    this.app.root.addChild(this.sun);
    this.createCelestialEntity();

    this.ground = new pc.Entity('Ground', this.app);
    this.ground.addComponent('render', { type: 'plane' });
    const groundMat = new pc.StandardMaterial();
    groundMat.diffuse = new pc.Color(...DEFAULT_GROUND_COLOR);
    groundMat.update();
    this.ground.render.meshInstances[0].material = groundMat;
    this.app.root.addChild(this.ground);
    this.ground.setLocalScale(120, 1, 120);

    // Life and sound (see setAmbience).
    this.birds = new Birds(this.app);
    this.ambience = new Ambience();
    // "When ..., do ..." rules on things (behaviours.js).
    this.behaviourRunner = new BehaviourRunner(this);
    // The played character's superpowers (superpowers.js).
    this.superpowers = new Superpowers(this);
    this.applyAmbience();

    // Weather, and the other dimension past the world's edge.
    this.weather = new Weather(this.app);
    this.weather.onThunder = (delay) => this.ambience?.thunder(delay);
    this.weather.setType(this.environmentState.weather.type);
    this.otherworld = new Otherworld(this.app);
    this.dimension = 0;
    this.worldArea = null;
    this.app.scene.fog.type = pc.FOG_LINEAR;

    this.resizeHandler = () => {
      if (this.app && this.canvas.clientWidth && this.canvas.clientHeight) {
        this.app.updateCanvasSize();
        this.fitFieldOfView();
      }
    };
    window.addEventListener('resize', this.resizeHandler);
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(this.resizeHandler);
      this.resizeObserver.observe(this.canvas);
    }

    this.attachPointerHandlers();
    this.attachInteractionKey();

    this.setupXR();

    this.updateHandler = (dt) => {
      this.updateXR();
      this.stepCharacterMovement(dt);
      this.stepWanderers(dt);
      this.behaviourRunner?.update(dt);
      this.superpowers?.update(dt);
      this.updateAnimations();
      this.birds?.update(dt);
      this.ambience?.update(dt, this.playerSounds());
      this.updateAtmosphere(dt);
      this.updateOwnModel();
      this.followDrag();
      this.placePreview();
      this.drawSelectionOutline();
      this.updateHandles();
      this.drawPartPick();
      this.updateInteractionPrompt();
      this.checkHistory(dt);
      // Keeps the skybox "infinitely far away" by re-centring it on the
      // camera every frame instead of letting the camera move away from it.
      if (this.skybox) this.skybox.setPosition(this.camera.getPosition());
      this.updateCelestialPosition();
    };
    this.app.on('update', this.updateHandler);

    this.applyLighting();
    this.resetHistory();
    this.app.start();
    this.resizeHandler();
  }

  // ------------------------------------------------------------------
  // Camera
  // ------------------------------------------------------------------

  updateCamera() {
    if (!this.camera) return;
    // In VR the headset drives the camera; see the XR section.
    if (this.isInVR()) return;
    const pitch = this.orbit.pitch * pc.math.DEG_TO_RAD;
    const yaw = this.orbit.yaw * pc.math.DEG_TO_RAD;

    // Offset from a look-at target to the camera, for the given yaw/pitch —
    // used a few different ways below depending on mode.
    const dir = new pc.Vec3(
      Math.cos(pitch) * Math.sin(yaw),
      -Math.sin(pitch),
      Math.cos(pitch) * Math.cos(yaw)
    );

    const playerRecord = this.activePlayerId && this.entities.get(this.activePlayerId);

    if (playerRecord && this.playerView !== 'normal') {
      // Following the active player: first/third person both track its
      // world position every frame, not just when it moves, since the
      // object itself might get dragged/rotated/rescaled via TransformPanel
      // while it's the active player too.
      const box = this.getWorldAabb(playerRecord.entity);
      const pos = playerRecord.entity.getPosition();
      const cx = box ? box.center.x : pos.x;
      const cz = box ? box.center.z : pos.z;
      let base = box ? box.center.y - box.halfExtents.y : pos.y;
      const height = box ? box.halfExtents.y * 2 : 1.6;
      // In third person the camera rises only half as much as a jump, so
      // you can see the character leave the ground.
      const v = this.vertical;
      if (this.playerView === 'third-person' && v?.airborne && v.mover === this.activePlayerId) {
        base -= (base - v.takeoff) * 0.5;
      }

      if (this.playerView === 'first-person') {
        // Eye near the top of the object, looking out through it. The
        // player's own model isn't drawn in this view (updateOwnModel),
        // else the eye would be inside its head.
        const eyeY = base + height * 0.9;
        this.camera.setPosition(cx, eyeY, cz);
        this.camera.lookAt(cx - dir.x, eyeY - dir.y, cz - dir.z);
        return;
      }

      // 'third-person': a chase camera at the usual orbit distance/angle,
      // just centred on the player instead of a fixed orbitTarget. Reuses
      // orbit.dist, so the scroll-wheel zoom still works as "follow
      // distance".
      const targetY = base + height * 0.5;
      // Pulled in closer when a wall, ceiling or object is between the
      // character and the camera, so it never ends up outside the room.
      const d = this.clearCameraDistance(cx, targetY, cz, dir, this.orbit.dist);
      this.camera.setPosition(cx + d * dir.x, targetY + d * dir.y, cz + d * dir.z);
      this.camera.lookAt(cx, targetY, cz);
      return;
    }

    if (this.insideTarget) {
      // "Standing inside" mode: the eye sits AT insideTarget and yaw/pitch
      // steer which way it's looking, rather than orbiting around a distant
      // point. lookPoint is just insideTarget minus the same direction
      // vector the orbit case uses, so a mouse-drag feels identical either
      // way.
      const p = this.insideTarget;
      this.camera.setPosition(p.x, p.y, p.z);
      this.camera.lookAt(p.x - dir.x, p.y - dir.y, p.z - dir.z);
      return;
    }

    const d = this.orbit.dist;
    const x = this.orbitTarget.x + d * dir.x;
    const y = this.orbitTarget.y + d * dir.y;
    const z = this.orbitTarget.z + d * dir.z;

    this.camera.setPosition(x, y, z);
    this.camera.lookAt(this.orbitTarget);
  }

  /**
   * Keeps the side-to-side view as wide as on a normal widescreen view.
   * The camera's angle is set top to bottom, so when the side panels are
   * open and the 3D view gets narrow, it would show less and less from
   * side to side. Below a 16:9 shape, the angle opens up instead (to a
   * limit, past which things look stretched). VR sets its own angle.
   */
  fitFieldOfView() {
    const cam = this.camera?.camera;
    if (!cam || !this.canvas.clientHeight) return;
    const aspect = this.canvas.clientWidth / this.canvas.clientHeight;
    const base = BASE_FOV * pc.math.DEG_TO_RAD;
    const wide = 2 * Math.atan(Math.tan(base / 2) * (16 / 9)); // side-to-side angle at 16:9
    let fov = BASE_FOV;
    if (aspect < 16 / 9) fov = 2 * Math.atan(Math.tan(wide / 2) / aspect) * pc.math.RAD_TO_DEG;
    cam.fov = Math.min(fov, MAX_FOV);
  }

  /**
   * Multiplicative zoom. A fixed linear step feels sluggish when far out and
   * jumpy when close in; scaling the distance by a constant factor per wheel
   * tick keeps the perceived speed constant at any distance.
   */
  zoomBy(deltaY, speed = 0.0035) {
    this.orbit.dist = pc.math.clamp(
      this.orbit.dist * Math.exp(deltaY * speed),
      0.4,
      200
    );
    this.updateCamera();
  }

  /** Frame the camera on an object so it fills a sensible part of the view. */
  focusOn(assetId) {
    const record = this.entities.get(assetId);
    if (!record) return;
    const box = this.getWorldAabb(record.entity);
    if (!box) return;

    this.insideTarget = null; // framing an object is an "outside" view
    if (this.activePlayerId) {
      // Framing something from outside doesn't make sense while embodying
      // it as the active player — step out of player mode first.
      this.activePlayerId = null;
      this.onPlayerChange?.(null);
      this.emitEntitiesChange();
    }
    this.orbitTarget.copy(box.center);
    const radius = box.halfExtents.length();
    this.orbit.dist = pc.math.clamp(radius * 3.2, 0.5, 200);
    this.updateCamera();
  }

  /**
   * Moves the viewpoint to the centre of a just-added environment, so you're
   * standing inside it rather than looking at it from outside. Mouse-drag
   * still looks around freely from that point (see updateCamera).
   */
  viewFromCenter(assetId, eyeHeight = 1.6) {
    const record = this.entities.get(assetId);
    if (!record) return false;
    const box = this.getWorldAabb(record.entity);
    if (!box) return false;

    this.insideTarget = new pc.Vec3(box.center.x, box.center.y + eyeHeight, box.center.z);
    // The box's middle can be in mid-air (a valley under tall hills) or
    // inside a hill. Once the place's floors are known, stand on the one at
    // its centre instead (settleView), unless the view has moved by then.
    this.pendingView = { assetId, eyeHeight, target: this.insideTarget };
    this.settleView();
    this.updateCamera();
    return true;
  }

  /**
   * Puts a just-added place's viewpoint on its floor at the centre: the top
   * of the solid part the box's middle is inside, or else the highest floor
   * below the middle, or else the first surface above it. Waits (returns) until the floors have been worked out.
   */
  settleView() {
    const pending = this.pendingView;
    if (!pending) return;
    const record = this.entities.get(pending.assetId);
    if (!record || this.insideTarget !== pending.target) {
      this.pendingView = null;
      return;
    }
    const cols = record.collision?.cols;
    if (!cols) return; // not ready yet; the floors' "done" calls this again
    this.pendingView = null;
    const box = this.getWorldAabb(record.entity);
    const o = record.entity.getPosition();
    const cy = box.center.y;
    let inside = null;
    let below = null;
    let above = null;
    forEachSpanInCircle(cols, box.center.x - o.x, box.center.z - o.z, 0.3, (lo, hi) => {
      const top = o.y + hi;
      if (o.y + lo <= cy && top >= cy) inside = Math.max(inside ?? -Infinity, top);
      else if (top < cy) below = Math.max(below ?? -Infinity, top);
      else above = Math.min(above ?? Infinity, top);
    });
    // Nothing under the middle: it's below a thin ground (a hillside or a
    // landscape's surface), so stand on the first surface above it.
    const floor = inside ?? below ?? above;
    if (floor === null) return;
    this.insideTarget = new pc.Vec3(box.center.x, floor + pending.eyeHeight, box.center.z);
    this.updateCamera();
  }

  /** Leave "standing inside" mode and go back to the normal orbit camera. */
  exitInsideView() {
    if (!this.insideTarget) return;
    this.insideTarget = null;
    this.updateCamera();
  }

  // ------------------------------------------------------------------
  // Skybox
  //
  // PlayCanvas's real skybox system wants a prefiltered cubemap, which
  // needs its own asset-build step — overkill for "drop in a photo or pick
  // a colour". Instead this is the classic cheap trick: a huge inverted
  // sphere that follows the camera's position (never its rotation) every
  // frame, rendered with backface culling reversed (cull = CULLFACE_FRONT)
  // so you see its *inside* surface instead of its outside. A single
  // equirectangular "360 photo" maps onto a sphere's UVs directly, no
  // reprojection needed.
  // ------------------------------------------------------------------

  /** Creates the skybox sphere the first time it's needed; reuses it after. */
  createSkyboxEntity() {
    if (this.skybox) return this.skybox;
    const sky = new pc.Entity('Skybox', this.app);
    // The sky must never block the sun or be shaded by it.
    sky.addComponent('render', { type: 'sphere', castShadows: false, receiveShadows: false });
    const mat = new pc.StandardMaterial();
    mat.cull = pc.CULLFACE_FRONT; // see the inside of the sphere
    mat.useFog = false; // the sky is what the fog fades into
    mat.diffuse = new pc.Color(0, 0, 0); // scene lights shouldn't tint it
    mat.update();
    sky.render.meshInstances[0].material = mat;
    // Bigger than anything reasonably placed in the scene, smaller than
    // the camera's farClip (500 — see init()) so it doesn't get clipped.
    sky.setLocalScale(300, 300, 300);
    this.app.root.addChild(sky);
    this.skybox = sky;
    return sky;
  }

  /**
   * Loads an image (File/Blob from a file input, or a URL) as the skybox.
   * @param {boolean} flipV - some equirectangular photos come out upside
   *   down through this mapping; flip if so.
   * @param {object|null} assetRef - scene-file asset ref ({ source, id })
   *   for this image, or null for a local file that can't be saved yet.
   */
  setSkyboxImage(source, { flipV = false, assetRef = null } = {}) {
    return new Promise((resolve, reject) => {
      if (!this.app) return reject(new Error('PlayCanvas application not ready'));

      let fileUrl = source;
      let isObjectUrl = false;
      if (source instanceof Blob || source instanceof File) {
        fileUrl = URL.createObjectURL(source);
        isObjectUrl = true;
      }

      this.app.assets.loadFromUrl(fileUrl, 'texture', (err, asset) => {
        if (isObjectUrl) URL.revokeObjectURL(fileUrl);
        if (err || !asset || !asset.resource) {
          console.error('Failed to load skybox image:', err);
          return reject(err instanceof Error ? err : new Error(err || 'Invalid image'));
        }

        const sky = this.createSkyboxEntity();
        const mat = sky.render.meshInstances[0].material;
        // Emissive rather than diffuse: emissive output isn't affected by
        // scene lighting/shadow at all, so the sky reads as a fixed, evenly
        // lit backdrop no matter where the sun is pointed.
        mat.emissiveMap = asset.resource;
        mat.emissive = new pc.Color(1, 1, 1);
        mat.emissiveMapTiling = new pc.Vec2(1, flipV ? -1 : 1);
        mat.update();
        this.environmentState.sky = { type: 'image', asset: assetRef, flipV };
        resolve(sky);
      });
    });
  }

  /**
   * Two-colour vertical gradient, drawn on a small offscreen canvas. Used
   * both for a fixed gradient sky (from an older saved world) and for the
   * automatic sky, which redraws it whenever the time of day changes.
   * `topColor`/`bottomColor` are any CSS colour string.
   */
  drawSkyGradient(topColor, bottomColor) {
    if (!this.app) return null;

    const height = 128;
    if (!this.gradientCanvas) {
      this.gradientCanvas = document.createElement('canvas');
      this.gradientCanvas.width = 2;
      this.gradientCanvas.height = height;
    }
    const ctx = this.gradientCanvas.getContext('2d');
    const grad = ctx.createLinearGradient(0, 0, 0, height);
    grad.addColorStop(0, topColor);
    grad.addColorStop(1, bottomColor);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 2, height);

    if (!this.gradientTexture) {
      this.gradientTexture = new pc.Texture(this.app.graphicsDevice, {
        width: 2,
        height,
        format: pc.PIXELFORMAT_R8_G8_B8_A8
      });
      this.gradientTexture.setSource(this.gradientCanvas);
    } else {
      this.gradientTexture.upload(); // re-send the redrawn canvas to the GPU
    }

    const sky = this.createSkyboxEntity();
    const mat = sky.render.meshInstances[0].material;
    if (mat.emissiveMap !== this.gradientTexture) {
      mat.emissiveMap = this.gradientTexture;
      mat.emissive = new pc.Color(1, 1, 1);
      mat.emissiveMapTiling = new pc.Vec2(1, 1);
      mat.update();
    }
    return sky;
  }

  /** A fixed two-colour sky that doesn't change with the time of day. */
  setSkyboxGradient(topColor = '#4a6fa5', bottomColor = '#dfe9f3') {
    const sky = this.drawSkyGradient(topColor, bottomColor);
    this.environmentState.sky = { type: 'gradient', top: topColor, bottom: bottomColor };
    return sky;
  }

  /**
   * The automatic sky: its colours follow the time of day (see
   * computeSkyColors), redrawn by applyLighting whenever the time changes.
   */
  setDynamicSky() {
    this.environmentState.sky = { type: 'dynamic' };
    this.applyLighting();
  }

  /** Back to the plain clear-color background (see the camera's clearColor). */
  clearSkybox() {
    this.environmentState.sky = { type: 'none' };
    if (!this.skybox) return;
    this.skybox.destroy();
    this.skybox = null;
  }

  // ------------------------------------------------------------------
  // Sun & moon
  //
  // One directional light stands in for whichever of the sun or moon is
  // up (see computeSkyLight for the maths). A small glowing disc is drawn
  // in the sky in the same direction, so children can see where the light
  // and shadows are coming from. Like the skybox, the disc follows the
  // camera's position so it always looks infinitely far away.
  // ------------------------------------------------------------------

  createCelestialEntity() {
    const disc = new pc.Entity('SunMoonDisc', this.app);
    disc.addComponent('render', {
      type: 'sphere',
      castShadows: false,
      receiveShadows: false
    });
    const mat = new pc.StandardMaterial();
    mat.useLighting = false; // a light source shouldn't be shaded itself
    mat.useFog = false;
    mat.diffuse = new pc.Color(0, 0, 0);
    mat.update();
    disc.render.meshInstances[0].material = mat;
    this.app.root.addChild(disc);
    this.celestial = disc;
  }

  /** @param {number} hours 0–24, e.g. 6.5 for half past six in the morning */
  setTimeOfDay(hours) {
    const t = Number(hours);
    if (!Number.isFinite(t)) return;
    this.environmentState.lighting.timeOfDay = Math.min(Math.max(t, 0), 24);
    this.applyLighting();
  }

  /** Shadows look good but cost frame rate, which matters most on a headset. */
  setShadows(enabled) {
    this.environmentState.lighting.shadows = !!enabled;
    this.applyLighting();
  }

  /** Pushes environmentState.lighting onto the light, ambient, disc and sky. */
  applyLighting() {
    if (!this.app || !this.sun) return;
    const { timeOfDay, shadows } = this.environmentState.lighting;
    const sky = computeSkyLight(timeOfDay);
    this.birds?.setTimeOfDay(timeOfDay);
    this.ambience?.setTimeOfDay(timeOfDay);

    // Direction from the scene towards the sun/moon.
    const e = sky.elevation * pc.math.DEG_TO_RAD;
    const a = sky.azimuth * pc.math.DEG_TO_RAD;
    this.celestialDir.set(Math.cos(e) * Math.cos(a), Math.sin(e), Math.cos(e) * Math.sin(a)).normalize();

    // A directional light shines along its entity's -Y axis, so point +Y
    // at the sun: the light then travels from the sun towards the scene.
    const up = pc.Vec3.UP;
    const axis = new pc.Vec3().cross(up, this.celestialDir);
    const angle = Math.acos(pc.math.clamp(up.dot(this.celestialDir), -1, 1)) * pc.math.RAD_TO_DEG;
    const q = axis.lengthSq() < 1e-8 ? new pc.Quat() : new pc.Quat().setFromAxisAngle(axis.normalize(), angle);
    this.sun.setRotation(q);

    // Weather and the other dimension change the light, the sky and the
    // fog: clouds dim the sun and grey the sky; past the world's edge it all
    // turns violet; lightning flashes everything white for a moment.
    const atm = this.weather?.state() || { overcast: 0, fogNear: 160, fogFar: 480, flash: 0 };
    const d = this.dimension || 0;
    const flash = atm.flash || 0;
    this.sun.light.color = new pc.Color(...sky.color);
    this.sun.light.intensity = sky.intensity * (1 - 0.65 * atm.overcast) * (1 - 0.7 * d) + flash * 1.5;
    this.sun.light.castShadows = shadows && atm.overcast < 0.6;
    const ambient = lerp3(sky.ambient.map((c) => c * (1 - 0.15 * atm.overcast)), OTHERWORLD_AMBIENT, d).map((c) => c + flash * 0.5);
    this.app.scene.ambientLight = new pc.Color(...ambient);

    const colours = computeSkyColors(timeOfDay);
    const grey = (rgb) => {
      const g = (rgb[0] + rgb[1] + rgb[2]) / 3;
      return lerp3(rgb, [g * 0.95, g, g * 1.05], 0.75 * atm.overcast).map((c) => c * (1 - 0.35 * atm.overcast));
    };
    const tint = (hex, other) => {
      const c = lerp3(grey(hexToRgb255(hex)), other, d).map((v) => Math.min(255, v + flash * 120));
      return c;
    };
    const top = tint(colours.top, OTHERWORLD_SKY.top);
    const bottom = tint(colours.bottom, OTHERWORLD_SKY.bottom);
    if (this.environmentState.sky.type === 'dynamic') {
      this.drawSkyGradient(rgb255ToHex(top), rgb255ToHex(bottom));
    }
    // The fog fades into the horizon's colour, so far things melt into the sky.
    const fog = this.app.scene.fog;
    fog.color = new pc.Color(bottom[0] / 255, bottom[1] / 255, bottom[2] / 255);
    fog.start = lerp(atm.fogNear, 6, d);
    fog.end = lerp(atm.fogFar, 120, d);
    this.otherworld?.setVisibility(Math.min(1, Math.max(0.12, (fog.end - 40) / 260)));
    if (this.celestial) this.celestial.enabled = atm.overcast < 0.6 && d < 0.5;

    if (this.celestial) {
      const mat = this.celestial.render.meshInstances[0].material;
      const glow = sky.body === 'sun' ? lerp3([1.0, 0.6, 0.3], [1.0, 0.95, 0.75], smoothstep(15, 35, sky.elevation)) : [0.85, 0.88, 0.95];
      mat.emissive = new pc.Color(...glow);
      mat.update();
      const size = sky.body === 'sun' ? 9 : 6;
      this.celestial.setLocalScale(size, size, size);
      this.updateCelestialPosition();
    }
  }

  /** Keeps the disc a fixed distance from the camera, inside the skybox. */
  updateCelestialPosition() {
    if (!this.celestial || !this.camera) return;
    const p = this.camera.getPosition();
    const d = 120; // skybox radius is 150 (see createSkyboxEntity)
    this.celestial.setPosition(p.x + this.celestialDir.x * d, p.y + this.celestialDir.y * d, p.z + this.celestialDir.z * d);
  }

  // ------------------------------------------------------------------
  // Terrain texturing
  //
  // The ground plane starts as a flat colour (see init()); these swap in a
  // tileable image instead, repeated across the plane rather than
  // stretched once across the whole 60x60 area.
  // ------------------------------------------------------------------

  /**
   * @param {number[]} tiling - [u, v] repeat counts across the ground
   *   plane. Higher = smaller, more repeated tiles.
   * @param {object|null} assetRef - scene-file asset ref, as in setSkyboxImage.
   */
  setTerrainTexture(source, tiling = [10, 10], { assetRef = null } = {}) {
    return new Promise((resolve, reject) => {
      if (!this.app || !this.ground) return reject(new Error('Ground not ready'));

      let fileUrl = source;
      let isObjectUrl = false;
      if (source instanceof Blob || source instanceof File) {
        fileUrl = URL.createObjectURL(source);
        isObjectUrl = true;
      }

      this.app.assets.loadFromUrl(fileUrl, 'texture', (err, asset) => {
        if (isObjectUrl) URL.revokeObjectURL(fileUrl);
        if (err || !asset || !asset.resource) {
          console.error('Failed to load terrain texture:', err);
          return reject(err instanceof Error ? err : new Error(err || 'Invalid image'));
        }

        const texture = asset.resource;
        texture.addressU = pc.ADDRESS_REPEAT;
        texture.addressV = pc.ADDRESS_REPEAT;

        const mat = this.ground.render.meshInstances[0].material;
        mat.diffuseMap = texture;
        mat.diffuse = new pc.Color(1, 1, 1); // let the texture carry the colour
        mat.diffuseMapTiling = new pc.Vec2(tiling[0], tiling[1]);
        mat.update();
        this.environmentState.ground = { type: 'texture', asset: assetRef, tiling: [tiling[0], tiling[1]] };
        resolve(texture);
      });
    });
  }

  /** Back to a flat colour, no image — undoes setTerrainTexture. */
  setTerrainColor(color = DEFAULT_GROUND_COLOR) {
    if (!this.ground) return;
    this.environmentState.ground = { type: 'color', color: rgbToHex(color) };
    const mat = this.ground.render.meshInstances[0].material;
    mat.diffuseMap = null;
    mat.diffuse = new pc.Color(color[0], color[1], color[2]);
    mat.update();
  }

  // ------------------------------------------------------------------
  // Active player (embody a placed object)
  //
  // this.activePlayerId names the entity character movement drives (see
  // stepCharacterMovement); this.playerView says how the camera relates to
  // it — 'normal' leaves the camera alone (independent free-look/orbit,
  // same as when there's no player), 'third-person' chases it,
  // 'first-person' stands inside it. Both are read by updateCamera().
  // ------------------------------------------------------------------

  /**
   * Everything in the world, in the order it was added, for the "Things"
   * list: [{ id, name, type, source, isPlayer, interactable }]. `source`
   * is 'builtin' | 'generated' | 'upload' (kept in "My things") | 'local'
   * (added from this computer without keeping it, so it can't be saved).
   */
  /**
   * A person or animal: from the library's Living tab, or anything that can
   * move by itself (a rigged or animated model, e.g. an AI-made character
   * once it has learnt to walk). Living things get back up when knocked over.
   */
  isLiving(record) {
    return !!record && record.type !== 'environment' && !record.vehicle && !!(record.living || record.animation);
  }

  listSceneItems() {
    return Array.from(this.entities.entries()).map(([id, r]) => ({
      id,
      name: r.name || id,
      type: r.type === 'environment' ? 'environment' : 'object',
      living: this.isLiving(r),
      source: r.assetRef?.source || 'local',
      isPlayer: id === this.activePlayerId,
      interactable: !!r.interactable
    }));
  }

  /**
   * How heavy the world is for a headset (worldWeight.js): detail, parts and
   * picture memory, as light / heavy / tooHeavy, with the heaviest things.
   */
  measureWorldWeight() {
    const things = [];
    for (const [id, r] of this.entities) things.push({ id, name: r.name || id, entity: r.entity });
    return measureWorld(things);
  }

  emitEntitiesChange() {
    this.refreshWorldArea();
    this.onEntitiesChange?.(this.listSceneItems());
  }

  /** Gives a placed object or environment a new display name (saved with the world). */
  renameEntity(assetId, name) {
    const record = this.entities.get(assetId);
    if (!record) return false;
    const clean = String(name ?? '').replace(/\s+/g, ' ').trim().slice(0, 60);
    if (!clean || clean === record.name) return false;
    record.name = clean;
    this.emitTransform(assetId);
    this.emitEntitiesChange();
    return true;
  }

  /** Objects (not environments) that can be picked as the active player. */
  listPlayableEntities() {
    return Array.from(this.entities.entries())
      .filter(([, r]) => r.type !== 'environment')
      .map(([id, r]) => ({ id, name: r.name || id }));
  }

  /**
   * Makes `assetId` the active player: character movement now moves this
   * object instead of the free-look camera. Camera behaviour depends on
   * the current playerView (see setPlayerView).
   */
  setActivePlayer(assetId) {
    if (!this.entities.has(assetId)) return false;
    if (this.driving && this.driving.vehicleId !== assetId) this.exitVehicle({ becomePlayer: false, force: true });
    this.activePlayerId = assetId;
    this.flying = false;
    // Start with the camera behind it, looking the way it faces, so W goes
    // "into" the screen.
    this.orbit.yaw = this.entities.get(assetId).rotation[1] + 180;
    this.vertical = null;
    this.standPlayerOnSurface(assetId);
    this.onPlayerChange?.(this.activePlayerId);
    this.updateCamera();
    this.emitEntitiesChange();
    return true;
  }

  /** Stop controlling any object; movement goes back to the free-look camera. */
  clearActivePlayer() {
    if (!this.activePlayerId) return;
    if (this.driving) this.exitVehicle({ becomePlayer: false, force: true });
    // Keep the camera exactly where it ended up (e.g. mid-chase-cam)
    // instead of snapping back to wherever the free-look camera was left
    // before player mode started.
    this.insideTarget = this.camera.getPosition().clone();
    this.activePlayerId = null;
    this.onPlayerChange?.(null);
    this.updateCamera();
    this.emitEntitiesChange();
  }

  /** @param {'normal'|'first-person'|'third-person'} mode */
  setPlayerView(mode) {
    if (!['normal', 'first-person', 'third-person'].includes(mode)) return;
    this.playerView = mode;
    this.updateCamera();
  }

  // ------------------------------------------------------------------
  // Character movement (walk / run)
  // ------------------------------------------------------------------

  /**
   * Merges partial movement input, e.g. { forward: true }. Called by the
   * Controls components on every keydown/keyup rather than once per frame —
   * cheap object writes, no per-frame cost until stepCharacterMovement runs.
   */
  setMoveInput(partial) {
    // A press is remembered until the next frame uses it, so even a tap
    // shorter than one frame still jumps.
    if (partial.jump && !this.moveInput.jump) {
      this.jumpRequested = true;
    }
    if (partial.running && !this.moveInput.running) this.tapBoost();
    // Superpower keys (F, Q): once per press.
    if (partial.blast && !this.moveInput.blast) this.superpowers?.use('blast');
    if (partial.dash && !this.moveInput.dash) this.superpowers?.use('dash');
    Object.assign(this.moveInput, partial);
  }

  /** Maximum jump height in metres (clamped to the slider's range). */
  setJumpHeight(metres) {
    const h = Number(metres);
    if (Number.isFinite(h)) this.jumpHeight = pc.math.clamp(h, JUMP_HEIGHT_MIN, JUMP_HEIGHT_MAX);
  }

  /** True while the player (or the free-look viewpoint) is in the air. */
  isJumping() {
    return !!this.vertical?.airborne;
  }

  /**
   * The first connected standard gamepad: left stick (with a dead zone so a
   * resting stick doesn't drift), A to jump, left-stick click or a full push
   * to run. Null if there's none.
   */
  readGamepad() {
    const pads = typeof navigator !== 'undefined' && navigator.getGamepads ? navigator.getGamepads() : [];
    const pad = Array.from(pads || []).find((g) => g && g.connected && g.mapping === 'standard');
    if (!pad) return null;
    const dead = 0.15;
    let x = pad.axes[0] || 0;
    let y = pad.axes[1] || 0;
    const m = Math.hypot(x, y);
    if (m < dead) {
      x = 0;
      y = 0;
    } else {
      const scale = Math.min(1, (m - dead) / (1 - dead)) / m;
      x *= scale;
      y *= scale;
    }
    return { x, z: -y, run: !!pad.buttons[10]?.pressed || m > 0.95, jump: !!pad.buttons[0]?.pressed };
  }

  /**
   * Keyboard and gamepad combined: z = forward/back and x = step sideways
   * (length 0..1, so a half-pushed gamepad stick walks slowly), and
   * turn = -1..1 (← / → or the stick sideways; > 0 turns right).
   */
  readMoveInput() {
    const i = this.moveInput;
    let x = (i.right ? 1 : 0) - (i.left ? 1 : 0); // A/D: step sideways
    let z = (i.forward ? 1 : 0) - (i.backward ? 1 : 0);
    let turn = (i.turnRight ? 1 : 0) - (i.turnLeft ? 1 : 0);
    let running = i.running;
    let jumpHeld = i.jump;
    const descendHeld = !!i.descend;
    const pad = this.readGamepad();
    if (pad) {
      turn += pad.x; // left stick sideways turns, like ←/→
      z += pad.z;
      running = running || pad.run;
      if (pad.run && !this.padRunWasDown) this.tapBoost();
      this.padRunWasDown = pad.run;
      jumpHeld = jumpHeld || pad.jump;
      if (pad.jump && !this.padJumpWasDown) this.jumpRequested = true;
      this.padJumpWasDown = pad.jump;
    }
    const len = Math.hypot(x, z);
    if (len > 1) {
      x /= len;
      z /= len;
    }
    return { x, z, turn: pc.math.clamp(turn, -1, 1), running, jumpHeld, descendHeld };
  }

  /**
   * Advances the "standing" position (or, with an active player set, that
   * entity's position — see setActivePlayer) by one frame's worth of
   * WASD/arrow-key input, called every engine tick. Movement is
   * first-person: forward/back/strafe relative to the direction the camera
   * is currently looking, on the horizontal plane only — pitch (looking up/
   * down) is deliberately ignored for the movement direction so tilting the
   * view doesn't make you fly.
   *
   * Pressing a movement key while still orbiting, with no active player and
   * no insideTarget set yet, converts the current orbit view into a
   * standing position at the camera's present location, so "walk" works
   * immediately rather than requiring viewFromCenter() first.
   */
  // ------------------------------------------------------------------
  // Speed: each object can have its own top speed and pick-up (saved with
  // the world). Tapping Shift again and again builds a boost towards the
  // top speed; stop tapping and it fades back.
  // ------------------------------------------------------------------

  setSpeedChangeHandler(fn) {
    this.onSpeedChange = fn;
  }

  /** Which speed range an object uses: its vehicle mode, or 'character'. */
  speedKind(record) {
    return (record?.vehicle && SPEED_RANGES[record.vehicle] && record.vehicle) || 'character';
  }

  /** An object's top speed (m/s) and pick-up, with the defaults filled in. */
  getMovement(assetId) {
    const record = this.entities.get(assetId);
    if (!record) return null;
    const kind = this.speedKind(record);
    const range = SPEED_RANGES[kind];
    const m = record.movement || {};
    return {
      kind,
      topSpeed: pc.math.clamp(m.topSpeed ?? range.min, range.min, range.max),
      pickup: pc.math.clamp(m.pickup ?? 1, PICKUP_RANGE.min, PICKUP_RANGE.max),
      custom: !!record.movement
    };
  }

  setMovement(assetId, { topSpeed, pickup } = {}) {
    const record = this.entities.get(assetId);
    if (!record || record.type === 'environment') return false;
    const now = this.getMovement(assetId);
    record.movement = {
      topSpeed: Number.isFinite(topSpeed) ? topSpeed : now.topSpeed,
      pickup: Number.isFinite(pickup) ? pickup : now.pickup
    };
    return true;
  }

  /** What's moving now: the vehicle being driven, the player, or nothing (the viewpoint). */
  moverMovement() {
    const id = this.driving?.vehicleId || this.activePlayerId;
    return (id && this.getMovement(id)) || { kind: 'character', topSpeed: SPEED_RANGES.character.min, pickup: 1 };
  }

  /** A Shift press: a kick of boost. */
  tapBoost() {
    const { pickup } = this.moverMovement();
    this.boost.level = Math.min(1, this.boost.level + BOOST_PER_TAP * pickup);
    this.boost.sinceTap = 0;
  }

  /** Fades the boost once the taps stop, and quickly if it isn't going anywhere. */
  fadeBoost(dt, going) {
    const b = this.boost;
    b.sinceTap += dt;
    if (!going) b.level = Math.max(0, b.level - BOOST_FADE * 4 * dt);
    else if (b.sinceTap > BOOST_HOLD) b.level = Math.max(0, b.level - BOOST_FADE * dt);
  }

  /**
   * Keeps movers inside the world: the ground plane, or the places in it if
   * they're bigger. Returns true if it had to stop at the edge (so Flash
   * speed can't run off into the sky).
   */
  clampToWorld(pos, margin = 0, { inside = false } = {}) {
    // Players and vehicles may go on past the edge, into the other dimension
    // (a very long way); wanderers stay in the world itself.
    const area = inside
      ? this.worldArea || (this.worldArea = this.computeWorldArea())
      : { minX: -FAR_LIMIT, maxX: FAR_LIMIT, minZ: -FAR_LIMIT, maxZ: FAR_LIMIT };
    const x = pc.math.clamp(pos.x, area.minX + margin, area.maxX - margin);
    const z = pc.math.clamp(pos.z, area.minZ + margin, area.maxZ - margin);
    const hit = x !== pos.x || z !== pos.z;
    pos.x = x;
    pos.z = z;
    return hit;
  }

  /** Tells the UI how fast the player is going, a few times a second. */
  reportSpeed(speed) {
    const now = performance.now();
    if (!this.onSpeedChange || now - this.lastSpeedReport < 120) return;
    this.lastSpeedReport = now;
    this.onSpeedChange({ speed: Math.abs(speed), boost: this.boost.level });
  }

  stepCharacterMovement(dt) {
    if (this.isInVR()) return; // VR moves by teleport instead
    dt = Math.min(dt, 0.05); // a long frame (tab switch) mustn't fling the character
    if (this.driving) {
      this.stepVehicle(dt);
      return;
    }

    const input = this.readMoveInput();
    const playerRecord = this.activePlayerId && this.entities.get(this.activePlayerId);

    // Turning (← / →): the player turns on the spot, and the camera turns
    // with it so it stays behind (or, in first person, keeps looking the way
    // it faces). With no player, ← / → turn the view. Turning right lowers
    // the yaw in both conventions used here.
    // Reversing steers like a car: with S held, → swings the back of the
    // player to the right (so its front turns left), and ← the other way.
    const reversing = playerRecord && input.z < -0.05;
    const turnDeg = input.turn * this.turnSpeed * dt * (reversing ? -1 : 1);
    if (turnDeg) {
      if (playerRecord) {
        const [rx, ry, rz] = playerRecord.rotation;
        this.setEntityRotation(this.activePlayerId, [rx, ry - turnDeg, rz]);
      }
      if (playerRecord || this.insideTarget) this.orbit.yaw -= turnDeg;
    }

    // Which way is "forward": the player's own facing (glTF models face +Z,
    // turned by its Y rotation), or the camera's when there's no player.
    let forward;
    if (playerRecord) {
      const ry = playerRecord.rotation[1] * pc.math.DEG_TO_RAD;
      forward = new pc.Vec3(Math.sin(ry), 0, Math.cos(ry));
    } else {
      const yaw = this.orbit.yaw * pc.math.DEG_TO_RAD;
      forward = new pc.Vec3(-Math.sin(yaw), 0, -Math.cos(yaw));
    }
    // Right-hand "right" vector for a Y-up world: cross(forward, up).
    const right = new pc.Vec3(-forward.z, 0, forward.x);

    // Wanted velocity, scaled by how far the stick is pushed. Holding Shift
    // runs; tapping it again and again builds towards the top speed.
    // Backing up is slower (BACKWARD_SPEED) and never a run.
    const movement = this.moverMovement();
    this.fadeBoost(dt, input.z > 0 || input.x !== 0);
    const powers = playerRecord ? this.superpowers.active() : new Set();
    let speed = input.running ? this.runSpeed : this.walkSpeed;
    if (this.boost.level > 0) speed = Math.max(speed, this.runSpeed + this.boost.level * (movement.topSpeed - this.runSpeed));
    if (powers.has('speed')) speed *= SPEED_FACTOR;
    const along = input.z * (input.z >= 0 ? speed : this.walkSpeed * BACKWARD_SPEED * (powers.has('speed') ? SPEED_FACTOR : 1));
    const side = input.x * speed;
    const want = new pc.Vec3(right.x * side + forward.x * along, 0, right.z * side + forward.z * along);
    // Ease towards it: about 0.1 s to get going (sooner or later with the
    // pick-up setting), a little longer to stop.
    const k = 1 - Math.exp(-(want.lengthSq() > 0 ? 12 * movement.pickup : 9) * dt);
    this.moveVelocity.x += (want.x - this.moveVelocity.x) * k;
    this.moveVelocity.z += (want.z - this.moveVelocity.z) * k;
    if (want.lengthSq() === 0 && this.moveVelocity.lengthSq() < 0.0004) this.moveVelocity.set(0, 0, 0);
    const moving = this.moveVelocity.lengthSq() > 1e-6;

    // Flying: Space goes up and C comes down instead of jumping.
    const flyInput = powers.has('fly') ? (input.jumpHeld ? 1 : 0) - (input.descendHeld ? 1 : 0) : 0;
    if (!powers.has('fly') && this.flying) {
      // Lost the power in mid-air: it falls.
      this.flying = false;
      this.vertical = { mover: this.activePlayerId, vy: 0, airborne: true, cut: true, takeoff: 0 };
    }

    // Nothing to move, turn or jump: leave the camera alone.
    if (!moving && !turnDeg && !this.jumpRequested && !this.vertical?.airborne && !this.flying && !flyInput) return;

    if (!playerRecord && !this.insideTarget) {
      // Turning or jumping alone in the orbit view does nothing (there's
      // nobody to move); walking switches to "standing" where the camera is.
      if (!moving) {
        this.jumpRequested = false;
        return;
      }
      const p = this.camera.getPosition();
      this.insideTarget = new pc.Vec3(p.x, p.y, p.z);
    }

    const mover = playerRecord ? this.activePlayerId : 'viewpoint';
    const excludeId = playerRecord ? this.activePlayerId : null;
    const pos = playerRecord ? playerRecord.entity.getPosition().clone() : this.insideTarget.clone();
    // Where its feet are and how tall it is: the player's own model, or a
    // person-height viewpoint.
    const body = playerRecord ? this.playerBody(playerRecord) : { feetOffset: VIEWPOINT_EYE_HEIGHT, height: VIEWPOINT_EYE_HEIGHT };
    let feet = pos.y - body.feetOffset;
    this.stepHeight = Math.min(STEP_HEIGHT, body.height * STEP_SHARE);

    // Placed below an environment's raised floor (or under an object)?
    // Climb out onto its top rather than being stuck inside it.
    if (!this.vertical?.airborne) {
      const top = this.embeddedTop(pos.x, pos.z, feet, body.height, excludeId);
      if (top !== null) feet = top;
    }

    // Horizontal: blocked only by the parts of other objects at its height
    // (their real shape, see collisionShape.js), so it can walk under
    // nothing and over low things, and jump past or onto anything.
    const startX = pos.x;
    const startZ = pos.z;
    if (moving) {
      // In small steps, so even at Flash speed it can't jump through a wall.
      const step = this.moveVelocity.clone().mulScalar(dt);
      const n = Math.min(MAX_SUBSTEPS, Math.max(1, Math.ceil(step.length() / (this.characterRadius * 0.5))));
      step.mulScalar(1 / n);
      for (let i = 0; i < n; i++) {
        const next = this.resolveMove(pos.x, pos.z, step, excludeId, feet, feet + body.height);
        if (next.x === pos.x && next.z === pos.z) break;
        pos.x = next.x;
        pos.z = next.z;
      }
      if (this.clampToWorld(pos, this.characterRadius)) this.boost.level = 0;
    }
    this.reportSpeed(Math.hypot(this.moveVelocity.x, this.moveVelocity.z));

    // Vertical: jumping, standing on tops, stepping up small ledges and
    // falling off edges.
    // Up a ramp, the ground ahead may have risen by a slope's worth.
    const climbed = this.vertical?.airborne ? 0 : MAX_SLOPE * Math.hypot(pos.x - startX, pos.z - startZ);
    const ground = this.groundBelow(pos.x, pos.z, feet + climbed, excludeId);
    const ceiling = this.ceilingAbove(pos.x, pos.z, feet + body.height, excludeId);
    if (powers.has('fly') && (this.flying || flyInput > 0)) {
      // Flying: up and down at FLY_CLIMB, hovering in between, no gravity;
      // it lands (and walks again) when it comes down onto something.
      this.jumpRequested = false;
      this.vertical = null;
      this.flying = true;
      feet += flyInput * FLY_CLIMB * dt;
      feet = Math.min(feet, ceiling - body.height, FLY_CEILING);
      const below = this.groundBelow(pos.x, pos.z, feet, excludeId);
      if (feet <= below + 0.02 && flyInput <= 0) {
        feet = below;
        this.flying = false;
      }
      feet = Math.max(feet, below);
      pos.y = feet + body.feetOffset;
    } else {
      if (powers.has('fly')) this.jumpRequested = false; // Space flies instead
      const jumpHeight = powers.has('jump') ? Math.max(this.jumpHeight * 3, SUPER_JUMP) : this.jumpHeight;
      pos.y = this.stepVertical(mover, feet, ground, input.jumpHeld, dt, ceiling - body.height, jumpHeight) + body.feetOffset;
    }

    if (playerRecord) {
      playerRecord.entity.setPosition(pos.x, pos.y, pos.z);
      if (Math.hypot(this.moveVelocity.x, this.moveVelocity.z) > 0.3) this.playerMovedAt = performance.now();
      this.emitTransform(this.activePlayerId);
    } else {
      this.insideTarget.set(pos.x, pos.y, pos.z);
    }
    this.updateCamera();
  }

  /**
   * One frame of up-and-down movement for `mover` (the player's id, or
   * 'viewpoint'), given its feet height and the ground under it (the floor,
   * or the top of whatever it's over). A jump press launches at the speed
   * that reaches jumpHeight; releasing while still rising fast cuts the
   * speed to what reaches the tap height, so the longer the key is held, the
   * higher it goes. It lands on whatever top it comes down on, and stops
   * rising where its head would go through a ceiling (maxFeet). Returns the
   * new feet height.
   */
  stepVertical(mover, feet, ground, held, dt, maxFeet = Infinity, jumpHeight = this.jumpHeight) {
    let v = this.vertical;
    if (!v || v.mover !== mover) v = this.vertical = { mover, vy: 0, airborne: false, cut: true, takeoff: feet };

    if (this.jumpRequested) {
      this.jumpRequested = false;
      if (!v.airborne) {
        Object.assign(v, { airborne: true, vy: Math.sqrt(2 * GRAVITY * jumpHeight), cut: false, takeoff: feet });
      }
    }

    if (!v.airborne) {
      // Walking: follow the ground up small steps; drop off anything higher.
      if (feet - ground <= this.stepHeight) return ground;
      Object.assign(v, { airborne: true, vy: 0, cut: true, takeoff: feet });
    }

    if (!held && !v.cut) {
      v.cut = true;
      const tapHeight = Math.min(jumpHeight, Math.max(JUMP_TAP_MIN, jumpHeight * JUMP_TAP_SHARE));
      v.vy = Math.min(v.vy, Math.sqrt(2 * GRAVITY * tapHeight));
    }
    // Exact motion under constant gravity, so the height reached doesn't
    // depend on the frame rate (a slow laptop jumps as high as a fast one).
    let next = feet + v.vy * dt - 0.5 * GRAVITY * dt * dt;
    v.vy -= GRAVITY * dt;
    if (next > maxFeet && v.vy > 0) {
      // Bumped its head on a ceiling: stop rising.
      next = Math.max(feet, maxFeet);
      v.vy = 0;
    }
    if (next <= ground && v.vy <= 0) {
      Object.assign(v, { airborne: false, vy: 0 }); // landed (on the floor or on top of something)
      return ground;
    }
    return next;
  }


  // ------------------------------------------------------------------
  // Collision (lightweight, horizontal-only — no physics engine)
  //
  // The character is treated as a vertical cylinder of radius
  // characterRadius and tested against every other placed object's world
  // AABB on the x/z plane only; height is ignored. That's a deliberate
  // simplification (a real body could duck under a low shelf, or walk
  // under something floating overhead) but it's enough to stop the
  // reported "you can currently walk through a placed object" bug without
  // a physics body. Environments are never obstacles — they're the
  // walkable world itself, not something placed *in* it.
  // ------------------------------------------------------------------

  /** World AABBs of every placed object other than `excludeId`. */
  getObstacleBoxes(excludeId) {
    const boxes = [];
    this.entities.forEach((record, id) => {
      if (id === excludeId || record.type === 'environment') return;
      const box = this.getWorldAabb(record.entity);
      if (box) boxes.push(box);
    });
    return boxes;
  }

  /** True if a circle at (cx, cz) with the given radius overlaps `box` on x/z. */
  circleHitsBox(cx, cz, radius, box) {
    const minX = box.center.x - box.halfExtents.x;
    const maxX = box.center.x + box.halfExtents.x;
    const minZ = box.center.z - box.halfExtents.z;
    const maxZ = box.center.z + box.halfExtents.z;
    const nearestX = pc.math.clamp(cx, minX, maxX);
    const nearestZ = pc.math.clamp(cz, minZ, maxZ);
    const dx = cx - nearestX;
    const dz = cz - nearestZ;
    return dx * dx + dz * dz < radius * radius;
  }

  /** True if a character circle at (x, z) would overlap any obstacle. */
  isPositionBlocked(x, z, excludeId, radius = this.characterRadius) {
    return this.getObstacleBoxes(excludeId).some((box) =>
      this.circleHitsBox(x, z, radius, box)
    );
  }

  /**
   * Applies a horizontal `move` from (fromX, fromZ), stopping short of
   * obstacles instead of passing through them. Tries the full move first,
   * then each axis alone — walking into a wall at an angle slides you
   * along it instead of just stopping dead — and falls back to staying put
   * if even that's blocked (e.g. wedged in a corner).
   */
  resolveMove(fromX, fromZ, move, excludeId, feet = null, head = null) {
    // With a height range, use the shape-fitted test; without (VR teleport),
    // the simple footprint boxes.
    const blocked = (x, z) => {
      if (feet === null) return this.isPositionBlocked(x, z, excludeId);
      if (!this.isBlockedAt(x, z, feet, head, excludeId)) return false;
      // Up a ramp the front of the footprint is always a little higher than
      // the feet. Stand on the ground under the next spot (if it's only a
      // slope's rise higher) and look again: only a real wall still blocks.
      const g = this.groundBelow(x, z, feet + MAX_SLOPE * Math.hypot(x - fromX, z - fromZ), excludeId);
      return g <= feet || this.isBlockedAt(x, z, g, g + (head - feet), excludeId, this.characterRadius, MAX_SLOPE * this.characterRadius);
    };
    // Already inside something (dropped into a wall)? Let it walk out.
    if (feet !== null && blocked(fromX, fromZ)) return { x: fromX + move.x, z: fromZ + move.z };
    const tryPos = (x, z) => (blocked(x, z) ? null : { x, z });
    return (
      tryPos(fromX + move.x, fromZ + move.z) ||
      tryPos(fromX + move.x, fromZ) ||
      tryPos(fromX, fromZ + move.z) || { x: fromX, z: fromZ }
    );
  }

  // ------------------------------------------------------------------
  // Shape-fitted collision (see collisionShape.js)
  // ------------------------------------------------------------------

  /** An object's height columns, rebuilt only after it's turned or resized. */
  getCollisionShape(record) {
    const key = shapeKey(record);
    if (record.collision?.key === key) return record.collision.cols;
    if (record.type === 'environment') {
      // Environments are big (a city is ~700k triangles), so their columns
      // are built in a worker. Until they're ready, they have no collision.
      this.buildEnvironmentShape(record, key);
      return null;
    }
    record.collision = { key, cols: buildColumns(record.entity) };
    return record.collision.cols;
  }

  /** Starts building an environment's height columns off the main thread. */
  buildEnvironmentShape(record, key) {
    record.collision = { key, cols: null };
    const input = collectTriangles(record.entity);
    if (!input) return;
    const done = (cols) => {
      if (record.collision?.key === key) record.collision.cols = cols;
      for (const [id, r] of this.entities) if (r === record) this.setLoading(`floors:${id}`, null);
      this.settleView();
    };
    try {
      this.collisionWorker ||= this.createCollisionWorker();
    } catch {
      this.collisionWorker = null;
    }
    if (!this.collisionWorker) {
      done(rasterize(input, ENVIRONMENT_DETAIL)); // no workers: build here
      return;
    }
    const id = (this.collisionJobId = (this.collisionJobId || 0) + 1);
    this.collisionJobs.set(id, done);
    this.collisionWorker.postMessage({ id, input, detail: ENVIRONMENT_DETAIL }, [input.tris.buffer, input.boxes.buffer]);
  }

  createCollisionWorker() {
    const worker = new Worker(new URL('./collisionWorker.js', import.meta.url), { type: 'module' });
    this.collisionJobs = new Map();
    worker.onmessage = (e) => {
      const { id, cols, error } = e.data;
      const done = this.collisionJobs.get(id);
      this.collisionJobs.delete(id);
      if (error) console.warn('Could not build environment collision:', error);
      done?.(error ? null : cols);
    };
    return worker;
  }

  /**
   * Calls visit(bottom, top) in world heights for every column of every
   * other object that a circle of radius r (default: the character's) at
   * (x, z) touches.
   */
  forEachColumnNear(x, z, excludeId, visit, r = this.characterRadius) {
    this.entities.forEach((record, id) => {
      // Hidden (a driver inside a car), or riding on top of what's moving.
      if (id === excludeId || !record.entity.enabled || id === this.driving?.driverId) return;
      // Pushed about by physics while playing: the player pushes it (by
      // momentum, physics.js) instead of being stopped by it, unless it's
      // too heavy to push, which stops the player like anything else.
      const physics = this.behaviourRunner?.physics;
      if (physics?.isDynamic(id) && !physics.isHeavy(id)) return;
      if (record.type !== 'environment') {
        // Quick skip for objects nowhere near (environments are everywhere).
        const box = this.getWorldAabb(record.entity);
        if (!box) return;
        if (Math.abs(x - box.center.x) > box.halfExtents.x + r || Math.abs(z - box.center.z) > box.halfExtents.z + r) return;
      }
      const cols = this.getCollisionShape(record);
      if (!cols) return;
      const o = record.entity.getPosition();
      forEachSpanInCircle(cols, x - o.x, z - o.z, r, (lo, hi) => visit(o.y + lo, o.y + hi));
    });
  }

  /**
   * The lowest underside of anything above `head` at (x, z), or Infinity:
   * jumping stops there instead of going through a ceiling.
   */
  ceilingAbove(x, z, head, excludeId) {
    let ceiling = Infinity;
    this.forEachColumnNear(x, z, excludeId, (bottom) => {
      if (bottom >= head - 0.05 && bottom < ceiling) ceiling = bottom;
    }, this.characterRadius * 0.35);
    return ceiling;
  }

  /**
   * If the character is buried in something no taller than itself (placed
   * under a city street or a raised classroom floor, or an object was put on
   * top of it), the top to climb out onto; else null. Taller things (walls)
   * don't count: those it can walk out of.
   */
  embeddedTop(x, z, feet, height, excludeId) {
    let top = null;
    this.forEachColumnNear(x, z, excludeId, (bottom, spanTop) => {
      if (bottom < feet + height && spanTop > feet + this.stepHeight && spanTop <= feet + height) {
        if (top === null || spanTop > top) top = spanTop;
      }
    }, this.characterRadius * 0.35);
    return top;
  }

  /** Lifts the player out of anything it was placed inside (see embeddedTop). */
  standPlayerOnSurface(assetId) {
    const record = this.entities.get(assetId);
    if (!record) return;
    const body = this.playerBody(record);
    const p = record.entity.getPosition();
    this.stepHeight = Math.min(STEP_HEIGHT, body.height * STEP_SHARE);
    const top = this.embeddedTop(p.x, p.z, p.y - body.feetOffset, body.height, assetId);
    if (top !== null) {
      record.entity.setPosition(p.x, top + body.feetOffset, p.z);
      this.emitTransform(assetId);
    }
  }

  /**
   * The highest top at (x, z) no higher than maxY: the floor of an
   * environment, a desk, a roof... or FLOOR_Y if there's nothing.
   */
  surfaceBelow(x, z, maxY, excludeId = null) {
    let y = FLOOR_Y;
    this.forEachColumnNear(x, z, excludeId, (bottom, top) => {
      if (top <= maxY && top > y) y = top;
    }, 0.05);
    return y;
  }

  /** True if something at (x, z) is in the way of a body from `feet` to `head`. */
  isBlockedAt(x, z, feet, head, excludeId, radius = this.characterRadius, rise = 0) {
    // `rise`: extra height allowed across the footprint (standing on a slope).
    let blocked = false;
    this.forEachColumnNear(x, z, excludeId, (bottom, top) => {
      if (top > feet + this.stepHeight + rise && bottom < head) blocked = true;
    }, radius);
    return blocked;
  }

  /**
   * The ground along a line from (x, z), `count` points `spacing` apart in
   * direction (dx, dz), following it only where it rises gradually (a ramp
   * or slope, at most MAX_SLOPE): a sudden rise (a wall, a box) isn't ground.
   * `start` is the ground at the first point.
   */
  groundAlong(x, z, dx, dz, spacing, count, start, excludeId) {
    const out = [start];
    let prev = start;
    for (let k = 1; k < count; k++) {
      // Tops at most a slope's rise above the last point (groundBelow adds
      // stepHeight, so take it off again here).
      prev = this.groundBelow(x + dx * spacing * k, z + dz * spacing * k, prev + MAX_SLOPE * spacing - this.stepHeight + 0.02, excludeId);
      out.push(prev);
    }
    return out;
  }

  /**
   * The highest top at (x, z) that feet at this height can stand on (or the
   * floor). Only the middle of the character counts: if its whole footprint
   * did, its front edge would lift it a little at a time up a sloped side
   * (a car's nose) like a ramp. The full footprint still blocks (see
   * isBlockedAt), so anything rising more than stepHeight within it is a
   * wall, while a low kerb is stepped onto.
   */
  groundBelow(x, z, feet, excludeId) {
    let ground = FLOOR_Y;
    this.forEachColumnNear(x, z, excludeId, (bottom, top) => {
      if (top <= feet + this.stepHeight && top > ground) ground = top;
    }, this.characterRadius * 0.35);
    return ground;
  }

  /**
   * The player's feet (entity y minus feetOffset) and height, measured from
   * its model once and again only after it's resized or tilted, so an
   * animated model's moving legs don't make it bob up and down.
   */
  playerBody(record) {
    const [rx, , rz] = record.rotation;
    const key = `${record.scaleLevel}|${record.baseScale}|${rx.toFixed(1)}|${rz.toFixed(1)}`;
    if (record.body?.key !== key) {
      const box = this.getWorldAabb(record.entity);
      const y = record.entity.getPosition().y;
      record.body = box
        ? { key, feetOffset: y - (box.center.y - box.halfExtents.y), height: Math.max(0.2, box.halfExtents.y * 2) }
        : { key, feetOffset: 0, height: 1.6 };
    }
    return record.body;
  }

  /**
   * If `assetId` overlaps another placed object, nudges it directly away
   * from the nearest offending object's centre (x/z only) in grid-sized
   * steps until clear, up to `maxTries`. Called after a non-environment
   * asset is loaded/placed, so click-to-add and drag-drop can't stack two
   * objects on top of each other. Best-effort: in a crowded corner it may
   * exhaust its tries and leave a small overlap rather than shove the
   * object arbitrarily far from where the user dropped it.
   */
  resolveObjectOverlap(assetId, maxTries = 12) {
    const record = this.entities.get(assetId);
    if (!record || record.type === 'environment') return;

    for (let i = 0; i < maxTries; i++) {
      const box = this.getWorldAabb(record.entity);
      if (!box) return;
      const hit = this.getObstacleBoxes(assetId).find((o) =>
        this.boxesOverlap2D(box, o)
      );
      if (!hit) return;

      const p = record.entity.getPosition();
      let dx = box.center.x - hit.center.x;
      let dz = box.center.z - hit.center.z;
      if (Math.abs(dx) < 1e-4 && Math.abs(dz) < 1e-4) dx = 1; // exactly stacked
      const len = Math.hypot(dx, dz);
      // Step outward by roughly one grid cell or the object's own footprint,
      // whichever is bigger, rather than computing the exact penetration
      // depth — cheaper, and a couple of extra tries costs nothing here.
      const step = Math.max(GRID_SIZE, box.halfExtents.x, box.halfExtents.z);
      const snapped = this.snapToGrid(p.x + (dx / len) * step, p.z + (dz / len) * step);
      record.entity.setPosition(snapped.x, p.y, snapped.z);
    }
  }

  /** AABB overlap test on x/z only (ignores height, like the rest of this section). */
  boxesOverlap2D(a, b) {
    return (
      Math.abs(a.center.x - b.center.x) < a.halfExtents.x + b.halfExtents.x &&
      Math.abs(a.center.z - b.center.z) < a.halfExtents.z + b.halfExtents.z
    );
  }

  // ------------------------------------------------------------------
  // Interaction (proximity + "E" key)
  //
  // Any entity can be marked with setInteractable({ label, action }).
  // Every frame, updateInteractionPrompt() finds the nearest interactable
  // within interactRadius of wherever the character currently is (reusing
  // getCharacterPosition, the same position stepCharacterMovement drives)
  // and reports it via onInteractionPromptChange so the UI can show a
  // "Press E to <label>" hint. Pressing E calls triggerInteraction(), which
  // passes that entity's action (plain data, so it can be saved) to the
  // handler set with setInteractionHandler — what actually happens is up to
  // the app; the engine only handles "is the character close enough, and
  // did they press the button".
  // ------------------------------------------------------------------

  /**
   * Mark `assetId` as something the character can interact with up close.
   * `action` is plain data (e.g. { type: 'message', text: 'Hi!' }) so it can
   * be saved; what each action type does is up to setInteractionHandler.
   */
  setInteractable(assetId, { label = 'Interact', action = null } = {}) {
    const record = this.entities.get(assetId);
    if (!record) return false;
    record.interactable = { label, action };
    this.emitEntitiesChange();
    return true;
  }

  /** fn(entityId, action) runs when the player presses E near an interactable. */
  setInteractionHandler(fn) {
    this.interactionHandler = fn;
  }

  /** Remove the interactable marking (e.g. a "used up" object). */
  clearInteractable(assetId) {
    const record = this.entities.get(assetId);
    if (!record) return false;
    record.interactable = null;
    this.emitEntitiesChange();
    return true;
  }

  /**
   * Where "the character" is, for both collision and interaction: the
   * active player entity if there is one, otherwise the free-look
   * "standing" point — same source stepCharacterMovement reads/writes.
   */
  getCharacterPosition() {
    const playerRecord = this.activePlayerId && this.entities.get(this.activePlayerId);
    if (playerRecord) return playerRecord.entity.getPosition();
    return this.insideTarget || this.camera.getPosition();
  }

  /** Called once per frame from the update loop. */
  updateInteractionPrompt() {
    // Vehicles first: get out while driving, or get in when standing next
    // to one as a character.
    let prompt = null;
    if (this.driving) {
      const v = this.entities.get(this.driving.vehicleId);
      const name = v?.name || 'vehicle';
      if (this.isAirborne()) prompt = { kind: 'land', id: this.driving.vehicleId, label: `Land (hold C) to get out of the ${name}` };
      else prompt = { kind: 'exit', id: this.driving.vehicleId, label: this.driving.mode === 'ride' ? `Get off the ${name}` : `Get out of the ${name}` };
    } else if (this.activePlayerId) {
      const vehicleId = this.nearbyVehicle();
      if (vehicleId) {
        const v = this.entities.get(vehicleId);
        prompt = { kind: 'enter', id: vehicleId, label: v.vehicle === 'ride' ? `Get on the ${v.name}` : `Get in the ${v.name}` };
      }
    }

    if (!prompt) {
      const pos = this.getCharacterPosition();
      let nearestId = null;
      let nearestDist = this.interactRadius;
      this.entities.forEach((record, id) => {
        // Can't interact with whatever you're currently embodying.
        if (!record.interactable || id === this.activePlayerId) return;
        const box = this.getWorldAabb(record.entity);
        const center = box ? box.center : record.entity.getPosition();
        const dist = Math.hypot(pos.x - center.x, pos.z - center.z);
        if (dist < nearestDist) {
          nearestDist = dist;
          nearestId = id;
        }
      });
      if (nearestId) prompt = { kind: 'interact', id: nearestId, label: this.entities.get(nearestId).interactable.label };
    }

    const key = prompt ? `${prompt.kind}:${prompt.id}:${prompt.label}` : null;
    if (key === this.activePromptKey) return;
    this.activePromptKey = key;
    this.activePrompt = prompt;
    this.activeInteractableId = prompt?.kind === 'interact' ? prompt.id : null;
    this.onInteractionPromptChange?.(prompt ? { id: prompt.id, label: prompt.label, waiting: prompt.kind === 'land' } : null);
  }

  /** Fires the nearest in-range interactable's callback, if any. */
  triggerInteraction() {
    const prompt = this.activePrompt;
    if (prompt?.kind === 'enter') return this.enterVehicle(prompt.id);
    if (prompt?.kind === 'exit') return this.exitVehicle();
    if (prompt?.kind === 'land') return false;
    if (!this.activeInteractableId) return false;
    const record = this.entities.get(this.activeInteractableId);
    if (!record?.interactable) return false;
    this.interactionHandler?.(this.activeInteractableId, record.interactable.action);
    return true;
  }

  /**
   * "E" is the interact key. Guarded against firing while the user is
   * typing in some unrelated text input elsewhere on the page (name
   * fields, URL box, etc. in AssetLibraryPanel), same idea as any keyboard
   * shortcut living alongside real form fields.
   */
  attachInteractionKey() {
    this.onInteractKeyDown = (e) => {
      if (e.code !== 'KeyE') return;
      const tag = e.target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || e.target?.isContentEditable) return;
      this.triggerInteraction();
    };
    window.addEventListener('keydown', this.onInteractKeyDown);
  }

  // ------------------------------------------------------------------
  // Pointer: pick / drag / rotate / orbit
  // ------------------------------------------------------------------

  attachPointerHandlers() {
    this.onContextMenu = (e) => e.preventDefault();

    this.onPointerDown = (e) => {
      const { x, y } = this.canvasCoords(e);
      this.pointer.down = true;
      this.pointer.moved = false;
      this.pointer.lastX = e.clientX;
      this.pointer.lastY = e.clientY;

      // The selected thing's turn ring and size knob come first.
      const handle = this.handleAt(x, y);
      if (handle) {
        this.startHandleDrag(handle, x, y);
        this.canvas.setPointerCapture?.(e.pointerId);
        return;
      }

      // The viewer never selects: every drag just looks around. While
      // picking something in an environment, a click picks instead.
      // While the world is played, a click on a thing with an "it's clicked"
      // rule (or one that can be pushed) does that instead of selecting it.
      if (this.behaviourRunner?.running && !this.partPick) {
        const clicked = this.pickEntityAt(x, y);
        if (clicked && this.behaviourRunner.clickable(clicked)) {
          this.behaviourRunner.click(clicked);
          this.pointer.down = false;
          return;
        }
      }
      const hitId = this.readOnly || this.partPick ? null : this.pickEntityAt(x, y);

      if (hitId) {
        this.selectEntity(hitId);
        // Right-click or Shift+drag on an object rotates it; plain drag moves it.
        const wantsRotate = e.button === 2 || e.shiftKey;
        this.pointer.mode = wantsRotate ? 'rotate' : 'drag';
        // No drag-offset tracking here: grid snapping means the object's
        // centre jumps to whichever cell is under the cursor, rather than
        // preserving the exact pixel you grabbed — same feel as placing a
        // block, and one less thing to explain to a young user.
      } else {
        this.pointer.mode = 'orbit';
      }
      this.canvas.setPointerCapture?.(e.pointerId);
    };

    this.onPointerMove = (e) => {
      if (!this.pointer.down) {
        // Show that the ring and knob can be grabbed.
        const { x, y } = this.canvasCoords(e);
        const handle = this.handleAt(x, y);
        this.canvas.style.cursor = handle === 'resize' ? 'nwse-resize' : handle === 'turn' ? 'grab' : '';
        return;
      }
      if (this.pointer.mode === 'turn' || this.pointer.mode === 'resize') {
        const { x, y } = this.canvasCoords(e);
        this.pointer.moved = true;
        this.dragHandle(x, y, e.shiftKey);
        return;
      }
      const dx = e.clientX - this.pointer.lastX;
      const dy = e.clientY - this.pointer.lastY;
      if (Math.abs(dx) > 2 || Math.abs(dy) > 2) this.pointer.moved = true;
      this.pointer.lastX = e.clientX;
      this.pointer.lastY = e.clientY;

      if (this.pointer.mode === 'orbit') {
        this.orbit.yaw -= dx * 0.4;
        this.orbit.pitch = pc.math.clamp(this.orbit.pitch - dy * 0.3, -85, 20);
        this.updateCamera();
      } else if (this.pointer.mode === 'rotate' && this.selectedId) {
        // Horizontal drag spins around Y (the usual "turn it round"),
        // vertical drag tips it around X.
        const record = this.entities.get(this.selectedId);
        if (!record) return;
        const rot = record.rotation;
        this.setEntityRotation(this.selectedId, [
          rot[0] + dy * 0.6,
          rot[1] + dx * 0.6,
          rot[2]
        ]);
      } else if (this.pointer.mode === 'drag' && this.selectedId) {
        const record = this.entities.get(this.selectedId);
        if (!record) return;
        const { x, y } = this.canvasCoords(e);
        if (record.type === 'environment') {
          // A whole place slides along at its own height.
          const currentY = record.entity.getPosition().y;
          const ground = this.screenToPlane(x, y, currentY);
          if (!ground) return;
          const snapped = this.snapToGrid(ground.x, ground.z);
          record.entity.setPosition(snapped.x, currentY, snapped.z);
        } else {
          // Anything else goes onto whatever is under the cursor: the
          // ground, a floor or table in a place, or the top of another
          // thing. Worked out once a frame (see followDrag): finding the
          // surface in a big place takes a few milliseconds.
          this.pointer.dragTo = { x, y };
          return;
        }
        this.emitTransform(this.selectedId);
      }
    };

    this.onPointerUp = (e) => {
      this.followDrag(); // the last move before letting go
      if (this.pointer.mode === 'turn' || this.pointer.mode === 'resize') this.handleDrag = null;
      if (this.pointer.mode === 'orbit' && !this.pointer.moved && !this.readOnly) {
        if (this.partPick) {
          const { x, y } = this.canvasCoords(e);
          this.pickPartAt(x, y);
        } else {
          this.selectEntity(null);
        }
      }
      this.pointer.down = false;
      this.pointer.mode = null;
      this.canvas.releasePointerCapture?.(e.pointerId);
    };

    this.onWheel = (e) => {
      e.preventDefault();
      // Shift accelerates further. Trackpads send many small deltas and mice
      // send few large ones; the multiplicative curve handles both.
      this.zoomBy(e.deltaY, e.shiftKey ? 0.009 : 0.0035);
    };

    this.canvas.addEventListener('pointerdown', this.onPointerDown);
    this.canvas.addEventListener('pointermove', this.onPointerMove);
    this.canvas.addEventListener('pointerup', this.onPointerUp);
    this.canvas.addEventListener('pointercancel', this.onPointerUp);
    this.canvas.addEventListener('wheel', this.onWheel, { passive: false });
    this.canvas.addEventListener('contextmenu', this.onContextMenu);
  }

  canvasCoords(e) {
    const rect = this.canvas.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  }

  buildRay(x, y) {
    const cam = this.camera.camera;
    const near = cam.screenToWorld(x, y, cam.nearClip);
    const far = cam.screenToWorld(x, y, cam.farClip);
    const dir = far.clone().sub(near).normalize();
    return new pc.Ray(near, dir);
  }

  screenToPlane(x, y, planeY = 0) {
    const cam = this.camera.camera;
    const near = cam.screenToWorld(x, y, cam.nearClip);
    const far = cam.screenToWorld(x, y, cam.farClip);
    const dir = far.clone().sub(near);
    if (Math.abs(dir.y) < 1e-6) return null;
    const t = (planeY - near.y) / dir.y;
    if (t < 0) return null;
    return new pc.Vec3(near.x + dir.x * t, planeY, near.z + dir.z * t);
  }

  /**
   * Snaps x/z to the nearest grid cell. Used for placement and dragging —
   * never for character/player movement, which stays smooth (see
   * stepCharacterMovement).
   */
  snapToGrid(x, z) {
    return {
      x: Math.round(x / GRID_SIZE) * GRID_SIZE,
      z: Math.round(z / GRID_SIZE) * GRID_SIZE
    };
  }

  getWorldAabb(entity) {
    // Big paper-thin sheets (a ground plane or shadow card shipped with the
    // model) are left out, so the box fits what you can see: they'd make a
    // car's box several times its size, and its import size much too small.
    const sheets = this.groundSheets(entity);
    let box = null;
    entity.findComponents('render').forEach((render) => {
      render.meshInstances.forEach((mi) => {
        if (sheets?.has(mi)) return;
        if (!box) box = mi.aabb.clone();
        else box.add(mi.aabb);
      });
    });
    return box;
  }

  /**
   * The parts of a model that are big flat sheets: under 1% as thick as the
   * whole model is large, and at least half as wide. Null if there are none,
   * or if the whole model is one (a rug or a flat sign stays as it is).
   */
  groundSheets(entity) {
    const parts = [];
    entity.findComponents('render').forEach((render) => render.meshInstances.forEach((mi) => parts.push(mi)));
    if (parts.length < 2) return null;
    let all = null;
    parts.forEach((mi) => {
      if (!all) all = mi.aabb.clone();
      else all.add(mi.aabb);
    });
    const size = 2 * Math.max(all.halfExtents.x, all.halfExtents.y, all.halfExtents.z);
    const sheets = new Set(
      parts.filter((mi) => {
        const h = mi.aabb.halfExtents;
        const ext = [h.x, h.y, h.z].sort((a, b) => a - b);
        return ext[0] * 2 < size * 0.01 && ext[2] * 2 >= size * 0.5;
      })
    );
    return sheets.size && sheets.size < parts.length ? sheets : null;
  }

  /**
   * Ray/AABB picking — fast, dependency-free, accurate enough for placement.
   * The box is axis-aligned, so a heavily rotated object has a looser
   * clickable area than its visible shape. Swap for pc.Picker if that turns
   * out to bother users in testing.
   */
  pickEntityAt(x, y) {
    const ray = this.buildRay(x, y);
    let bestId = null;
    let bestDist = Infinity;

    this.entities.forEach((record, id) => {
      const box = this.getWorldAabb(record.entity);
      if (!box) return;
      const hitPoint = new pc.Vec3();
      if (box.intersectsRay(ray, hitPoint)) {
        const dist = hitPoint.distance(ray.origin);
        if (dist < bestDist) {
          bestDist = dist;
          bestId = id;
        }
      }
    });

    return bestId;
  }

  drawSelectionOutline() {
    if (!this.selectedId || !this.app) return;
    // You are it, looking out of its eyes: no box round your own head.
    if (this.playerView === 'first-person' && this.selectedId === this.activePlayerId) return;
    const record = this.entities.get(this.selectedId);
    if (!record || !record.entity.enabled) return; // hidden: a driver inside a car

    // A box that turns with the object and hugs its own shape; animated
    // models fall back to the world-aligned box around their current pose.
    const sheets = this.groundSheets(record.entity);
    const corners = orientedCorners(record.entity, sheets ? (mi) => sheets.has(mi) : null);
    if (corners) {
      const positions = [];
      for (const [a, b] of BOX_EDGES) positions.push(corners[a], corners[b]);
      this.app.drawLines(positions, SELECTION_COLOR, true);
      return;
    }

    const box = this.getWorldAabb(record.entity);
    if (!box) return;
    // app.drawWireAlignedBox was removed in PlayCanvas 2.x; the scene's
    // immediate renderer still has it.
    const scene = this.app.scene;
    const min = new pc.Vec3().copy(box.center).sub(box.halfExtents);
    const max = new pc.Vec3().copy(box.center).add(box.halfExtents);
    scene.immediate.drawWireAlignedBox(min, max, SELECTION_COLOR, true, scene.defaultDrawLayer, null);
  }

  // ------------------------------------------------------------------
  // Placing things on surfaces
  // ------------------------------------------------------------------

  /**
   * The spot under a screen point where a thing would stand: the first of
   * the ground, a place's own surfaces (floors, tables, roofs) and the tops
   * of other things that the cursor's ray meets, snapped to the grid.
   * Pointing at a wall gives the floor in front of it. `excludeId` is the
   * thing being moved, so it doesn't stand on itself; `objects: false`
   * looks only at the ground and places (for a clicked card, so clicking
   * twice doesn't stack things). Returns { x, y, z } (y is the surface's
   * height there) or null.
   */
  surfaceAt(sx, sy, excludeId = null, { objects = true } = {}) {
    const ray = this.buildRay(sx, sy);
    let t = Infinity;
    if (ray.direction.y < -1e-6) t = (FLOOR_Y - ray.origin.y) / ray.direction.y;
    const hitPoint = new pc.Vec3();
    this.entities.forEach((record, id) => {
      if (id === excludeId || !record.entity.enabled || id === this.driving?.driverId) return;
      if (record.type === 'environment') {
        const hit = raycastEnvironment(record.entity, ray);
        if (hit && hit.distance < t) t = hit.distance;
      } else if (objects) {
        const box = this.getWorldAabb(record.entity);
        if (box && box.intersectsRay(ray, hitPoint)) t = Math.min(t, hitPoint.distance(ray.origin));
      }
    });
    if (!Number.isFinite(t) || t <= 0) return null;
    const p = ray.origin.clone().add(ray.direction.clone().mulScalar(t));
    // A little back towards the camera: in front of a wall, still on a floor.
    const back = p.clone().sub(ray.direction.clone().mulScalar(0.15));
    const snapped = this.snapToGrid(back.x, back.z);
    const below = Math.max(p.y, FLOOR_Y) + 0.05;
    const y = objects ? this.surfaceBelow(snapped.x, snapped.z, below, excludeId) : this.placeSurfaceBelow(snapped.x, snapped.z, below);
    return { x: snapped.x, y, z: snapped.z };
  }

  /** Like surfaceBelow, but only the ground and places' own surfaces. */
  placeSurfaceBelow(x, z, maxY) {
    let y = FLOOR_Y;
    this.entities.forEach((record) => {
      if (record.type !== 'environment') return;
      const cols = this.getCollisionShape(record);
      if (!cols) return;
      const o = record.entity.getPosition();
      forEachSpanInCircle(cols, x - o.x, z - o.z, 0.05, (lo, hi) => {
        if (o.y + hi <= maxY && o.y + hi > y) y = o.y + hi;
      });
    });
    return y;
  }

  /**
   * Once a frame: in Eyes (first-person) view the player's own model isn't
   * drawn, so the camera looks out of it instead of at the inside of its
   * face. It comes back as soon as the view, the player or VR changes.
   */
  updateOwnModel() {
    const id = this.playerView === 'first-person' && !this.inVR ? this.activePlayerId : null;
    const record = id && this.entities.get(id);
    const entity = record?.entity.enabled ? record.entity : null;
    if ((this.hiddenModel?.entity || null) === entity) return;
    if (this.hiddenModel) this.hiddenModel.instances.forEach((mi) => (mi.visible = true));
    const instances = entity ? entity.findComponents('render').flatMap((r) => r.meshInstances) : [];
    instances.forEach((mi) => (mi.visible = false));
    this.hiddenModel = entity ? { entity, instances } : null;
  }

  /** Once a frame while dragging a thing: move it onto the surface under the cursor. */
  followDrag() {
    const to = this.pointer.dragTo;
    if (!to) return;
    this.pointer.dragTo = null;
    if (this.pointer.mode !== 'drag' || !this.selectedId) return;
    const spot = this.surfaceAt(to.x, to.y, this.selectedId);
    if (spot) this.standAt(this.selectedId, spot);
  }

  /** Puts a thing at a spot from surfaceAt, its feet on that surface. */
  standAt(assetId, spot) {
    const record = this.entities.get(assetId);
    if (!record) return false;
    const p = record.entity.getPosition();
    const box = this.getWorldAabb(record.entity);
    const feet = box ? box.center.y - box.halfExtents.y - p.y : 0;
    record.entity.setPosition(spot.x, spot.y - feet, spot.z);
    this.emitTransform(assetId);
    return true;
  }

  /** True if a thing's box runs into another thing's (resting on top of one doesn't count). */
  overlapsAnything(assetId) {
    const record = this.entities.get(assetId);
    const box = record && this.getWorldAabb(record.entity);
    if (!box) return false;
    const gap = 0.02;
    return this.getObstacleBoxes(assetId).some(
      (o) =>
        Math.abs(box.center.x - o.center.x) < box.halfExtents.x + o.halfExtents.x - gap &&
        Math.abs(box.center.y - o.center.y) < box.halfExtents.y + o.halfExtents.y - gap &&
        Math.abs(box.center.z - o.center.z) < box.halfExtents.z + o.halfExtents.z - gap
    );
  }

  /**
   * While a library card is dragged over the view: a see-through copy of
   * the model where it would land. `source` is the model's URL; null (or a
   * place, which always goes in the middle) shows nothing.
   */
  showDropPreview(source, sx, sy) {
    if (!this.app || !source) return this.hideDropPreview();
    const preview = this.dropPreview || (this.dropPreview = { source: null, entity: null, cache: new Map() });
    if (preview.source !== source) {
      preview.entity?.destroy();
      preview.entity = null;
      preview.source = source;
      this.loadPreviewModel(source).then((entity) => {
        if (!entity) return;
        if (this.dropPreview?.source !== source || this.dropPreview.entity) return entity.destroy();
        this.dropPreview.entity = entity;
        this.app.root.addChild(entity);
        this.dropPreview.moved = true;
      });
    }
    preview.at = { sx, sy };
    preview.moved = true; // placed on the next frame (see placePreview)
  }

  placePreview() {
    const preview = this.dropPreview;
    const entity = preview?.entity;
    if (!entity || !preview.at || !preview.moved) return;
    preview.moved = false;
    const spot = this.surfaceAt(preview.at.sx, preview.at.sy);
    entity.enabled = !!spot;
    if (!spot) return;
    entity.setPosition(spot.x, spot.y - preview.feet, spot.z);
  }

  hideDropPreview() {
    if (!this.dropPreview) return;
    this.dropPreview.entity?.destroy();
    this.dropPreview.entity = null;
    this.dropPreview.source = null;
    this.dropPreview.at = null;
  }

  /** A see-through copy of a model, sized as a new thing would be (see normaliseAndGround). */
  loadPreviewModel(source) {
    const cache = this.dropPreview.cache;
    const ready = cache.get(source) ||
      new Promise((resolve) => {
        this.app.assets.loadFromUrl(source, 'container', (err, asset) => resolve(err ? null : asset));
      });
    cache.set(source, ready);
    return ready.then((asset) => {
      if (!asset?.resource || !this.app) return null;
      const entity = asset.resource.instantiateRenderEntity();
      const ghost = new pc.StandardMaterial();
      ghost.diffuse = new pc.Color(0.55, 0.75, 1);
      ghost.emissive = new pc.Color(0.15, 0.3, 0.55);
      ghost.opacity = 0.45;
      ghost.blendType = pc.BLEND_NORMAL;
      ghost.depthWrite = false;
      ghost.update();
      entity.findComponents('render').forEach((r) => {
        r.castShadows = false;
        r.meshInstances.forEach((mi) => (mi.material = ghost));
      });
      // Same size a new thing gets.
      const box = this.boxOf(entity);
      if (box) {
        const largest = Math.max(box.halfExtents.x, box.halfExtents.y, box.halfExtents.z) * 2;
        if (largest > 1e-6) {
          const k = 1.5 / largest;
          const s = entity.getLocalScale();
          entity.setLocalScale(s.x * k, s.y * k, s.z * k);
        }
      }
      const sized = this.boxOf(entity);
      this.dropPreview.feet = sized ? sized.center.y - sized.halfExtents.y - entity.getPosition().y : 0;
      return entity;
    });
  }

  /** World box around every mesh of an entity that isn't one of ours. */
  boxOf(entity) {
    let box = null;
    entity.findComponents('render').forEach((r) =>
      r.meshInstances.forEach((mi) => {
        if (!box) {
          box = new pc.BoundingBox(); // copy() doesn't return the box
          box.copy(mi.aabb);
        } else {
          box.add(mi.aabb);
        }
      })
    );
    return box;
  }

  // ------------------------------------------------------------------
  // Handles: a ring at the selected thing's feet to turn it, and a knob
  // at its top corner to make it bigger or smaller. Drawn over everything,
  // and the same size on screen however far away the thing is. Turning
  // snaps to 15 degrees (hold Shift for any angle); size goes in the same
  // steps as the panel's slider.
  // ------------------------------------------------------------------

  /** Where the handles are for the selected thing, or null when there are none. */
  handleLayout() {
    if (!this.selectedId || this.readOnly || this.inVR || this.activePlayerId || this.partPick) return null;
    const record = this.entities.get(this.selectedId);
    if (!record || record.type === 'environment' || !record.entity.enabled) return null;
    const box = this.getWorldAabb(record.entity);
    if (!box) return null;
    const c = box.center;
    const base = c.y - box.halfExtents.y + 0.03;
    const radius = Math.max(box.halfExtents.x, box.halfExtents.z) * 1.2 + 0.25;
    const yaw = (record.rotation[1] * Math.PI) / 180;
    const turnKnob = new pc.Vec3(c.x + Math.sin(yaw) * radius, base, c.z + Math.cos(yaw) * radius);
    const right = this.camera.right;
    const reach = Math.max(box.halfExtents.x, box.halfExtents.z);
    const sizeKnob = new pc.Vec3(c.x + right.x * reach, c.y + box.halfExtents.y, c.z + right.z * reach);
    return { record, box, center: c, base, radius, turnKnob, sizeKnob };
  }

  updateHandles() {
    const layout = this.handleLayout();
    if (!this.handleEntities) {
      if (!layout) return;
      this.handleEntities = this.createHandleEntities();
    }
    const { root, turnKnob, sizeKnob } = this.handleEntities;
    root.enabled = !!layout;
    if (!layout) return;

    // The ring: a few circles close together, so it reads as a band.
    const positions = [];
    const segments = 72;
    for (const r of [layout.radius - 0.02, layout.radius, layout.radius + 0.02]) {
      for (let i = 0; i < segments; i++) {
        const a0 = (i / segments) * Math.PI * 2;
        const a1 = ((i + 1) / segments) * Math.PI * 2;
        positions.push(
          new pc.Vec3(layout.center.x + Math.sin(a0) * r, layout.base, layout.center.z + Math.cos(a0) * r),
          new pc.Vec3(layout.center.x + Math.sin(a1) * r, layout.base, layout.center.z + Math.cos(a1) * r)
        );
      }
    }
    const active = this.handleDrag?.kind;
    this.app.drawLines(positions, active === 'turn' ? HANDLE_ACTIVE_COLOR : HANDLE_COLOR, false);

    const cam = this.camera.getPosition();
    const knobSize = (p) => Math.max(0.06, p.distance(cam) * 0.022);
    turnKnob.setPosition(layout.turnKnob);
    const t = knobSize(layout.turnKnob);
    turnKnob.setLocalScale(t, t, t);
    sizeKnob.setPosition(layout.sizeKnob);
    const k = knobSize(layout.sizeKnob) * 0.9;
    sizeKnob.setLocalScale(k, k, k);
    sizeKnob.setEulerAngles(0, layout.record.rotation[1] + 45, 0);
  }

  createHandleEntities() {
    const material = (color) => {
      const m = new pc.StandardMaterial();
      m.diffuse = new pc.Color(0, 0, 0);
      m.emissive = color;
      m.useLighting = false;
      m.depthTest = false;
      m.depthWrite = false;
      // Drawn with the see-through things, after everything solid, so
      // nothing drawn later covers them.
      m.blendType = pc.BLEND_NORMAL;
      m.opacity = 1;
      m.update();
      return m;
    };
    const root = new pc.Entity('Handles');
    const turnKnob = new pc.Entity('TurnKnob');
    turnKnob.addComponent('render', { type: 'sphere', castShadows: false, receiveShadows: false });
    turnKnob.render.meshInstances[0].material = material(HANDLE_COLOR);
    const sizeKnob = new pc.Entity('SizeKnob');
    sizeKnob.addComponent('render', { type: 'box', castShadows: false, receiveShadows: false });
    sizeKnob.render.meshInstances[0].material = material(HANDLE_SIZE_COLOR);
    root.addChild(turnKnob);
    root.addChild(sizeKnob);
    this.app.root.addChild(root);
    return { root, turnKnob, sizeKnob };
  }

  /** 'turn' or 'resize' if a handle is under the screen point, else null. */
  handleAt(sx, sy) {
    const layout = this.handleLayout();
    if (!layout) return null;
    const cam = this.camera.camera;
    const near = (p, px) => {
      const s = cam.worldToScreen(p);
      return s.z > 0 && Math.hypot(s.x - sx, s.y - sy) <= px;
    };
    if (near(layout.sizeKnob, 16)) return 'resize';
    if (near(layout.turnKnob, 16)) return 'turn';
    // Anywhere on the ring turns it too.
    const g = this.screenToPlane(sx, sy, layout.base);
    if (g) {
      const d = Math.hypot(g.x - layout.center.x, g.z - layout.center.z);
      if (Math.abs(d - layout.radius) <= Math.max(0.12, layout.radius * 0.08)) return 'turn';
    }
    return null;
  }

  startHandleDrag(kind, sx, sy) {
    const layout = this.handleLayout();
    if (!layout) return;
    const record = layout.record;
    const screenCenter = this.camera.camera.worldToScreen(layout.center);
    this.pointer.mode = kind;
    this.pointer.moved = false;
    this.handleDrag = {
      kind,
      id: this.selectedId,
      center: layout.center.clone(),
      base: layout.base,
      startAngle: this.angleAround(layout, sx, sy),
      startYaw: record.rotation[1],
      startLevel: record.scaleLevel,
      screenCenter,
      startDistance: Math.max(8, Math.hypot(sx - screenCenter.x, sy - screenCenter.y)),
      feet: layout.box.center.y - layout.box.halfExtents.y
    };
  }

  angleAround(layout, sx, sy) {
    const g = this.screenToPlane(sx, sy, layout.base);
    return g ? Math.atan2(g.x - layout.center.x, g.z - layout.center.z) : null;
  }

  dragHandle(sx, sy, free) {
    const d = this.handleDrag;
    const record = d && this.entities.get(d.id);
    if (!record) return;
    if (d.kind === 'turn') {
      const a = this.angleAround({ center: d.center, base: d.base }, sx, sy);
      if (a == null || d.startAngle == null) return;
      let yaw = d.startYaw + ((a - d.startAngle) * 180) / Math.PI;
      if (!free) yaw = Math.round(yaw / 15) * 15;
      this.setEntityRotation(d.id, [record.rotation[0], yaw, record.rotation[2]]);
    } else {
      const dist = Math.max(4, Math.hypot(sx - d.screenCenter.x, sy - d.screenCenter.y));
      const level = Math.round(d.startLevel + factorToLevel(dist / d.startDistance));
      this.setEntityScaleLevel(d.id, level);
      // Grows from its feet, so it stays standing where it was.
      const box = this.getWorldAabb(record.entity);
      if (box) {
        const p = record.entity.getPosition();
        record.entity.setPosition(p.x, p.y + d.feet - (box.center.y - box.halfExtents.y), p.z);
        this.emitTransform(d.id);
      }
    }
  }

  // ------------------------------------------------------------------
  // Selection + transform API
  // ------------------------------------------------------------------

  selectEntity(assetId) {
    if (this.selectedId === assetId) return;
    if (this.partPick && assetId !== this.partPick.envId) this.cancelPartPicking();
    this.selectedId = assetId;
    this.onSelectionChange?.(assetId ? this.getTransform(assetId) : null);
  }

  getTransform(assetId) {
    const record = this.entities.get(assetId);
    if (!record) return null;
    const p = record.entity.getPosition();
    return {
      id: assetId,
      name: record.name || assetId,
      type: record.type === 'environment' ? 'environment' : 'object',
      position: [p.x, p.y, p.z],
      rotation: [...record.rotation],
      scaleLevel: record.scaleLevel,
      // Multiplier relative to imported size — what the UI displays
      scaleFactor: levelToFactor(record.scaleLevel),
      // Absolute world scale, mostly useful for debugging
      worldScale: record.baseScale * levelToFactor(record.scaleLevel),
      // Label only; the UI just needs to know whether this selection
      // currently has an interaction and what it's called.
      interactable: record.interactable ? { label: record.interactable.label } : null,
      // Where the model came from ('builtin' | 'generated' | 'upload' |
      // 'local') and whether it moves, for "Make it move" in TransformPanel.
      source: record.assetRef?.source || 'local',
      assetId: record.assetRef?.id || null,
      animated: !!record.animation,
      vehicle: record.vehicle || null,
      driving: this.driving?.vehicleId === assetId,
      // Taken out of an environment: can't be kept in My things (its model is the whole place).
      isPart: !!record.part,
      wander: !!record.wander,
      flipped: !!record.part?.flip,
      behaviours: (record.behaviours || []).map((r) => ({ ...r })),
      physics: record.physics || null,
      living: this.isLiving(record),
      powers: [...(record.powers || [])]
    };
  }

  emitTransform(assetId) {
    if (!this.onTransformChange) return;
    const t = this.getTransform(assetId);
    if (t) this.onTransformChange(t);
  }

  /**
   * Sets a placed object's position, snapping x/z to the grid. This is the
   * TransformPanel-driven path (slider/number input), so it needs the same
   * snap the canvas drag gets — otherwise a slider could place an object
   * off-grid in a way dragging it in the viewport never could.
   */
  setEntityPosition(assetId, position) {
    const record = this.entities.get(assetId);
    if (!record) return false;
    const [x, y, z] = position;
    const snapped = this.snapToGrid(x, z);
    record.entity.setPosition(snapped.x, y, snapped.z);
    this.emitTransform(assetId);
    return true;
  }

  /** @param {number[]} rotation euler degrees [x, y, z] */
  setEntityRotation(assetId, rotation) {
    const record = this.entities.get(assetId);
    if (!record) return false;
    const norm = (deg) => ((deg % 360) + 360) % 360;
    record.rotation = [norm(rotation[0]), norm(rotation[1]), norm(rotation[2])];
    const q = new pc.Quat().setFromEulerAngles(
      record.rotation[0],
      record.rotation[1],
      record.rotation[2]
    );
    // User rotation on top of the model's own (see loadGlbAsset).
    record.entity.setLocalRotation(q.mul(record.baseRotation));
    this.emitTransform(assetId);
    return true;
  }

  /** Spin around a single axis without disturbing the other two. */
  rotateAxis(assetId, axis, degrees) {
    const record = this.entities.get(assetId);
    if (!record) return false;
    const idx = { x: 0, y: 1, z: 2 }[axis];
    if (idx === undefined) return false;
    const next = [...record.rotation];
    next[idx] += degrees;
    return this.setEntityRotation(assetId, next);
  }

  /** Set scale via the -100..100 proportional level. */
  setEntityScaleLevel(assetId, level) {
    const record = this.entities.get(assetId);
    if (!record) return false;
    record.scaleLevel = pc.math.clamp(level, -100, 100);
    const s = record.baseScale * levelToFactor(record.scaleLevel);
    record.entity.setLocalScale(s, s, s);
    this.emitTransform(assetId);
    return true;
  }

  /**
   * What "Save to My things" needs for a placed object: its name and type,
   * the model (assetRef if it's already stored, else localSource) and a
   * preset with its current size and turn. Position isn't kept: a saved
   * thing goes wherever it's dropped next time.
   */
  getSaveInfo(assetId) {
    const record = this.entities.get(assetId);
    if (!record || record.part) return null;
    return {
      name: record.name || assetId,
      type: record.type === 'environment' ? 'environment' : 'object',
      assetRef: record.assetRef ? { ...record.assetRef } : null,
      localSource: record.localSource || null,
      preset: {
        baseScale: record.baseScale,
        scaleLevel: record.scaleLevel,
        rotation: [...record.rotation]
      }
    };
  }

  /**
   * Gives an unsaved object the ref of its newly stored model, so the
   * world it's in can now be saved and published with it.
   */
  setAssetRef(assetId, assetRef) {
    const record = this.entities.get(assetId);
    if (!record) return false;
    record.assetRef = assetRef ? { ...assetRef } : null;
    if (record.assetRef) record.localSource = null;
    this.emitEntitiesChange();
    return true;
  }

  /**
   * Re-applies a saved size and turn (see getSaveInfo) to a just-added
   * object, then sets it back on the ground and out of other objects.
   */
  applyPreset(assetId, preset) {
    const record = this.entities.get(assetId);
    if (!record || !preset) return false;
    if (Number.isFinite(preset.baseScale) && preset.baseScale > 0) record.baseScale = preset.baseScale;
    this.setEntityRotation(assetId, preset.rotation || [0, 0, 0]);
    this.setEntityScaleLevel(assetId, Number(preset.scaleLevel) || 0);
    if (record.type !== 'environment') {
      this.dropToGround(assetId);
      this.resolveObjectOverlap(assetId);
    }
    this.emitTransform(assetId);
    return true;
  }

  // ------------------------------------------------------------------
  // Animation
  //
  // A model with animation clips gets an anim component with one state per
  // clip. Clips are matched by name: "idle" (or Survey/Stand/Wait, else the
  // first clip) plays when standing still, "walk" and "run" while the object
  // is the active player and moving. The free rigger (server/generate/
  // autoRig.js) names its clips Idle/Walk/Run/Jump; Mixamo exports and other rigs usually follow the same
  // words.
  // ------------------------------------------------------------------

  /** @returns {{ names: string[], idle, walk, run, jump, walkBack, current }|null} */
  setupAnimations(entity, animAssets) {
    const tracks = animAssets.map((a) => a?.resource).filter(Boolean);
    if (!tracks.length) return null;
    entity.addComponent('anim', { activate: true });
    const names = [];
    const trackByName = new Map();
    tracks.forEach((track, i) => {
      let name = track.name || `Clip ${i + 1}`;
      if (names.includes(name)) name = `${name} ${i + 1}`;
      entity.anim.assignAnimation(name, track);
      names.push(name);
      trackByName.set(name, track);
    });
    const find = (re) => names.find((n) => re.test(n)) || null;
    const walk = find(/walk/i);
    const anim = {
      names,
      idle: find(/idle|survey|stand|breath|wait/i) || names[0],
      walk,
      run: find(/run|jog|sprint/i) || walk,
      jump: find(/jump/i),
      walkBack: null, // the walk clip played in reverse, for backing up
      current: null
    };
    if (walk) {
      anim.walkBack = `${walk} (backwards)`;
      entity.anim.assignAnimation(anim.walkBack, trackByName.get(walk), undefined, -BACKWARD_SPEED);
    }
    this.playClip(entity, anim, anim.idle);
    return anim;
  }

  playClip(entity, anim, name) {
    if (!name || anim.current === name || !entity.anim?.baseLayer) return;
    entity.anim.baseLayer.transition(name, anim.current ? 0.2 : 0);
    anim.current = name;
  }

  /**
   * Per frame, for the player: jump clip in the air (if the model has one),
   * the reversed walk when backing up, run or walk by ground speed going
   * forwards (or sideways), idle otherwise. Everything else idles.
   */
  updateAnimations() {
    const moving = this.playerMovedAt && performance.now() - this.playerMovedAt < 150;
    const v = this.moveVelocity;
    const groundSpeed = Math.hypot(v.x, v.z);
    const fast = groundSpeed > (this.walkSpeed + this.runSpeed) / 2;
    this.entities.forEach((record, id) => {
      const anim = record.animation;
      if (!anim) return;
      let want = anim.idle;
      if ((record.wanderState?.moving || record.behaviourMoving) && id !== this.activePlayerId) want = anim.walk || anim.idle;
      if (id === this.activePlayerId) {
        const ry = record.rotation[1] * pc.math.DEG_TO_RAD;
        const backing = groundSpeed > 0 && Math.sin(ry) * v.x + Math.cos(ry) * v.z < -0.3 * groundSpeed;
        if (this.vertical?.airborne && this.vertical.mover === id && anim.jump) want = anim.jump;
        else if (moving && backing && anim.walkBack) want = anim.walkBack;
        else if (moving) want = (fast && anim.run) || anim.walk || anim.idle;
      }
      this.playClip(record.entity, anim, want);
      // Legs go faster when it's going faster than a normal run (up to 3×).
      if (record.entity.anim) {
        const legs = id === this.activePlayerId && want === anim.run ? pc.math.clamp(groundSpeed / this.runSpeed, 1, 3) : 1;
        if (Math.abs(record.entity.anim.speed - legs) > 0.01) record.entity.anim.speed = legs;
      }
    });
  }


  /** Nudge the scale by a number of levels — for +/- buttons. */
  nudgeScale(assetId, deltaLevels) {
    const record = this.entities.get(assetId);
    if (!record) return false;
    return this.setEntityScaleLevel(assetId, record.scaleLevel + deltaLevels);
  }

  /** Rest the object's base on the ground plane at its current size. */
  dropToGround(assetId) {
    const record = this.entities.get(assetId);
    if (!record) return false;
    const box = this.getWorldAabb(record.entity);
    if (!box) return false;
    const bottom = box.center.y - box.halfExtents.y;
    const p = record.entity.getPosition();
    record.entity.setPosition(p.x, p.y - bottom, p.z);
    this.emitTransform(assetId);
    return true;
  }

  /** Rests an object on the environment surface under it (see loadGlbAsset). */
  placeOnSurface(assetId) {
    const record = this.entities.get(assetId);
    if (!record) return false;
    const box = this.getWorldAabb(record.entity);
    if (!box) return false;
    const below = Math.max(this.camera.getPosition().y, box.center.y);
    const surface = this.surfaceBelow(box.center.x, box.center.z, below, assetId);
    const p = record.entity.getPosition();
    record.entity.setPosition(p.x, p.y + (surface - (box.center.y - box.halfExtents.y)), p.z);
    this.emitTransform(assetId);
    return true;
  }

  /**
   * How far the chase camera can sit from (x, y, z) along `dir` (up to
   * maxDist) before something solid is in the way: walls and ceilings of the
   * environment, or other objects. Keeps a small gap in front of them.
   */
  clearCameraDistance(x, y, z, dir, maxDist) {
    const gap = 0.3;
    for (let t = gap; t <= maxDist; t += 0.2) {
      const px = x + dir.x * t;
      const py = y + dir.y * t;
      const pz = z + dir.z * t;
      let solid = false;
      this.forEachColumnNear(px, pz, this.activePlayerId, (bottom, top) => {
        if (py >= bottom - 0.05 && py <= top + 0.05) solid = true;
      }, 0.1);
      if (solid) return Math.max(gap, t - gap);
    }
    return maxDist;
  }

  // ------------------------------------------------------------------
  // Vehicles: a character walks up to anything marked as a vehicle and
  // presses E. "drive" and "fly" put it inside (hidden); "ride" sits it on
  // top. The vehicle becomes the player until E again lets the character
  // out beside it.
  // ------------------------------------------------------------------

  setDrivingChangeHandler(fn) {
    this.onDrivingChange = fn;
  }

  /**
   * How characters use an object: 'drive', 'ride', 'fly', or null for not
   * a vehicle (true means 'drive', as older worlds saved it). Saved with
   * the world.
   */
  setVehicle(assetId, mode) {
    const record = this.entities.get(assetId);
    if (!record || record.type === 'environment') return false;
    const next = mode === true ? 'drive' : VEHICLE_MODES.includes(mode) ? mode : null;
    if (this.driving?.vehicleId === assetId && next !== record.vehicle) this.exitVehicle({ force: true });
    record.vehicle = next;
    this.emitTransform(assetId);
    this.emitEntitiesChange();
    return true;
  }

  /**
   * A vehicle's footprint: its centre, which way is forward (its +Z,
   * turned with it), half its width and half its length, measured along
   * the way it faces so it's right however the model was built.
   */
  vehicleShape(record) {
    const ry = record.rotation[1] * pc.math.DEG_TO_RAD;
    const forward = new pc.Vec3(Math.sin(ry), 0, Math.cos(ry));
    const right = new pc.Vec3(-forward.z, 0, forward.x);
    let points = orientedCorners(record.entity, (mi) => this.groundSheets(record.entity)?.has(mi));
    if (!points) {
      const { center: c, halfExtents: h } = this.getWorldAabb(record.entity);
      points = [-1, 1].flatMap((sx) => [-1, 1].map((sz) => new pc.Vec3(c.x + sx * h.x, c.y, c.z + sz * h.z)));
    }
    let minA = Infinity, maxA = -Infinity, minB = Infinity, maxB = -Infinity;
    for (const p of points) {
      const a = p.x * forward.x + p.z * forward.z;
      const b = p.x * right.x + p.z * right.z;
      minA = Math.min(minA, a);
      maxA = Math.max(maxA, a);
      minB = Math.min(minB, b);
      maxB = Math.max(maxB, b);
    }
    const midA = (minA + maxA) / 2;
    const midB = (minB + maxB) / 2;
    return {
      cx: forward.x * midA + right.x * midB,
      cz: forward.z * midA + right.z * midB,
      forward,
      halfLength: (maxA - minA) / 2,
      halfWidth: (maxB - minB) / 2
    };
  }

  /** The id of a vehicle the player is standing next to, or null. */
  nearbyVehicle() {
    const pos = this.getCharacterPosition();
    let best = null;
    let bestDist = VEHICLE_REACH;
    this.entities.forEach((record, id) => {
      if (!record.vehicle || id === this.activePlayerId || !record.entity.enabled) return;
      const v = this.vehicleShape(record);
      // Distance from the player to the vehicle's footprint rectangle.
      const dx = pos.x - v.cx;
      const dz = pos.z - v.cz;
      const along = dx * v.forward.x + dz * v.forward.z;
      const across = dx * -v.forward.z + dz * v.forward.x;
      const outA = Math.max(0, Math.abs(along) - v.halfLength);
      const outB = Math.max(0, Math.abs(across) - v.halfWidth);
      const dist = Math.hypot(outA, outB) - this.characterRadius;
      if (dist < bestDist) {
        bestDist = dist;
        best = id;
      }
    });
    return best;
  }

  /** How high above its feet a rider sits: the top of the vehicle at its middle. */
  seatHeight(record) {
    const v = this.vehicleShape(record);
    const body = this.playerBody(record);
    const o = record.entity.getPosition();
    const feet = o.y - body.feetOffset;
    let top = -Infinity;
    const cols = this.getCollisionShape(record);
    if (cols) forEachSpanInCircle(cols, v.cx - o.x, v.cz - o.z, 0.25, (lo, hi) => (top = Math.max(top, o.y + hi)));
    if (!Number.isFinite(top)) top = feet + body.height;
    return top - feet;
  }

  enterVehicle(vehicleId) {
    const vehicle = this.entities.get(vehicleId);
    const driverId = this.activePlayerId;
    const driver = driverId && this.entities.get(driverId);
    if (!vehicle?.vehicle || !driver || this.driving) return false;
    const mode = vehicle.vehicle;
    this.driving = { vehicleId, driverId, mode, speed: 0 };
    this.boost.level = 0;
    if (mode === 'ride') {
      const seat = this.seatHeight(vehicle);
      const riderHeight = this.playerBody(driver).height;
      this.driving.seat = seat - Math.min(0.3 * riderHeight, 0.4 * seat); // sit down into it a little
    } else {
      driver.entity.enabled = false; // inside
    }
    this.activePlayerId = vehicleId;
    this.orbit.yaw = vehicle.rotation[1] + 180; // camera behind it
    this.vertical = null;
    this.moveVelocity.set(0, 0, 0);
    this.placeRider();
    this.onPlayerChange?.(vehicleId);
    this.onDrivingChange?.({ vehicleId, vehicleName: vehicle.name, driverName: driver.name, mode });
    this.emitEntitiesChange();
    this.updateCamera();
    return true;
  }

  /** True while a flying vehicle is up in the air. */
  isAirborne() {
    const d = this.driving;
    if (d?.mode !== 'fly') return false;
    const record = this.entities.get(d.vehicleId);
    const body = this.playerBody(record);
    const feet = record.entity.getPosition().y - body.feetOffset;
    const v = this.vehicleShape(record);
    return feet - this.groundBelow(v.cx, v.cz, feet, d.vehicleId) > 0.15;
  }

  /**
   * Lets the character out at the driver's side (the left), or the right,
   * back or front if that's blocked, facing the way the vehicle faces. Not
   * while flying (land first) unless forced (the vehicle is being removed).
   * becomePlayer: false when something else is about to become the player.
   */
  exitVehicle({ becomePlayer = true, force = false } = {}) {
    if (!this.driving) return false;
    if (!force && this.isAirborne()) return false;
    const { vehicleId, driverId } = this.driving;
    const vehicle = this.entities.get(vehicleId);
    const driver = this.entities.get(driverId);
    this.stopDriving();
    if (!driver) return true;

    driver.entity.enabled = true;
    if (vehicle) {
      const v = this.vehicleShape(vehicle);
      const body = this.playerBody(driver);
      const vb = this.playerBody(vehicle);
      const vehicleFeet = vehicle.entity.getPosition().y - vb.feetOffset;
      const right = new pc.Vec3(-v.forward.z, 0, v.forward.x);
      const gap = this.characterRadius + 0.25;
      const spots = [
        [right, -(v.halfWidth + gap)], // driver's side (left)
        [right, v.halfWidth + gap],
        [v.forward, -(v.halfLength + gap)],
        [v.forward, v.halfLength + gap]
      ].map(([axis, d]) => ({ x: v.cx + axis.x * d, z: v.cz + axis.z * d }));
      this.stepHeight = Math.min(STEP_HEIGHT, body.height * STEP_SHARE);
      const from = vehicleFeet + 0.5;
      const spot =
        spots.find((p) => {
          const ground = this.groundBelow(p.x, p.z, from, driverId);
          return !this.isBlockedAt(p.x, p.z, ground, ground + body.height, driverId);
        }) || spots[0];
      const ground = this.groundBelow(spot.x, spot.z, from, driverId);
      driver.entity.setPosition(spot.x, ground + body.feetOffset, spot.z);
      const [rx, , rz] = driver.rotation;
      this.setEntityRotation(driverId, [rx, vehicle.rotation[1], rz]);
    }
    if (becomePlayer) {
      this.activePlayerId = driverId;
      this.orbit.yaw = driver.rotation[1] + 180;
      this.vertical = null;
      this.onPlayerChange?.(driverId);
      this.emitEntitiesChange();
      this.updateCamera();
    }
    return true;
  }

  /** Ends driving without moving anyone (used when the driver is removed). */
  stopDriving() {
    if (!this.driving) return;
    this.driving = null;
    this.vertical = null;
    this.moveVelocity.set(0, 0, 0);
    this.onDrivingChange?.(null);
  }

  /** Keeps a rider sitting on top of what they're riding. */
  placeRider() {
    const d = this.driving;
    if (d?.mode !== 'ride') return;
    const vehicle = this.entities.get(d.vehicleId);
    const rider = this.entities.get(d.driverId);
    if (!vehicle || !rider) return;
    const v = this.vehicleShape(vehicle);
    const feet = vehicle.entity.getPosition().y - this.playerBody(vehicle).feetOffset;
    rider.entity.setPosition(v.cx, feet + d.seat + this.playerBody(rider).feetOffset, v.cz);
    if (Math.abs(rider.rotation[1] - vehicle.rotation[1]) > 0.01) {
      const [rx, , rz] = rider.rotation;
      this.setEntityRotation(d.driverId, [rx, vehicle.rotation[1], rz]);
    }
  }

  /** One frame of driving, riding or flying: pedals, steering, collisions, height. */
  stepVehicle(dt) {
    const d = this.driving;
    const record = this.entities.get(d.vehicleId);
    if (!record) {
      this.stopDriving();
      return;
    }
    const tune = VEHICLE[d.mode] || VEHICLE.drive;
    const input = this.readMoveInput();

    // Pedals: W speeds up; S brakes, then reverses once stopped; neither
    // lets it roll to a stop.
    // Shift taps build a boost from its normal speed up to its top speed;
    // pick-up scales how hard it accelerates (harder still while boosting
    // to a very high top speed, so Flash doesn't take a minute).
    const movement = this.moverMovement();
    this.fadeBoost(dt, input.z > 0);
    const top = tune.maxSpeed + this.boost.level * Math.max(0, movement.topSpeed - tune.maxSpeed);
    const accel = (d.speed < tune.maxSpeed ? tune.accel : Math.max(tune.accel, (movement.topSpeed - tune.maxSpeed) * 0.5)) * movement.pickup;
    if (input.z > 0) {
      if (d.speed < 0) d.speed = Math.min(0, d.speed + tune.brake * dt);
      else if (d.speed < top) d.speed = Math.min(top, d.speed + accel * dt);
      else d.speed = Math.max(top, d.speed - tune.brake * 0.5 * dt); // boost fading: ease back down
    } else if (input.z < 0) {
      d.speed = d.speed > 0 ? Math.max(0, d.speed - tune.brake * dt) : Math.max(-tune.reverseSpeed, d.speed - tune.accel * 0.6 * dt);
    } else {
      d.speed *= Math.exp(-tune.coastDrag * dt);
      if (Math.abs(d.speed) < 0.05) d.speed = 0;
    }

    // Steering: stronger with speed and reversed when going backwards, as
    // in a car. Flying (and riding) can still turn slowly on the spot.
    let grip = pc.math.clamp(d.speed / tune.steerFullSpeed, -1, 1);
    if (tune.minGrip && Math.abs(grip) < tune.minGrip) grip = grip < 0 ? -tune.minGrip : tune.minGrip;
    const turnDeg = input.turn * tune.steerRate * grip * dt;
    if (turnDeg) {
      const [rx, ry, rz] = record.rotation;
      this.setEntityRotation(d.vehicleId, [rx, ry - turnDeg, rz]);
      this.orbit.yaw -= turnDeg;
    }

    const pos = record.entity.getPosition().clone();
    const body = this.playerBody(record);
    let feet = pos.y - body.feetOffset;
    this.stepHeight = Math.min(STEP_HEIGHT, body.height * STEP_SHARE);
    const v = this.vehicleShape(record);
    const offX = v.cx - pos.x; // footprint middle relative to the entity
    const offZ = v.cz - pos.z;

    if (d.speed) {
      // In small steps, so it can't go through a wall at Flash speed.
      const r = Math.max(0.1, v.halfWidth * 0.9);
      const total = d.speed * dt;
      const steps = Math.min(MAX_SUBSTEPS, Math.max(1, Math.ceil(Math.abs(total) / Math.max(0.2, r * 0.5))));
      for (let s = 0; s < steps; s++) {
        const nx = pos.x + (v.forward.x * total) / steps;
        const nz = pos.z + (v.forward.z * total) / steps;
        // Small circles along and across the car, each tested standing on
        // the ground under it. That ground is followed out from the middle
        // of the car, so up a ramp it rises gradually along the car, while a
        // wall or a box is still a wall (see groundAlong).
        const fine = 0.3;
        const halfL = Math.max(0, v.halfLength - fine);
        const halfW = Math.max(0, v.halfWidth - fine);
        const alongN = Math.max(1, Math.min(9, Math.ceil(halfL / Math.max(fine, halfL / 8))));
        const spacing = alongN > 0 ? halfL / alongN : 0;
        const sideX = -v.forward.z;
        const sideZ = v.forward.x;
        const moved = Math.abs(total) / steps;
        let blocked = false;
        for (const side of halfW > 0.05 ? [-halfW, 0, halfW] : [0]) {
          if (blocked) break;
          const mx = nx + offX + sideX * side;
          const mz = nz + offZ + sideZ * side;
          const g0 = this.groundBelow(mx, mz, feet + MAX_SLOPE * moved, d.vehicleId);
          for (const dir of [1, -1]) {
            if (blocked) break;
            const fx = v.forward.x * dir;
            const fz = v.forward.z * dir;
            const grounds = this.groundAlong(mx, mz, fx, fz, spacing, alongN + 1, g0, d.vehicleId);
            for (let k = 0; k <= alongN && !blocked; k++) {
              const base = grounds[k];
              blocked = this.isBlockedAt(mx + fx * spacing * k, mz + fz * spacing * k, base, feet + body.height, d.vehicleId, fine, MAX_SLOPE * fine);
            }
          }
        }
        if (blocked) {
          d.speed = 0; // bumped into something
          this.boost.level = 0;
          break;
        }
        pos.x = nx;
        pos.z = nz;
      }
      const centre = { x: pos.x + offX, z: pos.z + offZ };
      if (this.clampToWorld(centre, v.halfLength)) {
        pos.x = centre.x - offX;
        pos.z = centre.z - offZ;
        d.speed = 0; // the edge of the world
        this.boost.level = 0;
      }
    }
    this.reportSpeed(d.speed);

    const cx = pos.x + offX;
    const cz = pos.z + offZ;
    // Up a ramp the ground under the middle may have risen by a slope's worth.
    const ground = this.groundBelow(cx, cz, feet + (d.mode === 'fly' ? 0 : MAX_SLOPE * Math.abs(d.speed * dt)), d.vehicleId);
    if (d.mode === 'fly') {
      // Space climbs and C comes down; otherwise it holds its height.
      this.jumpRequested = false;
      this.vertical = null;
      const climb = (input.jumpHeld ? 1 : 0) - (input.descendHeld ? 1 : 0);
      feet += climb * tune.climbRate * dt;
      const ceiling = this.ceilingAbove(cx, cz, feet + body.height, d.vehicleId);
      feet = Math.min(feet, ceiling - body.height, FLY_CEILING);
      feet = Math.max(feet, ground);
    } else {
      // Ground: follows ramps and kerbs, falls off edges. Rides can jump.
      if (d.mode !== 'ride') this.jumpRequested = false;
      feet = this.stepVertical(d.vehicleId, feet, ground, d.mode === 'ride' && input.jumpHeld, dt);
    }
    pos.y = feet + body.feetOffset;
    record.entity.setPosition(pos.x, pos.y, pos.z);

    // Lets a ridden animal with walk/run clips use them.
    this.moveVelocity.set(v.forward.x * d.speed, 0, v.forward.z * d.speed);
    if (Math.abs(d.speed) > 0.1) this.playerMovedAt = performance.now();

    // A rider sits on top; a hidden driver rides along inside, so it's
    // where the vehicle is if the world is saved.
    if (d.mode === 'ride') this.placeRider();
    else {
      const driver = this.entities.get(d.driverId);
      if (driver) driver.entity.setPosition(pos.x, driver.entity.getPosition().y, pos.z);
    }
    this.emitTransform(d.vehicleId);
    this.updateCamera();
  }

  // ------------------------------------------------------------------
  // Taking things out of environments (see environmentParts.js): pick
  // mode turns clicks on the selected environment into "what's this?",
  // shows the thing found, and "take it out" makes it an object.
  // ------------------------------------------------------------------

  setPartPickHandler(fn) {
    this.onPartPickChange = fn;
  }

  startPartPicking(envId) {
    const env = this.entities.get(envId);
    if (!env || env.type !== 'environment') return false;
    this.partPick = { envId, reach: 'thing', seed: null, selection: null, error: null };
    this.emitPartPick();
    return true;
  }

  cancelPartPicking() {
    if (!this.partPick) return;
    this.partPick = null;
    this.emitPartPick();
  }

  emitPartPick() {
    const p = this.partPick;
    if (!p) return this.onPartPickChange?.(null);
    const env = this.entities.get(p.envId);
    let found = null;
    if (p.selection?.ok) {
      const b = p.selection.box;
      const dims = [b[3] - b[0], b[5] - b[2]].sort((x, y) => y - x);
      found = { length: dims[0], width: dims[1], height: b[4] - b[1], triangles: p.selection.triCount };
    }
    this.onPartPickChange?.({ envId: p.envId, envName: env?.name || 'place', reach: p.reach, found, error: p.error });
  }

  /** A click on the scene while picking: find the thing under the pointer. */
  pickPartAt(x, y) {
    const p = this.partPick;
    const env = p && this.entities.get(p.envId);
    if (!env) return null;
    const hit = raycastEnvironment(env.entity, this.buildRay(x, y));
    p.seed = hit ? { mesh: hit.mesh, triangle: hit.triangle } : null;
    this.refreshPartPick();
    return p.seed;
  }

  setPartReach(reach) {
    if (!this.partPick || !(reach in PART_REACH)) return;
    this.partPick.reach = reach;
    this.refreshPartPick();
  }

  refreshPartPick() {
    const p = this.partPick;
    const env = this.entities.get(p.envId);
    p.selection = p.seed && env ? selectPart(env.entity, p.seed, p.reach) : null;
    p.error = !p.seed ? 'nothing' : p.selection?.ok ? null : p.selection?.reason || 'missing';
    this.emitPartPick();
  }

  /** "Take it out": makes the thing found an object of its own. Returns its id. */
  takeOutPickedPart() {
    const p = this.partPick;
    if (!p?.selection?.ok) return null;
    const env = this.entities.get(p.envId);
    const id = this.takeOutPart(p.envId, p.seed, p.reach, {
      name: `Thing from ${env?.name || 'the place'}`.slice(0, 60)
    });
    this.partPick = null;
    this.emitPartPick();
    if (id) this.selectEntity(id);
    return id;
  }

  /**
   * Takes the thing around `seed` out of an environment as a new object.
   * Also how a saved world puts it back (same seed and reach, same result).
   */
  takeOutPart(envId, seed, reach = 'thing', { id = null, name = 'Thing', flip = false } = {}) {
    const env = this.entities.get(envId);
    if (!env || env.type !== 'environment') return null;
    const selection = selectPart(env.entity, seed, reach);
    if (!selection.ok) return null;
    const { root, yaw } = buildPartEntity(this.app, env.entity, selection, name);
    removeFromEnvironment(this.app, env.entity, selection);
    env.collision = null; // rebuilt without it

    const assetId = id || `part-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e4)}`;
    this.entities.set(assetId, {
      entity: root,
      baseRotation: new pc.Quat(),
      baseScale: 1,
      scaleLevel: 0,
      rotation: [0, yaw, 0],
      name,
      type: 'object',
      // A saved world stores which environment it came out of (part) and
      // that environment's model (assetRef), so it can be put back.
      assetRef: env.assetRef ? { ...env.assetRef } : null,
      localSource: null,
      animation: null,
      vehicle: null,
      interactable: null,
      part: { of: envId, mesh: seed.mesh, triangle: seed.triangle, reach, flip: false },
      // Which pieces of the environment it took, so undo can put them back.
      partMembers: selection.members
    });
    if (flip) this.setPartFlip(assetId, true);
    this.emitEntitiesChange();
    return assetId;
  }

  /** "Front is the other end": turns a taken-out thing round inside itself. */
  setPartFlip(assetId, flip) {
    const record = this.entities.get(assetId);
    if (!record?.part) return false;
    record.part.flip = !!flip;
    record.entity.findByName('body')?.setLocalEulerAngles(0, flip ? 180 : 0, 0);
    record.collision = null;
    this.emitTransform(assetId);
    return true;
  }

  drawPartPick() {
    const sel = this.partPick?.selection;
    if (!sel?.ok) return;
    const b = sel.box;
    const scene = this.app.scene;
    scene.immediate.drawWireAlignedBox(
      new pc.Vec3(b[0], b[1], b[2]),
      new pc.Vec3(b[3], b[4], b[5]),
      PART_PICK_COLOR,
      false,
      scene.defaultDrawLayer,
      null
    );
  }

  // ------------------------------------------------------------------
  // Life and sound: birds overhead and nature sounds (whole world, saved
  // with it), and characters or animals that wander about by themselves
  // (each one's own setting, saved with it).
  // ------------------------------------------------------------------

  getAmbience() {
    return { ...this.environmentState.ambience };
  }

  getWeather() {
    return this.environmentState.weather.type;
  }

  /** 'clear' | 'cloudy' | 'rain' | 'storm' | 'snow' | 'fog'. Saved with the world. */
  setWeather(type) {
    const t = WEATHER_TYPES.includes(type) ? type : 'clear';
    this.environmentState.weather = { type: t };
    this.weather?.setType(t);
    this.ambience?.setWeather(t);
    this.applyLighting();
  }

  /**
   * The world's own area: the ground, or the places in it if they're
   * bigger. Its edge is where the other dimension starts. Worked out again
   * whenever things are added, removed or moved about.
   */
  computeWorldArea() {
    const g = this.ground?.getLocalScale() || { x: 120, z: 120 };
    const area = { minX: -g.x / 2, maxX: g.x / 2, minZ: -g.z / 2, maxZ: g.z / 2 };
    this.entities.forEach((record) => {
      if (record.type !== 'environment') return;
      const box = this.getWorldAabb(record.entity);
      if (!box) return;
      area.minX = Math.min(area.minX, box.center.x - box.halfExtents.x);
      area.maxX = Math.max(area.maxX, box.center.x + box.halfExtents.x);
      area.minZ = Math.min(area.minZ, box.center.z - box.halfExtents.z);
      area.maxZ = Math.max(area.maxZ, box.center.z + box.halfExtents.z);
    });
    return area;
  }

  refreshWorldArea() {
    this.worldArea = this.computeWorldArea();
    this.otherworld?.setBounds(this.worldArea);
  }

  /** Per frame: weather moves, and the other dimension fades in or out around the player. */
  updateAtmosphere(dt) {
    if (!this.camera) return;
    const cam = this.camera.getPosition();
    let relight = this.weather ? this.weather.update(dt, cam) : false;
    const player = this.activePlayerId && this.entities.get(this.activePlayerId);
    const where = player ? player.entity.getPosition() : this.insideTarget || cam;
    const depth = this.otherworld ? this.otherworld.amount(where) : 0;
    if (Math.abs(depth - this.dimension) > 0.01 || (depth === 0) !== (this.dimension === 0) || (depth === 1) !== (this.dimension === 1)) {
      this.dimension = depth;
      this.ambience?.setDimension(depth);
      relight = true;
    }
    this.otherworld?.update(dt, cam, this.dimension);
    const groundMat = this.ground?.render?.meshInstances[0]?.material;
    if (groundMat && this.otherworld) {
      this.otherworld.setGroundColor(groundMat.diffuseMap ? new pc.Color(0.45, 0.45, 0.45) : groundMat.diffuse);
    }
    if (relight) this.applyLighting();
  }

  /** partial: { birds?: boolean, sounds?: boolean, volume?: 0..1 } */
  setAmbience(partial = {}) {
    const a = { ...this.environmentState.ambience };
    if (typeof partial.birds === 'boolean') a.birds = partial.birds;
    if (typeof partial.sounds === 'boolean') a.sounds = partial.sounds;
    if (Number.isFinite(partial.volume)) a.volume = pc.math.clamp(partial.volume, 0, 1);
    this.environmentState.ambience = a;
    this.applyAmbience();
  }

  applyAmbience() {
    const a = this.environmentState.ambience || DEFAULT_AMBIENCE;
    this.birds?.setEnabled(a.birds);
    this.ambience?.setEnabled(a.sounds);
    this.ambience?.setVolume(a.volume);
  }

  /** What the player is doing, for footsteps and the engine hum. */
  playerSounds() {
    if (this.isInVR()) return {};
    if (this.driving) {
      // Riding an animal: its hooves. Driving or flying: the engine.
      return this.driving.mode === 'ride'
        ? { walkSpeed: Math.abs(this.driving.speed) }
        : { driveSpeed: this.driving.speed };
    }
    const speed = Math.hypot(this.moveVelocity.x, this.moveVelocity.z);
    const player = this.activePlayerId && this.entities.get(this.activePlayerId);
    if (!player) return { walkSpeed: speed }; // walking about as yourself
    // Being a car (or anything that drives) yourself: the engine, not feet.
    if (player.vehicle && player.vehicle !== 'ride') return { driveSpeed: speed };
    // Only things with legs make footsteps; a box sliding along doesn't.
    if (!player.animation || this.vertical?.airborne) return {};
    return { walkSpeed: speed };
  }

  /** Lets a character or animal that can move walk about by itself. */
  setWander(assetId, on) {
    const record = this.entities.get(assetId);
    if (!record || record.type === 'environment') return false;
    record.wander = !!on && !!record.animation;
    record.wanderState = null;
    this.emitTransform(assetId);
    return true;
  }

  /**
   * Gives a thing its "When ..., do ..." rules (behaviours.js), replacing
   * any it had. Invalid rules are dropped; at most MAX_RULES are kept.
   */
  setBehaviours(assetId, rules) {
    const record = this.entities.get(assetId);
    if (!record || record.type === 'environment') return false;
    const clean = cleanRules(rules);
    record.behaviours = clean.length ? clean : null;
    this.behaviourRunner?.state.delete(assetId);
    this.emitTransform(assetId);
    return true;
  }

  /**
   * Sends the character being played up into the air (a trampoline, from
   * the "bounce the player up high" behaviour). Not while driving or in VR.
   * Returns true if it did.
   */
  bouncePlayer(height = 4) {
    const id = this.activePlayerId;
    const record = id && this.entities.get(id);
    if (!record || this.driving || this.isInVR()) return false;
    const body = this.playerBody(record);
    const feet = record.entity.getPosition().y - body.feetOffset;
    this.vertical = { mover: id, vy: Math.sqrt(2 * GRAVITY * height), airborne: true, cut: true, takeoff: feet };
    return true;
  }

  /** "Try it": runs one rule on a thing once, now, even when not playing. */
  tryBehaviour(assetId, rule) {
    return !!this.behaviourRunner?.tryRule(assetId, rule);
  }

  /** A character's superpowers (superpowers.js), replacing any it had. */
  setPowers(assetId, powers) {
    const record = this.entities.get(assetId);
    if (!record || record.type === 'environment') return false;
    const clean = cleanPowers(powers);
    record.powers = clean.length ? clean : null;
    this.emitTransform(assetId);
    return true;
  }

  /** The superpowers a thing has ([] if none). */
  getPowers(assetId) {
    return [...(this.entities.get(assetId)?.powers || [])];
  }

  /**
   * How a thing moves when bumped while the world is played (physics.js):
   * null stays put, 'push' can be pushed, 'bouncy' bounces like a ball.
   */
  setPhysics(assetId, mode) {
    const record = this.entities.get(assetId);
    if (!record || record.type === 'environment') return false;
    record.physics = mode === 'push' || mode === 'bouncy' ? mode : null;
    this.emitTransform(assetId);
    return true;
  }

  /**
   * The nearest thing (not a place) a ray points at, using each thing's
   * box: for clicking things with a VR controller. Within 20 m.
   */
  thingAlongRay(origin, dir) {
    if (!origin || !dir) return null;
    let best = null;
    let bestT = 20;
    const inv = [1 / (dir.x || 1e-9), 1 / (dir.y || 1e-9), 1 / (dir.z || 1e-9)];
    this.entities.forEach((record, id) => {
      if (record.type === 'environment' || !record.entity.enabled || id === this.xrHiddenId) return;
      const box = this.getWorldAabb(record.entity);
      if (!box) return;
      const lo = [box.center.x - box.halfExtents.x, box.center.y - box.halfExtents.y, box.center.z - box.halfExtents.z];
      const hi = [box.center.x + box.halfExtents.x, box.center.y + box.halfExtents.y, box.center.z + box.halfExtents.z];
      const o = [origin.x, origin.y, origin.z];
      let tMin = 0;
      let tMax = bestT;
      for (let a = 0; a < 3; a++) {
        let t1 = (lo[a] - o[a]) * inv[a];
        let t2 = (hi[a] - o[a]) * inv[a];
        if (t1 > t2) [t1, t2] = [t2, t1];
        tMin = Math.max(tMin, t1);
        tMax = Math.min(tMax, t2);
        if (tMin > tMax) return;
      }
      if (tMin < bestT) {
        bestT = tMin;
        best = id;
      }
    });
    return best;
  }

  /**
   * One frame for every wanderer: stroll to a spot near where it started,
   * stop for a moment, pick another. Walls and other things turn it back;
   * it never walks off the world. A wanderer you're controlling, driving,
   * or have selected (to move it) stays put.
   */
  stepWanderers(dt) {
    dt = Math.min(dt, 0.05);
    const player = this.activePlayerId && this.entities.get(this.activePlayerId);
    const playerPos = player ? player.entity.getPosition() : null;
    this.entities.forEach((record, id) => {
      if (!record.wander || !record.animation || !record.entity.enabled) return;
      if (id === this.activePlayerId || id === this.selectedId || this.driving?.vehicleId === id || this.driving?.driverId === id) {
        if (record.wanderState) record.wanderState.moving = false;
        return;
      }
      const pos = record.entity.getPosition().clone();
      const st = (record.wanderState ||= { home: { x: pos.x, z: pos.z }, target: null, wait: Math.random() * 2, moving: false });
      const body = this.playerBody(record);
      st.moving = false;

      // Too close to the player: wait for them to pass.
      if (playerPos && Math.hypot(playerPos.x - pos.x, playerPos.z - pos.z) < 1.5) {
        st.wait = Math.max(st.wait, 0.5);
      }
      if (st.wait > 0) {
        st.wait -= dt;
        return;
      }
      if (!st.target) {
        const angle = Math.random() * Math.PI * 2;
        const dist = 2 + Math.random() * WANDER_RADIUS;
        st.target = { x: st.home.x + Math.cos(angle) * dist, z: st.home.z + Math.sin(angle) * dist };
        this.clampToWorld(st.target, 1, { inside: true });
      }
      const dx = st.target.x - pos.x;
      const dz = st.target.z - pos.z;
      const dist = Math.hypot(dx, dz);
      if (dist < 0.3) {
        st.target = null;
        st.wait = 1 + Math.random() * 4;
        return;
      }

      // Turn towards the spot, then walk while facing it.
      const want = (Math.atan2(dx, dz) * 180) / Math.PI;
      const [rx, ry, rz] = record.rotation;
      let diff = ((want - ry + 540) % 360) - 180;
      const turn = pc.math.clamp(diff, -WANDER_TURN * dt, WANDER_TURN * dt);
      if (turn) this.setEntityRotation(id, [rx, ry + turn, rz]);
      if (Math.abs(diff) > 50) return; // turning on the spot first

      const speed = pc.math.clamp(body.height * 0.8, 0.5, 2.2);
      const step = Math.min(dist, speed * dt);
      const fy = (record.rotation[1] * Math.PI) / 180;
      const nx = pos.x + Math.sin(fy) * step;
      const nz = pos.z + Math.cos(fy) * step;
      let feet = pos.y - body.feetOffset;
      this.stepHeight = Math.min(STEP_HEIGHT, body.height * STEP_SHARE);
      const radius = Math.min(this.characterRadius, Math.max(0.15, body.height * 0.2));
      if (this.isBlockedAt(nx, nz, feet, feet + body.height, id, radius)) {
        st.target = null; // something in the way: go somewhere else
        st.wait = 0.3 + Math.random();
        return;
      }
      const ground = this.groundBelow(nx, nz, feet, id);
      feet = ground > feet ? ground : Math.max(ground, feet - 6 * dt); // up steps, down gently
      record.entity.setPosition(nx, feet + body.feetOffset, nz);
      st.moving = true;
    });
  }

  getEntity(assetId) {
    return this.entities.get(assetId)?.entity;
  }

  removeEntity(assetId) {
    const record = this.entities.get(assetId);
    if (!record) return false;
    this.setLoading(`floors:${assetId}`, null);
    if (this.partPick?.envId === assetId) this.cancelPartPicking();
    if (this.driving?.vehicleId === assetId) this.exitVehicle({ force: true }); // the driver steps out first
    else if (this.driving?.driverId === assetId) this.stopDriving();
    record.entity.destroy();
    this.entities.delete(assetId);
    if (this.selectedId === assetId) this.selectEntity(null);
    if (this.activePlayerId === assetId) this.clearActivePlayer();
    this.emitEntitiesChange();
    return true;
  }

  listEntities() {
    return Array.from(this.entities.keys());
  }

  // ------------------------------------------------------------------
  // Asset loading
  // ------------------------------------------------------------------

  /**
   * @param {object} options
   * @param {number} options.targetSize - largest-dimension target in world
   *   units after normalisation (see normaliseAndGround). Small placed
   *   objects want ~1.5; a scene-filling environment wants something much
   *   larger (or pass 0 to skip normalisation entirely and use the model's
   *   authored scale as-is).
   * @param {boolean} options.autoSelect - whether the new entity becomes the
   *   active selection (and so appears in TransformPanel) immediately after
   *   loading. Usually wanted for a placed object, usually not for a
   *   just-dropped environment.
   * @param {string} options.name - display name, used by the active-player
   *   picker (listPlayableEntities). Defaults to assetId if not given.
   * @param {string} options.type - 'object' | 'environment'. Environments
   *   are excluded from the active-player picker.
   */
  loadGlbAsset(assetId, source, position = [0, 0, 0], options = {}) {
    const {
      targetSize = 1.5,
      autoSelect = true,
      name = assetId,
      type = 'object',
      // Scene-file asset ref ({ source, id }), or null for a model that
      // came from the user's computer and can't be saved yet.
      assetRef = null,
      // true when restoring a saved scene: use the saved position as-is,
      // with no grid snapping, re-scaling, dropping or overlap nudging.
      exact = false,
      // A spot from surfaceAt ({ x, y, z }): stand it there, on whatever
      // surface that is, instead of on the floor under the camera.
      dropAt = null,
      // A person or animal (the library's Living tab). Left out, a built-in
      // model's library entry decides.
      living = null,
      // true: don't show it in the loading panel (setLoadingHandler).
      quiet = false
    } = options;
    // Undo history waits while models are loading, and a moment after, so
    // whatever the caller does next (turn it into a vehicle, ...) counts
    // as part of adding it.
    this.pendingLoads = (this.pendingLoads || 0) + 1;
    const done = () => setTimeout(() => (this.pendingLoads -= 1), 0);
    // The loading panel: what's loading and how far it has got.
    const loadKey = `load:${assetId}`;
    let finished = false; // late progress reports (a place's last files) are ignored after this
    const show = (info) => !quiet && !finished && this.setLoading(loadKey, info && { name, kind: type, ...info });
    show({ stage: 'Downloading', progress: null });
    const loading = this.fetchModel(source, (progress) => show({ stage: 'Downloading', progress })).then(
      ({ url, filename, revoke }) =>
        new Promise((resolve, reject) => {
      if (!this.app) return reject(new Error('PlayCanvas application not ready'));
      show({ stage: 'Setting it up', progress: 1 });

      const fileUrl = url;
      this.app.assets.loadFromUrlAndFilename(fileUrl, filename, 'container', (err, asset) => {
        if (revoke) URL.revokeObjectURL(fileUrl);

        if (err || !asset || !asset.resource) {
          console.error('Failed to load 3D model container:', err);
          return reject(
            err instanceof Error ? err : new Error(err || 'Invalid container resource')
          );
        }

        const entity = asset.resource.instantiateRenderEntity();
        if (!entity) {
          return reject(new Error('Failed to instantiate entity from 3D model'));
        }
        // Rigged models (from "Make it move", or any animated .glb) carry animation clips; they start playing straight away.
        const animation = this.setupAnimations(entity, asset.resource.animations || []);

        const [x, y, z] = position;
        if (exact) {
          entity.setPosition(x, y, z);
        } else {
          const snapped = this.snapToGrid(x, z);
          entity.setPosition(snapped.x, y, snapped.z);
        }
        this.app.root.addChild(entity);

        // Many models (Sketchfab exports especially) have a rotation and
        // scale on their root node that makes them stand upright at the
        // right size. User rotation/scale are applied on top of these,
        // never instead of them.
        const baseRotation = entity.getLocalRotation().clone();
        const intrinsicScale = entity.getLocalScale().x || 1;

        this.entities.set(assetId, {
          entity,
          baseRotation,
          baseScale: intrinsicScale,
          scaleLevel: 0,
          rotation: [0, 0, 0],
          name,
          type,
          assetRef,
          // Where an unsaved model came from (the File, or the URL typed
          // in), so "Save to My things" can store it later. Null once the
          // model has an assetRef.
          localSource: assetRef ? null : source,
          animation,
          vehicle: null,
          interactable: null,
          living: living ?? (assetRef?.source === 'builtin' && !!getAssetById(assetRef.id)?.living)
        });

        if (exact) {
          this.emitEntitiesChange();
          if (autoSelect) this.selectEntity(assetId);
          return resolve(entity);
        }

        if (targetSize > 0) {
          this.normaliseAndGround(assetId, targetSize);
        } else {
          this.dropToGround(assetId);
        }
        if (type === 'environment') {
          // Start building its solid floors and walls now, in the background.
          this.getCollisionShape(this.entities.get(assetId));
        } else {
          if (dropAt) {
            this.standAt(assetId, dropAt);
          } else {
            // Inside an environment, stand it on the floor under it (the
            // highest surface below the camera, so not on a roof when you're
            // indoors) instead of the flat ground underneath everything.
            this.placeOnSurface(assetId);
          }
          // Only for placed objects — an environment is meant to surround
          // everything else, so "overlapping" is the normal case for it.
          // Something stood on top of another thing isn't overlapping it.
          if (this.overlapsAnything(assetId)) this.resolveObjectOverlap(assetId);
        }
        this.emitEntitiesChange();
        if (autoSelect) this.selectEntity(assetId);
        resolve(entity);
      });
        })
    );
    const finish = () => {
      show(null);
      finished = true;
    };
    loading.then(
      () => {
        finish();
        // A place's floors and walls are worked out in the background
        // (getCollisionShape); until then things dropped in it land on the
        // ground underneath, so that shows too.
        const record = this.entities.get(assetId);
        if (!quiet && record?.type === 'environment') {
          this.getCollisionShape(record);
          if (record.collision && !record.collision.cols) {
            this.setLoading(`floors:${assetId}`, { name, kind: 'environment', stage: 'Finding its floors and walls', progress: null });
          }
        }
      },
      finish
    );
    loading.then(done, done);
    return loading;
  }

  /**
   * Gets a model ready for PlayCanvas, reporting how much has arrived:
   * onProgress(0..1, or null when the size isn't known). A single .glb is
   * downloaded here and counted in bytes; a .gltf with separate files (the
   * City has a hundred pictures) is counted in files as PlayCanvas fetches
   * them. Resolves to { url, filename, revoke }.
   */
  async fetchModel(source, onProgress) {
    if (source instanceof Blob || source instanceof File) {
      return { url: URL.createObjectURL(source), filename: source.name || 'model.glb', revoke: true };
    }
    const url = String(source);
    const path = url.split(/[?#]/)[0];
    if (/\.glb$/i.test(path)) {
      try {
        const res = await fetch(url);
        if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
        const total = Number(res.headers.get('content-length')) || 0;
        const reader = res.body.getReader();
        const chunks = [];
        let got = 0;
        let last = 0;
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          chunks.push(value);
          got += value.length;
          const now = performance.now();
          if (now - last > 100) {
            last = now;
            onProgress(total ? Math.min(1, got / total) : null);
          }
        }
        onProgress(1);
        const blob = new Blob(chunks, { type: 'model/gltf-binary' });
        return { url: URL.createObjectURL(blob), filename: path.split('/').pop() || 'model.glb', revoke: true };
      } catch {
        return { url, filename: null, revoke: false }; // let PlayCanvas try it itself
      }
    }
    if (/\.gltf$/i.test(path) && typeof PerformanceObserver !== 'undefined') {
      try {
        const doc = await (await fetch(url)).json();
        const base = new URL(url, window.location.href);
        const files = new Set(
          [...(doc.buffers || []), ...(doc.images || [])]
            .map((b) => b.uri)
            .filter((u) => u && !u.startsWith('data:'))
            .map((u) => new URL(u, base).href)
        );
        if (files.size) {
          const seen = new Set();
          const observer = new PerformanceObserver((list) => {
            list.getEntries().forEach((e) => files.has(e.name) && seen.add(e.name));
            onProgress(seen.size / files.size);
            if (seen.size >= files.size) observer.disconnect();
          });
          observer.observe({ type: 'resource', buffered: false });
          setTimeout(() => observer.disconnect(), 120000);
        }
      } catch {
        // can't count its files: the bar just moves without a number
      }
    }
    return { url, filename: null, revoke: false };
  }

  // ------------------------------------------------------------------
  // Loading panel: what's being fetched or got ready, for App to show.
  // Each item is { key, name, kind, stage, progress (0..1 or null) }.
  // ------------------------------------------------------------------

  setLoadingHandler(fn) {
    this.onLoadingChange = fn;
    this.emitLoading();
  }

  /** Adds, updates (info) or removes (null) one item of the loading panel. */
  setLoading(key, info) {
    this.loadingNow ||= new Map();
    if (info) this.loadingNow.set(key, { key, since: this.loadingNow.get(key)?.since || Date.now(), ...info });
    else if (!this.loadingNow.delete(key)) return;
    this.emitLoading();
  }

  emitLoading() {
    this.onLoadingChange?.(Array.from(this.loadingNow?.values() || []));
  }

  /**
   * Scales the model so its largest dimension is ~1.5 units and sits on the
   * ground. Text-to-3D output has no consistent unit convention, so raw
   * imports arrive as either a speck or a skyscraper. The result becomes the
   * object's `baseScale`, i.e. scale level 0.
   */
  normaliseAndGround(assetId, targetSize = 1.5) {
    const record = this.entities.get(assetId);
    if (!record) return;

    const box = this.getWorldAabb(record.entity);
    if (!box) return;

    const largest = Math.max(
      box.halfExtents.x * 2,
      box.halfExtents.y * 2,
      box.halfExtents.z * 2
    );
    if (largest > 0) {
      // `largest` was measured at the current scale, so scale relative to it.
      record.baseScale = record.baseScale * (targetSize / largest);
      record.scaleLevel = 0;
      const s = record.baseScale;
      record.entity.setLocalScale(s, s, s);
    }

    this.dropToGround(assetId);
  }

  // ------------------------------------------------------------------
  // XR
  // ------------------------------------------------------------------

  /**
   * Creates the VR camera rig and teleport marker, and listens for the
   * headset session starting and ending. Called once from init().
   *
   * How VR movement works:
   * - The headset sets the camera's *local* position/rotation every frame.
   *   PlayCanvas treats the camera's parent as the play space, so we park
   *   the camera under xrRig and move the rig to move the player.
   * - Teleport: point a controller at the floor and hold the trigger (or
   *   push the thumbstick forward), release to jump there.
   * - Snap turn: push the thumbstick left/right to turn 30°.
   */
  setupXR() {
    const xr = this.app.xr;
    if (!xr) return;

    this.xrRig = new pc.Entity('XRRig', this.app);
    this.app.root.addChild(this.xrRig);

    // Flat glowing disc that shows where you'll land. Unlit so it's easy
    // to see at night, and it never casts a shadow.
    this.teleportMarker = new pc.Entity('TeleportMarker', this.app);
    this.teleportMarker.addComponent('render', {
      type: 'cylinder',
      castShadows: false,
      receiveShadows: false
    });
    this.teleportMarkerMat = new pc.StandardMaterial();
    this.teleportMarkerMat.useLighting = false;
    this.teleportMarkerMat.emissive = new pc.Color(0.35, 0.8, 1);
    this.teleportMarkerMat.diffuse = new pc.Color(0, 0, 0);
    this.teleportMarkerMat.opacity = 0.75;
    this.teleportMarkerMat.blendType = pc.BLEND_NORMAL;
    this.teleportMarkerMat.update();
    this.teleportMarker.render.meshInstances[0].material = this.teleportMarkerMat;
    this.teleportMarker.setLocalScale(0.7, 0.02, 0.7);
    this.teleportMarker.enabled = false;
    this.app.root.addChild(this.teleportMarker);

    this.onXRStart = () => this.handleXRStart();
    this.onXREnd = () => this.handleXREnd();
    this.onXRAvailable = () => this.onXRChange?.({ inVR: this.isInVR(), available: this.isVRAvailable() });
    xr.on('start', this.onXRStart);
    xr.on('end', this.onXREnd);
    xr.on('available', this.onXRAvailable);

    // Trigger held = aiming, trigger released = jump.
    this.onXRSelectStart = (inputSource) => {
      if (inputSource.targetRayMode !== pc.XRTARGETRAY_POINTER) return;
      // Pointing at a thing that does something when clicked: click it
      // (behaviours.js) instead of starting a teleport.
      const pointed = this.thingAlongRay(inputSource.getOrigin(), inputSource.getDirection());
      if (pointed && this.behaviourRunner?.clickable(pointed)) {
        this.behaviourRunner.click(pointed, inputSource.getOrigin());
        return;
      }
      this.xrState.aiming = inputSource;
      this.xrState.aimingBy = 'trigger';
    };
    this.onXRSelectEnd = (inputSource) => {
      if (this.xrState.aiming !== inputSource || this.xrState.aimingBy !== 'trigger') return;
      this.finishTeleport();
    };
    xr.input.on('selectstart', this.onXRSelectStart);
    xr.input.on('selectend', this.onXRSelectEnd);
    // Squeezing a controller's grip: the force blast, if you have it.
    this.onXRSqueeze = () => this.superpowers?.use('blast');
    xr.input.on('squeezestart', this.onXRSqueeze);
  }

  /**
   * True while a headset session is running. Tracked with our own flag
   * rather than app.xr.active, which is still true while the 'end' event
   * runs — handleXREnd needs updateCamera() to work again by then.
   */
  isInVR() {
    return this.inVR;
  }

  isVRAvailable() {
    return !!(this.app && this.app.xr && this.app.xr.isAvailable(pc.XRTYPE_VR));
  }

  /**
   * Starts a headset session. Must be called from a click/tap handler —
   * browsers refuse to start VR otherwise.
   * @returns {boolean} false if VR isn't available here.
   */
  enterVR() {
    const cameraComponent = this.camera?.camera;
    if (!this.app || !cameraComponent) return false;
    if (!this.isVRAvailable()) return false;

    // LOCALFLOOR puts the origin at floor level, so objects placed at y = 0
    // appear on the ground rather than at head height.
    this.app.xr.start(cameraComponent, pc.XRTYPE_VR, pc.XRSPACE_LOCALFLOOR, {
      callback: (err) => {
        if (err) {
          console.error('Failed to start XR session:', err);
          this.onXRChange?.({ inVR: false, available: this.isVRAvailable(), error: err.message || String(err) });
        }
      }
    });
    return true;
  }

  exitVR() {
    if (this.isInVR()) this.app.xr.end();
  }

  /**
   * Where you stand when the headset goes on: on the world's player object
   * if it has one (the object is hidden so you're not standing inside it),
   * otherwise under the desktop camera. Either way you face the same way
   * the desktop camera was facing.
   */
  getVRStartPose() {
    const yaw = this.orbit.yaw;
    const record = this.activePlayerId && this.entities.get(this.activePlayerId);
    if (record) {
      const box = this.getWorldAabb(record.entity);
      const p = box ? box.center : record.entity.getPosition();
      return { x: p.x, z: p.z, yaw, hideId: this.activePlayerId };
    }
    const p = this.camera.getPosition();
    return { x: p.x, z: p.z, yaw, hideId: null };
  }

  handleXRStart() {
    const pose = this.getVRStartPose();
    this.inVR = true;
    this.graphics?.setXR(true);

    this.xrRig.setPosition(pose.x, 0, pose.z);
    this.xrRig.setEulerAngles(0, pose.yaw, 0);
    this.camera.reparent(this.xrRig);
    this.camera.setLocalPosition(0, 0, 0);
    this.camera.setLocalRotation(pc.Quat.IDENTITY);

    this.xrHiddenId = pose.hideId;
    this.xrStartPoint = { x: pose.x, z: pose.z };
    if (pose.hideId) this.entities.get(pose.hideId).entity.enabled = false;

    // The selection box would follow you around the world otherwise.
    this.selectEntity(null);
    this.resetTeleportAim();
    this.onXRChange?.({ inVR: true, available: true });
  }

  handleXREnd() {
    // Back to the desktop camera, standing where the headset last was.
    const head = this.camera.getPosition().clone();
    const forward = this.camera.forward.clone();
    this.inVR = false;
    this.graphics?.setXR(false);
    this.camera.reparent(this.app.root);

    if (this.xrHiddenId && this.entities.has(this.xrHiddenId)) {
      // You were the character in VR, so it ends up where you ended up.
      const entity = this.entities.get(this.xrHiddenId).entity;
      const p = entity.getPosition();
      entity.setPosition(
        p.x + (head.x - this.xrStartPoint.x),
        p.y,
        p.z + (head.z - this.xrStartPoint.z)
      );
      entity.enabled = true;
    }
    this.xrHiddenId = null;
    this.resetTeleportAim();

    if (!this.activePlayerId) {
      this.insideTarget = new pc.Vec3(head.x, Math.max(head.y, 1.6), head.z);
      // yaw convention: facing = (-sin yaw, 0, -cos yaw)
      this.orbit.yaw = Math.atan2(-forward.x, -forward.z) * pc.math.RAD_TO_DEG;
      this.orbit.pitch = 0;
    }
    this.updateCamera();
    this.onXRChange?.({ inVR: false, available: this.isVRAvailable() });
  }

  resetTeleportAim() {
    this.xrState.aiming = null;
    this.xrState.aimingBy = null;
    this.xrState.target = null;
    this.xrState.targetValid = false;
    if (this.teleportMarker) this.teleportMarker.enabled = false;
  }

  /**
   * Follows a controller's pointing ray to the floor (y = 0). Returns where
   * it lands and whether you're allowed to stand there: not too far away,
   * not inside a placed object, and not through one.
   */
  castTeleportRay(inputSource) {
    const origin = inputSource.getOrigin();
    const dir = inputSource.getDirection();
    const head = this.camera.getPosition();

    // March along the ray (10 cm steps) through everything's height
    // columns: it lands on the first floor, step or top it comes down on,
    // or the flat ground; it stops at the first wall or side it hits.
    const step = 0.1;
    const maxLength = this.teleportRange * 1.5 + 4;
    const p = new pc.Vec3();
    let end = null;
    let floorY = null;
    for (let t = 0; t <= maxLength; t += step) {
      p.copy(dir).mulScalar(t).add(origin);
      if (p.y <= FLOOR_Y) {
        const tf = dir.y < 0 ? (FLOOR_Y - origin.y) / dir.y : t;
        end = new pc.Vec3().copy(dir).mulScalar(tf).add(origin);
        floorY = FLOOR_Y;
        break;
      }
      let hit = null;
      this.forEachColumnNear(p.x, p.z, this.xrHiddenId, (bottom, top) => {
        if (p.y >= bottom - 0.02 && p.y <= top + 0.02 && (hit === null || top > hit)) hit = top;
      }, 0.02);
      if (hit !== null) {
        end = p.clone();
        // Coming down onto the top of something: that's a floor.
        if (dir.y < 0 && p.y >= hit - step * 1.5) floorY = hit;
        break;
      }
    }
    if (!end) end = new pc.Vec3().copy(dir).mulScalar(4).add(origin);

    let valid = false;
    if (floorY !== null) {
      const dx = end.x - head.x;
      const dz = end.z - head.z;
      // In range, and room to stand there (nothing in the way up to head height).
      valid = dx * dx + dz * dz <= this.teleportRange * this.teleportRange &&
        !this.isBlockedAt(end.x, end.z, floorY, floorY + 1.6, this.xrHiddenId);
    }
    return { end, onFloor: floorY !== null, floorY: floorY ?? FLOOR_Y, valid };
  }

  /** Per-frame VR work: pointer rays, teleport aiming and snap turning. */
  updateXR() {
    if (!this.isInVR()) return;
    const state = this.xrState;

    this.app.xr.input.inputSources.forEach((src) => {
      if (src.targetRayMode !== pc.XRTARGETRAY_POINTER) return;
      const axes = src.gamepad?.axes || [];
      const stickX = axes[pc.XRPAD_STICK_X] || 0;
      const stickY = axes[pc.XRPAD_STICK_Y] || 0;

      // Snap turn: fire once when pushed past 0.7, then wait for the stick
      // to come back to the middle before turning again.
      const armed = state.turnArmed.get(src) !== false;
      if (armed && Math.abs(stickX) > 0.7 && Math.abs(stickX) > Math.abs(stickY)) {
        this.snapTurn(stickX > 0 ? -this.snapTurnDegrees : this.snapTurnDegrees);
        state.turnArmed.set(src, false);
      } else if (!armed && Math.abs(stickX) < 0.3) {
        state.turnArmed.set(src, true);
      }

      // Stick forward = aim, let go = jump (the trigger works too).
      if (!state.aiming && stickY < -0.7) {
        state.aiming = src;
        state.aimingBy = 'stick';
      } else if (state.aiming === src && state.aimingBy === 'stick' && stickY > -0.3) {
        this.finishTeleport();
      }

      // Every controller shows a short white ray; the aiming one shows the
      // full ray, blue where you can land and red where you can't.
      if (state.aiming === src) {
        const hit = this.castTeleportRay(src);
        state.target = hit.end;
        state.targetY = hit.floorY;
        state.targetValid = hit.valid;
        this.app.drawLine(src.getOrigin(), hit.end, hit.valid ? RAY_COLOR_OK : RAY_COLOR_BAD, false);
        if (hit.onFloor) {
          this.teleportMarker.enabled = true;
          this.teleportMarker.setPosition(hit.end.x, hit.floorY + 0.01, hit.end.z);
          this.teleportMarkerMat.emissive = hit.valid ? RAY_COLOR_OK : RAY_COLOR_BAD;
          this.teleportMarkerMat.update();
        } else {
          this.teleportMarker.enabled = false;
        }
      } else {
        const end = new pc.Vec3().copy(src.getDirection()).mulScalar(0.5).add(src.getOrigin());
        this.app.drawLine(src.getOrigin(), end, RAY_COLOR_IDLE, false);
      }
    });

    // Controller unplugged / switched to hands mid-aim.
    if (state.aiming && !this.app.xr.input.inputSources.includes(state.aiming)) {
      this.resetTeleportAim();
    }
  }

  finishTeleport() {
    const { target, targetValid, targetY } = this.xrState;
    if (target && targetValid) this.teleportTo(target.x, target.z, targetY || 0);
    this.resetTeleportAim();
  }

  /**
   * Moves the play space so your head ends up above (x, z). The rig moves
   * by the head's offset, not to (x, z) itself, because you may have
   * walked around inside your real room.
   */
  teleportTo(x, z, floorY = 0) {
    if (!this.isInVR()) return;
    const head = this.camera.getPosition();
    const rig = this.xrRig.getPosition();
    // The rig sits on the floor you land on, so the headset's real height
    // above your room's floor puts your eyes at the right height there.
    this.xrRig.setPosition(rig.x + (x - head.x), floorY, rig.z + (z - head.z));
  }

  /** Turns the play space around your head (positive = left). */
  snapTurn(degrees) {
    if (!this.isInVR()) return;
    const head = this.camera.getPosition().clone();
    const rig = this.xrRig.getPosition().clone();
    const turn = new pc.Quat().setFromEulerAngles(0, degrees, 0);

    // Rotate the rig's offset from the head, so the head stays put.
    const offset = new pc.Vec3().sub2(rig, head);
    turn.transformVector(offset, offset);
    this.xrRig.setPosition(head.x + offset.x, 0, head.z + offset.z);
    this.xrRig.setRotation(new pc.Quat().mul2(turn, this.xrRig.getRotation()));
  }

  // ------------------------------------------------------------------
  // Scene save / load
  //
  // The scene file format lives in shared/scene/scene.schema.json. Assets
  // are saved as { source, id } refs, never URLs; the caller supplies a
  // resolveAssetUrl(ref) function to turn a ref back into a loadable URL.
  // ------------------------------------------------------------------

  /**
   * Builds a scene document from what's currently in the world.
   * @returns {{ scene: object, warnings: string[] }} warnings list anything
   *   that was left out (e.g. models uploaded from this computer).
   */
  serializeScene({ title } = {}) {
    const warnings = [];
    const entities = [];

    this.entities.forEach((record, id) => {
      const name = (record.name || id).slice(0, 60);
      if (record.part && !this.entities.has(record.part.of)) {
        warnings.push(`"${name}" came out of a place that isn't in this world any more, so it can't be saved.`);
        return;
      }
      if (!record.assetRef) {
        warnings.push(`"${name}" was added from this computer without keeping it, so it can't be saved. Add it again with "Keep in My things" ticked.`);
        return;
      }
      // Where it rests: a hop from a behaviour isn't saved.
      const p = this.behaviourRunner?.restingPosition(id) || record.entity.getPosition();
      const interactable = record.interactable;
      entities.push({
        id,
        name,
        type: record.type === 'environment' ? 'environment' : 'object',
        asset: { ...record.assetRef },
        position: [round4(p.x), round4(p.y), round4(p.z)],
        rotation: record.rotation.map(round4),
        baseScale: record.baseScale,
        scaleLevel: round4(record.scaleLevel),
        ...(record.vehicle ? { vehicle: record.vehicle } : {}),
        ...(record.part ? { part: { ...record.part } } : {}),
        ...(record.wander ? { wander: true } : {}),
        ...(record.movement ? { movement: { topSpeed: round4(record.movement.topSpeed), pickup: round4(record.movement.pickup) } } : {}),
        ...(record.behaviours?.length ? { behaviours: record.behaviours.map((r) => ({ ...r })) } : {}),
        ...(record.physics ? { physics: record.physics } : {}),
        ...(record.powers?.length ? { powers: [...record.powers] } : {}),
        interaction:
          interactable && interactable.action && record.type !== 'environment'
            ? { label: interactable.label, action: { ...interactable.action } }
            : null
      });
    });

    const { sky, ground } = this.environmentState;
    let savedSky = sky;
    if (sky.type === 'image' && !sky.asset) {
      warnings.push('The sky picture came from this computer, so it was not saved.');
      savedSky = { type: 'none' };
    }
    let savedGround = ground;
    if (ground.type === 'texture' && !ground.asset) {
      warnings.push('The ground picture came from this computer, so it was not saved.');
      savedGround = { type: 'color', color: rgbToHex(DEFAULT_GROUND_COLOR) };
    }

    const savedIds = new Set(entities.map((e) => e.id));
    const player =
      this.activePlayerId && savedIds.has(this.activePlayerId)
        ? { entityId: this.activePlayerId, view: this.playerView }
        : null;

    const scene = {
      version: CURRENT_SCENE_VERSION,
      meta: {
        title: (title || this.sceneMeta.title || 'My world').slice(0, 60),
        createdAt: this.sceneMeta.createdAt,
        updatedAt: new Date().toISOString()
      },
      environment: {
        sky: { ...savedSky },
        ground: { ...savedGround },
        lighting: { ...this.environmentState.lighting },
        ambience: { ...this.environmentState.ambience },
        weather: { ...this.environmentState.weather }
      },
      entities,
      player
    };

    // If this fails it's a bug in the editor, not something the user did.
    const check = validateScene(scene);
    if (!check.ok) {
      throw new Error('Could not save this world:\n' + check.errors.join('\n'));
    }
    return { scene, warnings };
  }

  /**
   * A small JPEG of the current view (for "My worlds"), taken right after
   * the next frame is drawn, while the picture is still in the canvas.
   * Resolves to a data: URL, or null if it can't be taken.
   */
  captureThumbnail(width = 320) {
    return new Promise((resolve) => {
      if (!this.app || !this.canvas) return resolve(null);
      let done = false;
      const finish = (value) => {
        if (!done) {
          done = true;
          resolve(value);
        }
      };
      this.app.once('frameend', () => {
        try {
          const src = this.canvas;
          const height = Math.max(1, Math.round((width * src.height) / src.width));
          const out = document.createElement('canvas');
          out.width = width;
          out.height = height;
          out.getContext('2d').drawImage(src, 0, 0, width, height);
          finish(out.toDataURL('image/jpeg', 0.72));
        } catch {
          finish(null);
        }
      });
      this.app.renderNextFrame = true;
      setTimeout(() => finish(null), 1500);
    });
  }

  /** Removes everything the user added and resets the sky, ground and light. */
  clearScene() {
    this.cancelPartPicking();
    this.clearActivePlayer();
    this.selectEntity(null);
    Array.from(this.entities.keys()).forEach((id) => this.removeEntity(id));
    this.setTerrainColor(DEFAULT_GROUND_COLOR);
    this.environmentState.lighting = { ...DEFAULT_LIGHTING };
    this.environmentState.ambience = { ...DEFAULT_AMBIENCE };
    this.applyAmbience();
    this.environmentState.weather = { type: 'clear' };
    this.weather?.setType('clear');
    this.ambience?.setWeather('clear');
    this.setDynamicSky(); // also applies the lighting
    this.activeInteractableId = null;
    this.activePrompt = null;
    this.activePromptKey = null;
    this.onInteractionPromptChange?.(null);
    this.resetHistory();
  }

  // ------------------------------------------------------------------
  // Undo, redo and duplicate
  //
  // The editor keeps snapshots of the world: what's in it (where, how
  // big, turned how, and its settings) and its sky, ground, light,
  // sound and weather. checkHistory looks for a change a few times a
  // second, and records one once it has settled: not in the middle of a
  // drag, nor while a model is loading. Undo and redo then change only
  // what differs between the world now and the snapshot, so a moved
  // car just moves back rather than the whole world reloading.
  //
  // Where the player, a driven vehicle or a wanderer is doesn't count as a
  // change (walking about isn't editing); everything else done while
  // playing does.
  // ------------------------------------------------------------------

  /** App passes in how to turn a saved { source, id } into a model URL (services/publish.js). */
  setAssetResolver(fn) {
    this.resolveAssetUrl = fn;
  }

  /** fn({ canUndo, canRedo, busy }) whenever any of them changes. */
  setHistoryChangeHandler(fn) {
    this.onHistoryChange = fn;
    this.emitHistory();
  }

  emitHistory() {
    const h = this.history;
    this.onHistoryChange?.({
      canUndo: !!h?.undo.length,
      canRedo: !!h?.redo.length,
      busy: !!h?.busy
    });
  }

  /** Forget all undo steps; what's here now is the starting point. */
  resetHistory() {
    if (this.history?.busy) return;
    this.history = { undo: [], redo: [], current: this.historySnapshot(), busy: false };
    this.historyTimer = 0;
    this.emitHistory();
  }

  /** Things whose position isn't part of the history: the player, the vehicle being driven and its driver, wanderers. */
  movingIds() {
    const ids = new Set();
    if (this.activePlayerId) ids.add(this.activePlayerId);
    if (this.driving) {
      ids.add(this.driving.vehicleId);
      ids.add(this.driving.driverId);
    }
    this.entities.forEach((record, id) => {
      if (record.wander) ids.add(id);
    });
    // Spinning or hopping because of a behaviour.
    this.behaviourRunner?.busyIds().forEach((id) => ids.add(id));
    return ids;
  }

  historySnapshot() {
    const entities = [];
    const extras = new Map(); // what can't go in JSON: a model from this computer, a part's pieces
    this.entities.forEach((record, id) => {
      // Where it rests: a hop from a behaviour isn't saved.
      const p = this.behaviourRunner?.restingPosition(id) || record.entity.getPosition();
      const interactable = record.interactable;
      entities.push({
        id,
        name: record.name || id,
        type: record.type === 'environment' ? 'environment' : 'object',
        assetRef: record.assetRef ? { ...record.assetRef } : null,
        position: [round4(p.x), round4(p.y), round4(p.z)],
        rotation: record.rotation.map(round4),
        baseScale: record.baseScale,
        scaleLevel: round4(record.scaleLevel),
        vehicle: record.vehicle || null,
        part: record.part ? { ...record.part } : null,
        wander: !!record.wander,
        movement: record.movement ? { ...record.movement } : null,
        behaviours: (record.behaviours || []).map((r) => ({ ...r })),
        physics: record.physics || null,
        powers: [...(record.powers || [])],
        interaction: interactable ? { label: interactable.label, action: interactable.action ? { ...interactable.action } : null } : null
      });
      extras.set(id, { localSource: record.localSource || null, partMembers: record.partMembers || null });
    });
    const env = this.environmentState;
    const environment = JSON.parse(JSON.stringify({
      sky: env.sky,
      ground: env.ground,
      lighting: env.lighting,
      ambience: env.ambience,
      weather: env.weather
    }));
    const state = { entities, environment };
    return { state, extras, key: this.historyKey(state) };
  }

  /** A string that's the same for two snapshots exactly when nothing that counts has changed. */
  historyKey(state, moving = this.movingIds()) {
    return JSON.stringify({
      environment: state.environment,
      entities: state.entities.map((e) => (moving.has(e.id) ? { ...e, position: null, rotation: null } : e))
    });
  }

  checkHistory(dt) {
    this.historyTimer = (this.historyTimer || 0) + dt;
    if (this.historyTimer < HISTORY_CHECK_EVERY) return;
    this.historyTimer = 0;
    this.recordHistory();
  }

  /** Records the world as an undo step if it has changed and settled. Returns true if it did. */
  recordHistory() {
    const h = this.history;
    if (!h || h.busy || this.readOnly || this.pendingLoads > 0 || this.pointer?.down || this.partPick) return false;
    const now = this.historySnapshot();
    // Something that just stopped moving (the player, when playing ends)
    // counts from where it stopped, not from where it was last recorded.
    const moving = this.movingIds();
    (h.moving || new Set()).forEach((id) => {
      if (moving.has(id)) return;
      const then = h.current.state.entities.find((e) => e.id === id);
      const here = now.state.entities.find((e) => e.id === id);
      if (then && here) Object.assign(then, { position: here.position, rotation: here.rotation });
    });
    h.moving = moving;
    if (now.key === this.historyKey(h.current.state, moving)) {
      // Nothing that counts has changed, but keep where moving things are
      // now, so stopping playing doesn't look like a change.
      h.current = now;
      return false;
    }
    h.undo.push(h.current);
    if (h.undo.length > HISTORY_LIMIT) h.undo.shift();
    h.redo = [];
    h.current = now;
    this.emitHistory();
    return true;
  }

  canUndo() {
    return !!this.history?.undo.length;
  }

  canRedo() {
    return !!this.history?.redo.length;
  }

  /** Back one change. Resolves to { ok, warnings }. */
  undo() {
    return this.stepHistory('undo');
  }

  /** Forward again, after undo. */
  redo() {
    return this.stepHistory('redo');
  }

  async stepHistory(direction) {
    const h = this.history;
    if (!h || h.busy) return { ok: false, warnings: [] };
    // A change made a moment ago might not be recorded yet.
    this.recordHistory();
    const from = direction === 'undo' ? h.undo : h.redo;
    const to = direction === 'undo' ? h.redo : h.undo;
    if (!from.length) return { ok: false, warnings: [] };
    const target = from.pop();
    to.push(h.current);
    h.busy = true;
    this.emitHistory();
    let warnings = [];
    try {
      warnings = await this.restoreSnapshot(target);
    } finally {
      h.busy = false;
      h.current = this.historySnapshot();
      this.emitHistory();
    }
    return { ok: true, warnings };
  }

  /** Changes the world to match a snapshot, touching only what differs. Resolves to a list of warnings. */
  async restoreSnapshot({ state, extras }) {
    const warnings = [];
    const want = new Map(state.entities.map((e) => [e.id, e]));
    const sameModel = (record, e) =>
      (record.type === 'environment' ? 'environment' : 'object') === e.type &&
      JSON.stringify(record.assetRef || null) === JSON.stringify(e.assetRef) &&
      (record.localSource || null) === (extras.get(e.id)?.localSource || null) &&
      JSON.stringify(record.part ? { ...record.part, flip: 0 } : null) === JSON.stringify(e.part ? { ...e.part, flip: 0 } : null);

    // Environments that will be loaded again come back whole, so whatever
    // was taken out of them has to be taken out again too.
    const reloading = new Set(
      state.entities
        .filter((e) => e.type === 'environment' && !(this.entities.has(e.id) && sameModel(this.entities.get(e.id), e)))
        .map((e) => e.id)
    );

    // 1. Take away what isn't in the snapshot (or is a different model now).
    // Taken-out parts go back into their environment.
    for (const [id, record] of Array.from(this.entities)) {
      const e = want.get(id);
      const keep = e && sameModel(record, e) && !(record.part && reloading.has(record.part.of));
      if (keep) continue;
      const env = record.part && this.entities.get(record.part.of);
      const members = record.partMembers;
      this.removeEntity(id);
      if (env && members && !reloading.has(record.part.of)) {
        putBackInEnvironment(this.app, env.entity, members);
        env.collision = null;
      }
    }

    // 2. Sky, ground, light, sound and weather.
    await this.restoreEnvironment(state.environment, warnings);

    // 3. Bring back what's missing: models first (all at once), then parts
    // in the order they were taken.
    const missing = state.entities.filter((e) => !this.entities.has(e.id));
    await Promise.all(
      missing.filter((e) => !e.part).map(async (e) => {
        const url = extras.get(e.id)?.localSource || this.resolveAssetUrl?.(e.assetRef);
        if (!url) {
          warnings.push(`"${e.name}" couldn't be brought back.`);
          return;
        }
        try {
          await this.loadGlbAsset(e.id, url, e.position, {
            name: e.name,
            type: e.type,
            assetRef: e.assetRef,
            autoSelect: false,
            exact: true
          });
          this.entities.get(e.id).baseScale = e.baseScale;
        } catch {
          warnings.push(`"${e.name}" couldn't be brought back.`);
        }
      })
    );
    missing.filter((e) => e.part).forEach((e) => {
      const env = this.entities.get(e.part.of);
      const members = extras.get(e.id)?.partMembers;
      if (!env) return;
      // If it was removed rather than put back, its pieces are still out.
      if (members && !reloading.has(e.part.of)) putBackInEnvironment(this.app, env.entity, members);
      const { mesh, triangle } = e.part;
      if (!this.takeOutPart(e.part.of, { mesh, triangle }, e.part.reach, { id: e.id, name: e.name, flip: e.part.flip })) {
        warnings.push(`"${e.name}" couldn't be taken out of its place again.`);
      }
    });

    // 4. Put everything where it was, with the settings it had.
    const moving = this.movingIds();
    state.entities.forEach((e) => {
      const record = this.entities.get(e.id);
      if (!record) return;
      record.name = e.name;
      if (!moving.has(e.id)) {
        record.baseScale = e.baseScale;
        record.entity.setPosition(...e.position);
        this.setEntityRotation(e.id, e.rotation);
        this.setEntityScaleLevel(e.id, e.scaleLevel);
      }
      if (record.type !== 'environment') {
        if ((record.vehicle || null) !== e.vehicle) this.setVehicle(e.id, e.vehicle);
        if (!!record.wander !== e.wander) this.setWander(e.id, e.wander);
        if (e.movement) this.setMovement(e.id, e.movement);
        else record.movement = null;
        if (JSON.stringify(record.behaviours || []) !== JSON.stringify(e.behaviours || [])) this.setBehaviours(e.id, e.behaviours || []);
        if ((record.physics || null) !== (e.physics || null)) this.setPhysics(e.id, e.physics);
        if (JSON.stringify(record.powers || []) !== JSON.stringify(e.powers || [])) this.setPowers(e.id, e.powers || []);
      }
      const interaction = record.interactable ? { label: record.interactable.label, action: record.interactable.action ? { ...record.interactable.action } : null } : null;
      if (JSON.stringify(interaction) !== JSON.stringify(e.interaction)) {
        if (e.interaction) this.setInteractable(e.id, e.interaction);
        else this.clearInteractable(e.id);
      }
      if (record.part && !!record.part.flip !== !!e.part?.flip) this.setPartFlip(e.id, !!e.part.flip);
      record.collision = record.type === 'environment' ? record.collision : null;
    });

    // Same order as before, so the Things list doesn't shuffle.
    const ordered = new Map();
    state.entities.forEach((e) => {
      if (this.entities.has(e.id)) ordered.set(e.id, this.entities.get(e.id));
    });
    this.entities.forEach((record, id) => {
      if (!ordered.has(id)) ordered.set(id, record);
    });
    this.entities = ordered;

    if (this.selectedId && !this.entities.has(this.selectedId)) this.selectEntity(null);
    else if (this.selectedId) this.emitTransform(this.selectedId);
    this.emitEntitiesChange();
    return warnings;
  }

  async restoreEnvironment(target, warnings) {
    const now = this.environmentState;
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    if (!same(now.sky, target.sky)) {
      const sky = target.sky;
      if (sky.type === 'dynamic') this.setDynamicSky();
      else if (sky.type === 'none') this.clearSkybox();
      else if (sky.type === 'gradient') this.setSkyboxGradient(sky.top, sky.bottom);
      else if (sky.type === 'image' && sky.asset) {
        const url = this.resolveAssetUrl?.(sky.asset);
        if (url) {
          await this.setSkyboxImage(url, { flipV: !!sky.flipV, assetRef: sky.asset }).catch(() =>
            warnings.push('The sky picture could not be brought back.')
          );
        }
      } else {
        // A picture from this computer that wasn't kept: it can't be loaded again.
        warnings.push('The sky picture from your computer can\'t be brought back; add it again.');
      }
    }
    if (!same(now.ground, target.ground)) {
      const ground = target.ground;
      if (ground.type === 'color') this.setTerrainColor(hexToRgb(ground.color));
      else if (ground.asset) {
        const url = this.resolveAssetUrl?.(ground.asset);
        if (url) {
          await this.setTerrainTexture(url, ground.tiling, { assetRef: ground.asset }).catch(() =>
            warnings.push('The ground picture could not be brought back.')
          );
        }
      } else {
        warnings.push('The ground picture from your computer can\'t be brought back; add it again.');
      }
    }
    if (!same(now.ambience, target.ambience)) {
      this.environmentState.ambience = { ...target.ambience };
      this.applyAmbience();
    }
    if (!same(now.weather, target.weather)) this.setWeather(target.weather.type);
    if (!same(now.lighting, target.lighting)) this.environmentState.lighting = { ...target.lighting };
    this.applyLighting();
  }

  /**
   * Puts a different model in place of a thing, keeping its id, name,
   * place, size, turn and settings: used to swap a still character for its
   * moving ("rigged") version. If it was the player or selected, it still
   * is. Undo history is rewritten as if it had always been the new model,
   * so the swap isn't a step of its own. Resolves to true if it was swapped.
   */
  async swapModel(assetId, source, assetRef) {
    const record = this.entities.get(assetId);
    if (!record || record.part || record.type === 'environment') return false;
    const oldRef = JSON.stringify(record.assetRef || null);

    // Load the new one first, under a temporary id, so a failed load leaves
    // the old one alone and the old one carries on meanwhile.
    const tempId = `${assetId}__swap`;
    const start = record.entity.getPosition();
    await this.loadGlbAsset(tempId, source, [start.x, start.y, start.z], {
      name: record.name,
      type: 'object',
      assetRef,
      autoSelect: false,
      exact: true,
      quiet: true // App shows "learning to move" for this
    });
    const fresh = this.entities.get(tempId);
    this.entities.delete(tempId);
    const stillHere = this.entities.get(assetId) === record && JSON.stringify(record.assetRef || null) === oldRef;
    // A driver sitting in a car is out of sight; leave it be.
    const inCar = this.driving && (this.driving.driverId === assetId || this.driving.vehicleId === assetId);
    if (!fresh || !stillHere || inCar) {
      fresh?.entity.destroy();
      return false;
    }

    // Where it is and how it's turned now (it may have walked on meanwhile),
    // and as tall as it is now.
    const before = this.getWorldAabb(record.entity);
    const p = record.entity.getPosition();
    fresh.entity.setPosition(p.x, p.y, p.z);
    fresh.rotation = [...record.rotation];
    fresh.scaleLevel = record.scaleLevel;
    const apply = () => {
      const factor = levelToFactor(fresh.scaleLevel);
      fresh.entity.setLocalScale(fresh.baseScale * factor, fresh.baseScale * factor, fresh.baseScale * factor);
      const q = new pc.Quat().setFromEulerAngles(fresh.rotation[0], fresh.rotation[1], fresh.rotation[2]);
      fresh.entity.setLocalRotation(q.mul(fresh.baseRotation));
    };
    apply();
    const after = this.getWorldAabb(fresh.entity);
    if (before && after && after.halfExtents.y > 1e-6) {
      fresh.baseScale *= before.halfExtents.y / after.halfExtents.y;
      apply();
    }
    const placed = this.getWorldAabb(fresh.entity);
    if (before && placed) {
      // Feet where the old feet were.
      fresh.entity.setPosition(p.x, p.y + (before.center.y - before.halfExtents.y) - (placed.center.y - placed.halfExtents.y), p.z);
    }

    // Everything else about it carries over.
    fresh.name = record.name;
    fresh.interactable = record.interactable;
    fresh.movement = record.movement;
    fresh.vehicle = record.vehicle;
    fresh.behaviours = record.behaviours;
    fresh.living = record.living;
    fresh.physics = record.physics;
    fresh.powers = record.powers;
    fresh.wanderState = null;

    // The swap itself: same id, same place in the list. The player and the
    // selection simply point at the new model now.
    this.entities.set(assetId, fresh);
    record.entity.destroy();
    this.vertical = this.activePlayerId === assetId ? null : this.vertical;
    if (this.selectedId === assetId) this.emitTransform(assetId);

    // Undo history: it was always this model, so the swap isn't a step.
    const h = this.history;
    if (h) {
      const patch = (snap) => {
        snap.state.entities.forEach((e) => {
          if (e.id === assetId && JSON.stringify(e.assetRef) === oldRef) {
            e.assetRef = assetRef ? { ...assetRef } : null;
            e.baseScale = fresh.baseScale;
          }
        });
        snap.key = this.historyKey(snap.state);
      };
      h.undo.forEach(patch);
      h.redo.forEach(patch);
      // Where it stands now, too: putting the new feet where the old ones
      // were can move it a hair, and that isn't a change to undo either.
      const here = h.current.state.entities.find((e) => e.id === assetId);
      if (here) {
        const q = fresh.entity.getPosition();
        here.position = [round4(q.x), round4(q.y), round4(q.z)];
      }
      patch(h.current);
    }
    this.emitEntitiesChange();
    return true;
  }

  /**
   * A copy of a placed object, next to it, with the same size, turn and
   * settings. Resolves to the copy's id (and selects it), or null for
   * something that can't be copied: an environment, or a thing taken out
   * of one (its model is the whole place).
   */
  async duplicateEntity(assetId) {
    const record = this.entities.get(assetId);
    if (!record || record.type === 'environment' || record.part) return null;
    const source = record.localSource || this.resolveAssetUrl?.(record.assetRef);
    if (!source) return null;

    const box = this.getWorldAabb(record.entity);
    const p = record.entity.getPosition();
    const step = box ? box.halfExtents.x * 2 + 0.5 : 2;
    const spot = this.snapToGrid(p.x + step, p.z);
    const id = `obj_${Date.now()}_${Math.floor(Math.random() * 1e4)}`;

    const names = new Set(Array.from(this.entities.values(), (r) => r.name));
    const base = (record.name || 'Thing').replace(/ \d+$/, '');
    let n = 2;
    while (names.has(`${base} ${n}`)) n += 1;

    await this.loadGlbAsset(id, source, [spot.x, p.y, spot.z], {
      name: `${base} ${n}`,
      type: 'object',
      assetRef: record.assetRef ? { ...record.assetRef } : null,
      autoSelect: false,
      exact: true
    });
    const copy = this.entities.get(id);
    copy.baseScale = record.baseScale;
    this.setEntityRotation(id, record.rotation);
    this.setEntityScaleLevel(id, record.scaleLevel);
    if (record.vehicle) this.setVehicle(id, record.vehicle);
    if (record.movement) this.setMovement(id, record.movement);
    if (record.wander) this.setWander(id, true);
    if (record.behaviours?.length) this.setBehaviours(id, record.behaviours);
    if (record.physics) this.setPhysics(id, record.physics);
    if (record.powers?.length) this.setPowers(id, record.powers);
    if (record.interactable) this.setInteractable(id, { ...record.interactable });
    this.resolveObjectOverlap(id);
    this.emitEntitiesChange();
    this.selectEntity(id);
    return id;
  }

  /**
   * Replaces the current world with a saved one.
   * @param {object} doc - parsed scene file
   * @param {(ref: {source: string, id: string}) => string|null} resolveAssetUrl
   * @returns {Promise<{ warnings: string[] }>}
   */
  async loadScene(doc, resolveAssetUrl) {
    const scene = migrateScene(doc);
    const check = validateScene(scene);
    if (!check.ok) {
      throw new Error('This file is not a valid world:\n' + check.errors.join('\n'));
    }

    const warnings = [];
    this.clearScene();

    // Sky
    const { sky, ground } = scene.environment;
    if (sky.type === 'none') {
      this.clearSkybox();
    } else if (sky.type === 'dynamic') {
      this.environmentState.sky = { type: 'dynamic' }; // drawn by applyLighting below
    } else if (sky.type === 'gradient') {
      this.setSkyboxGradient(sky.top, sky.bottom);
    } else if (sky.type === 'image') {
      const url = resolveAssetUrl(sky.asset);
      if (url) {
        await this.setSkyboxImage(url, { flipV: !!sky.flipV, assetRef: sky.asset }).catch(() =>
          warnings.push('The sky picture could not be loaded.')
        );
      } else {
        warnings.push('The sky picture is missing.');
      }
    }

    // Ground
    if (ground.type === 'color') {
      this.setTerrainColor(hexToRgb(ground.color));
    } else {
      const url = resolveAssetUrl(ground.asset);
      if (url) {
        await this.setTerrainTexture(url, ground.tiling, { assetRef: ground.asset }).catch(() =>
          warnings.push('The ground picture could not be loaded.')
        );
      } else {
        warnings.push('The ground picture is missing.');
      }
    }

    // Sun & moon
    this.environmentState.lighting = { ...scene.environment.lighting };
    // Worlds saved before life and sound existed get them too.
    this.environmentState.ambience = { ...DEFAULT_AMBIENCE, ...(scene.environment.ambience || {}) };
    this.applyAmbience();
    this.environmentState.weather = { type: scene.environment.weather?.type || 'clear' };
    this.weather?.setType(this.environmentState.weather.type);
    this.ambience?.setWeather(this.environmentState.weather.type);
    this.applyLighting();

    // Entities, loaded in parallel; one bad model doesn't stop the rest.
    const applySaved = (e) => {
      if (e.interaction) {
        this.setInteractable(e.id, { label: e.interaction.label, action: e.interaction.action });
      }
      if (e.vehicle) this.setVehicle(e.id, e.vehicle);
      if (e.movement) this.setMovement(e.id, e.movement);
      if (e.wander) this.setWander(e.id, true);
      if (e.behaviours) this.setBehaviours(e.id, e.behaviours);
      if (e.physics) this.setPhysics(e.id, e.physics);
      if (e.powers) this.setPowers(e.id, e.powers);
    };
    const results = await Promise.allSettled(
      scene.entities.filter((e) => !e.part).map(async (e) => {
        const url = resolveAssetUrl(e.asset);
        if (!url) throw new Error(`"${e.name}" is missing from the library.`);
        await this.loadGlbAsset(e.id, url, e.position, {
          name: e.name,
          type: e.type,
          assetRef: e.asset,
          autoSelect: false,
          exact: true
        });
        const record = this.entities.get(e.id);
        record.baseScale = e.baseScale;
        this.setEntityRotation(e.id, e.rotation);
        this.setEntityScaleLevel(e.id, e.scaleLevel);
        applySaved(e);
      })
    );
    // Things taken out of environments: take them out again, in the order
    // they were taken (each one changes what's left), then put them where
    // they were.
    const partResults = scene.entities.filter((e) => e.part).map((e) => {
      const { of, mesh, triangle, reach, flip } = e.part;
      if (!this.takeOutPart(of, { mesh, triangle }, reach, { id: e.id, name: e.name, flip })) {
        return { status: 'rejected', reason: new Error(`"${e.name}" could not be taken out of its place again.`) };
      }
      const record = this.entities.get(e.id);
      record.entity.setPosition(...e.position);
      this.setEntityRotation(e.id, e.rotation);
      this.setEntityScaleLevel(e.id, e.scaleLevel);
      applySaved(e);
      return { status: 'fulfilled' };
    });
    // Models finish loading in any order; put them back in saved order so
    // saving the same world twice gives the same file.
    const loaded = new Map();
    scene.entities.forEach((e) => {
      if (this.entities.has(e.id)) loaded.set(e.id, this.entities.get(e.id));
    });
    this.entities = loaded;
    this.emitEntitiesChange();

    const ordered = scene.entities.filter((e) => !e.part).concat(scene.entities.filter((e) => e.part));
    results.concat(partResults).forEach((r, i) => {
      if (r.status === 'rejected') {
        warnings.push(r.reason?.message || `"${ordered[i].name}" could not be loaded.`);
      }
    });

    // Player
    if (scene.player) {
      this.setPlayerView(scene.player.view);
      if (!this.setActivePlayer(scene.player.entityId)) {
        warnings.push('The player object could not be loaded.');
      }
    }

    this.sceneMeta = { title: scene.meta.title, createdAt: scene.meta.createdAt };
    // A world just opened starts with nothing to undo.
    this.resetHistory();
    return { warnings };
  }

  // ------------------------------------------------------------------
  // Cleanup
  // ------------------------------------------------------------------

  /** 'rich' or 'simple' (see graphics.js). VR is always drawn simple. */
  setGraphics(level) {
    this.graphics?.setLevel(level);
  }

  getGraphics() {
    return this.graphics?.level || 'rich';
  }

  destroy() {
    this.behaviourRunner?.destroy();
    this.behaviourRunner = null;
    this.superpowers?.destroy();
    this.superpowers = null;
    this.graphics?.destroy();
    this.graphics = null;
    this.ambience?.destroy();
    this.ambience = null;
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.collisionWorker?.terminate();
    this.collisionWorker = null;
    if (this.resizeHandler) {
      window.removeEventListener('resize', this.resizeHandler);
    }
    if (this.onInteractKeyDown) {
      window.removeEventListener('keydown', this.onInteractKeyDown);
    }
    if (this.canvas) {
      this.canvas.removeEventListener('pointerdown', this.onPointerDown);
      this.canvas.removeEventListener('pointermove', this.onPointerMove);
      this.canvas.removeEventListener('pointerup', this.onPointerUp);
      this.canvas.removeEventListener('pointercancel', this.onPointerUp);
      this.canvas.removeEventListener('wheel', this.onWheel);
      this.canvas.removeEventListener('contextmenu', this.onContextMenu);
    }
    if (this.skybox) {
      this.skybox.destroy();
      this.skybox = null;
    }
    if (this.celestial) {
      this.celestial.destroy();
      this.celestial = null;
    }
    if (this.gradientTexture) {
      this.gradientTexture.destroy();
      this.gradientTexture = null;
    }
    if (this.app?.xr && this.onXRStart) {
      if (this.app.xr.active) this.app.xr.end();
      this.app.xr.off('start', this.onXRStart);
      this.app.xr.off('end', this.onXREnd);
      this.app.xr.off('available', this.onXRAvailable);
      this.app.xr.input.off('selectstart', this.onXRSelectStart);
      this.app.xr.input.off('selectend', this.onXRSelectEnd);
      this.app.xr.input.off('squeezestart', this.onXRSqueeze);
    }
    if (this.app) {
      if (this.updateHandler) this.app.off('update', this.updateHandler);
      this.app.destroy();
      this.app = null;
    }
    this.entities.clear();
    this.selectedId = null;
  }
}