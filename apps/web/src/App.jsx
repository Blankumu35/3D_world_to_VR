import React, { useState, useRef, useCallback, useEffect, useMemo } from 'react';
import { Canvas3D } from './components/Editor/Canvas3D';
import { AssetLibraryPanel } from './components/Editor/AssetLibraryPanel';
import { TransformPanel } from './components/Editor/TransformPanel';
import { SceneListPanel } from './components/Editor/SceneListPanel';
import { EnvironmentPanel } from './components/Editor/EnvironmentPanel';
import { ScenePanel } from './components/Editor/ScenePanel';
import { WelcomeDialog } from './components/Editor/WelcomeDialog';
import { Tour } from './components/Editor/Tour';
import { LoadingPanel } from './components/Editor/LoadingPanel';
import { RestorePrompt } from './components/Editor/RestorePrompt';
import { SidePanel } from './components/Editor/SidePanel';
import { ViewInVRDialog } from './components/Editor/ViewInVRDialog';
import { PromptPanel } from './components/Generator/PromptPanel';
import { GuidePanel } from './components/Guide/GuidePanel';
import { WorldsDialog } from './components/Editor/WorldsDialog';
import { saveWorld, getWorld, readCurrentWorldId, writeCurrentWorldId } from './services/worlds';
import { generatedModelUrl, startRig, waitForJob } from './services/generate';
import { resolveAssetUrl } from './services/publish';
import { keepInLibrary, saveLinkToLibrary } from './services/library';
import {
  writeAutosave,
  readAutosave,
  clearAutosave,
  isEmptyScene,
  sceneFingerprint
} from './services/autosave';
//import { InteractableControls } from './components/Editor/InteractableControls';
import { CharacterControls } from './components/Controls/CharacterControls';
import { DEFAULT_JUMP_HEIGHT } from './playcanvas/AppManager';
import { PlayerModePanel } from './components/Controls/PlayerModePanel';
import { InteractionHud } from './components/Controls/InteractionHud';
//import { InteractionHint } from './components/Controls/InteractionHint';

// How often to check whether the world changed and needs autosaving. The
// check is cheap (serialize + string compare), and nothing is written when
// nothing changed.
const AUTOSAVE_INTERVAL_MS = 3000;

const DEFAULT_TITLE = 'My world';
const JUMP_HEIGHT_KEY = 'vr-world-builder.jump-height';

/** Downloads a world as a .world.json file (used when the server is off). */
function downloadWorldFile(scene) {
  const blob = new Blob([JSON.stringify(scene, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = (scene.meta.title.replace(/[^a-z0-9]+/gi, '-').toLowerCase() || 'world') + '.world.json';
  link.click();
  URL.revokeObjectURL(url);
}

/** The jump height chosen last time in this browser (metres). */
function readJumpHeight() {
  try {
    return Number(localStorage.getItem(JUMP_HEIGHT_KEY)) || DEFAULT_JUMP_HEIGHT;
  } catch {
    return DEFAULT_JUMP_HEIGHT;
  }
}
const DEFAULT_LIGHTING = { timeOfDay: 12, shadows: true };

export function App() {
  const engineRef = useRef(null);
  const [isImporting, setIsImporting] = useState(false);
  const [selection, setSelection] = useState(null);
  // Bumped after "Save to My things" so the left panel reloads its list.
  const [libraryVersion, setLibraryVersion] = useState(0);
  // The guide character's chat (components/Guide/GuidePanel), also opened
  // by pressing E next to a Guide placed in the world.
  const [guideOpen, setGuideOpen] = useState(false);
  // "My worlds": which saved world is on screen (so Save updates it), the
  // Open world dialog, and when this world was last saved.
  const [currentWorldId, setCurrentWorldIdState] = useState(readCurrentWorldId);
  const [worldsOpen, setWorldsOpen] = useState(false);
  const [lastSaved, setLastSaved] = useState(null);
  const setCurrentWorldId = (id) => {
    setCurrentWorldIdState(id);
    writeCurrentWorldId(id);
  };

  // Everything in the world, for the "Things" list. AppManager pushes a
  // fresh copy whenever something is added, removed, renamed or becomes
  // the player (see setEntitiesChangeHandler), so this never goes stale.
  const [sceneItems, setSceneItems] = useState([]); // AppManager.listSceneItems()
  // Objects (not environments), for the "choose your player" dropdown.
  const placedObjects = useMemo(
    () => sceneItems.filter((i) => i.type !== 'environment').map(({ id, name }) => ({ id, name })),
    [sceneItems]
  );
  const [playerEntityId, setPlayerEntityId] = useState(null);
  const [playerView, setPlayerView] = useState('third-person');
  // Maximum jump height in metres (Player tab slider), remembered in this browser.
  const [jumpHeight, setJumpHeight] = useState(readJumpHeight);
  const [worldTitle, setWorldTitle] = useState(DEFAULT_TITLE);
  // Mirrors AppManager.environmentState.lighting for the Sun & moon controls.
  const [lighting, setLighting] = useState(DEFAULT_LIGHTING);
  // 'dynamic' | 'gradient' | 'image' | 'none' — mirrors the engine's sky.
  const [skyType, setSkyType] = useState('dynamic');
  // Which tab of the right-hand SidePanel is open: 'world' | 'object' | 'player'.
  const [sideTab, setSideTab] = useState('world');
  // "View in VR" dialog (see components/Editor/ViewInVRDialog).
  const [vrDialogOpen, setVrDialogOpen] = useState(false);

  // ---- Autosave state ----
  // restoreOffer: the autosaved { savedAt, scene } waiting for the user to
  // choose "Carry on" or "Start new" (null when there's nothing to offer).
  // autosaveReadyRef stays false until that choice is made, so the empty
  // starting scene can't overwrite the autosave before the user decides.
  // busyRef pauses autosave while a world is being loaded, so a half-loaded
  // world is never saved over a complete one.
  const [restoreOffer, setRestoreOffer] = useState(null);
  const [lastAutosave, setLastAutosave] = useState(null);
  const autosaveReadyRef = useRef(false);
  const busyRef = useRef(false);
  const lastFingerprintRef = useRef(null);
  const worldTitleRef = useRef(worldTitle);
  useEffect(() => {
    worldTitleRef.current = worldTitle;
  }, [worldTitle]);

  // Interaction HUD: `interactionPrompt` mirrors AppManager's nearest
  // in-range interactable ({ id, label } | null); `interactionMessage` is a
  // brief "you did the thing" toast shown after E is actually pressed (see
  // the interaction handler wired up in handleEngineReady below).
  const [interactionPrompt, setInteractionPrompt] = useState(null);
  const [interactionMessage, setInteractionMessage] = useState(null);
  // { vehicleName, driverName } while a character is driving, else null.
  const [driving, setDriving] = useState(null);
  const [leftTab, setLeftTab] = useState('add');
  // Side columns can be folded away to a thin strip; remembered in this browser.
  const [collapsed, setCollapsed] = useState(readCollapsed);
  const setSideCollapsed = (side, value) =>
    setCollapsed((prev) => {
      const next = { ...prev, [side]: value };
      try {
        localStorage.setItem(COLLAPSED_KEY, JSON.stringify(next));
      } catch {
        // storage blocked: it just won't be remembered
      }
      return next;
    });
  // Picking something to take out of an environment (see
  // AppManager.startPartPicking): { envId, envName, reach, found, error } | null.
  const [partPick, setPartPick] = useState(null);
  // Birds and nature sounds ({ birds, sounds, volume }), mirrored from the engine.
  const [ambience, setAmbienceState] = useState(null);
  const [weather, setWeatherState] = useState('clear');
  // Undo/redo: { canUndo, canRedo, busy }, from the engine's history.
  const [history, setHistory] = useState({ canUndo: false, canRedo: false, busy: false });
  // Choosing a world to start from: null, 'first' (first visit) or 'new' (New).
  const [welcome, setWelcome] = useState(null);
  const [tourOpen, setTourOpen] = useState(false);
  // What's loading right now, for the panel over the 3D view (LoadingPanel).
  const [loadingItems, setLoadingItems] = useState([]);
  // How heavy the world is for a headset (WeightMeter in the top bar).
  const [worldWeight, setWorldWeight] = useState(null);
  // 'rich' | 'simple': how the 3D view is drawn on this computer (graphics.js).
  const [graphics, setGraphicsState] = useState(readGraphics);
  // The current player's (or driven vehicle's) top speed and pick-up, and
  // how fast it's going right now ({ speed, boost }).
  const [playerMovement, setPlayerMovement] = useState(null);
  const [speedInfo, setSpeedInfo] = useState(null);
  const interactionMessageTimeoutRef = useRef(null);

  const handleEngineReady = useCallback((engineInstance) => {
    engineRef.current = engineInstance;
    engineInstance.setJumpHeight(readJumpHeight());
    // Development only: lets automated browser tests read the engine.
    if (import.meta.env.DEV) window.__engine = engineInstance;
    // setInteractionPromptHandler is a plain setter on AppManager rather
    // than one of Canvas3D's constructor-time callbacks (onSelectionChange
    // etc.) — wiring it here, right where engineRef itself is captured,
    // means Canvas3D never needs to know this feature exists.
    engineInstance.setInteractionPromptHandler(setInteractionPrompt);
    engineInstance.setPartPickHandler(setPartPick);
    setAmbienceState(engineInstance.getAmbience());
    setWeatherState(engineInstance.getWeather());
    engineInstance.setAssetResolver(resolveAssetUrl);
    if (readGraphics()) engineInstance.setGraphics(readGraphics());
    setGraphicsState(engineInstance.getGraphics());
    engineInstance.setHistoryChangeHandler(setHistory);
    engineInstance.setLoadingHandler(setLoadingItems);
    engineInstance.setSpeedChangeHandler(setSpeedInfo);
    engineInstance.setDrivingChangeHandler((d) => {
      setDriving(d);
      // The Things panel shows the car's "being driven" state.
      setSelection((prev) => (prev ? engineInstance.getTransform(prev.id) : prev));
    });
    engineInstance.setEntitiesChangeHandler(setSceneItems);
    // Interactions are saved as data ({ type, ... }); this decides what each
    // type does when the player presses E.
    engineInstance.setInteractionHandler((id, action) => {
      if (action?.type === 'message') showInteractionMessage(action.text);
      if (action?.type === 'guide') setGuideOpen(true);
    });

    // Offer to restore the last autosaved world, if there's one worth
    // offering. Otherwise autosave can start straight away.
    const saved = readAutosave();
    if (saved && !isEmptyScene(saved.scene)) {
      setRestoreOffer(saved);
    } else {
      clearAutosave();
      autosaveReadyRef.current = true;
      if (!readWelcomed()) setWelcome('first');
    }
  }, []);

  // ---- Autosave loop ----
  // Polls rather than hooking every engine change (drag, rotate, sky, ...):
  // one place to maintain, and it can't miss a change some future feature
  // forgets to report. Also saves immediately when the tab is hidden or the
  // page is closing, so a refresh straight after a change isn't lost.
  useEffect(() => {
    const autosaveNow = () => {
      const engine = engineRef.current;
      if (!engine || !autosaveReadyRef.current || busyRef.current) return;
      let scene;
      try {
        ({ scene } = engine.serializeScene({ title: worldTitleRef.current }));
      } catch (err) {
        console.warn('Autosave skipped:', err);
        return;
      }
      const fingerprint = sceneFingerprint(scene);
      if (fingerprint === lastFingerprintRef.current) return;
      if (writeAutosave(scene)) {
        lastFingerprintRef.current = fingerprint;
        setLastAutosave(new Date());
      }
    };

    const intervalId = window.setInterval(autosaveNow, AUTOSAVE_INTERVAL_MS);
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') autosaveNow();
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('pagehide', autosaveNow);

    return () => {
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('pagehide', autosaveNow);
    };
  }, []);

  // Fired when the user clicks an object (or empty space) in the scene
  const handleSelectionChange = useCallback((sel) => {
    setSelection(sel);
  }, []);

  // Clicking an object (or adding one) opens the Object tab so its controls
  // are right there. Keyed on the id, so dragging the same object (which
  // updates `selection` constantly) doesn't keep yanking the tab back.
  const selectedId = selection?.id ?? null;
  useEffect(() => {
    if (selectedId) setSideTab('object');
  }, [selectedId]);

  // Fired while dragging or rotating, so the panel stays in sync
  const handleTransformChange = useCallback((transform) => {
    setSelection((prev) => (prev && prev.id === transform.id ? transform : prev));
  }, []);

  // Fired by AppManager whenever the active player changes — including from
  // under us, e.g. focusOn() or removeEntity() stepping out of player mode
  // on their own. This is the single source of truth for playerEntityId;
  // the panel's own actions (below) don't set it directly.
  const handlePlayerChange = useCallback((id) => {
    setPlayerEntityId(id);
  }, []);

  // Turns a canvas-relative screen point into a world-space drop position by
  // raycasting from the camera through that point onto the y=0 ground plane
  // (AppManager.screenToPlane). Environments always go at the origin — they
  // aren't meant to be dropped at an arbitrary spot the way a small object is.
  // Where a new thing goes: on the surface under the cursor when it's
  // dropped (a table, a floor in a place, the top of another thing), or on
  // the floor in the middle of the view when its card is clicked. Places
  // always go in the middle of the world. Returns { position, dropAt }.
  const resolveDropPosition = (engine, screenPos, isEnvironment) => {
    if (isEnvironment) return { position: [0, 0, 0], dropAt: null };
    const canvas = engine.canvas;
    const spot = screenPos
      ? engine.surfaceAt(screenPos.x, screenPos.y)
      : engine.surfaceAt(canvas.clientWidth / 2, canvas.clientHeight * 0.6, null, { objects: false });
    if (spot) return { position: [spot.x, spot.y, spot.z], dropAt: spot };

    // Looking at the sky: small random spread so repeated clicks don't
    // stack objects exactly on top of each other.
    const spread = 4;
    return { position: [(Math.random() - 0.5) * spread, 0, (Math.random() - 0.5) * spread], dropAt: null };
  };

  // Shared by: library-card click, library-card drag-drop onto the canvas,
  // and the "upload your own" file/URL form — all three go through the same
  // engine call so objects and environments behave consistently everywhere.
  const handleAddAsset = async ({ id, source, name, type, assetRef: givenRef, preset, interaction, vehicle, living, powers }, screenPos) => {
    if (!engineRef.current) return;

    setIsImporting(true);
    try {
      const isEnvironment = type === 'environment';
      const assetId = `${isEnvironment ? 'env' : 'obj'}_${Date.now()}`;
      const { position, dropAt } = resolveDropPosition(engineRef.current, screenPos, isEnvironment);

      // Environments skip the "shrink to ~1.5 units" normalisation a small
      // placed object gets (targetSize: 0 keeps the model's authored scale)
      // and don't grab the selection/transform panel on load. `name`/`type`
      // are stored on the entity so the player picker can list it.
      // Library items carry an `id`, which is what a saved scene stores.
      // Uploads have none yet, so they can be placed but not saved.
      // Generated models pass their own ref ({ source: 'generated', id }).
      const assetRef = givenRef ?? (id ? { source: 'builtin', id } : null);
      const loadOptions = isEnvironment
        ? { targetSize: 0, autoSelect: false, name, type: 'environment', assetRef }
        : { name, type: 'object', assetRef, dropAt, living: living || null };

      await engineRef.current.loadGlbAsset(assetId, source, position, loadOptions);

      // Something saved to My things comes back at the size and turn it
      // was saved with.
      if (preset) engineRef.current.applyPreset(assetId, preset);
      // Library items can come with a behaviour, e.g. the Guide opens its chat.
      if (interaction) engineRef.current.setInteractable(assetId, interaction);
      if (vehicle) engineRef.current.setVehicle(assetId, true);
      // The Super Human comes with superpowers.
      if (powers?.length) engineRef.current.setPowers(assetId, powers);
      if (!isEnvironment) autoRigNew(assetId);

      if (isEnvironment) {
        // Move the viewpoint to stand at the centre of a newly-added
        // environment, looking around from inside it rather than at it
        // from outside. Placed objects don't move the camera.
        engineRef.current.viewFromCenter(assetId);
      }

      console.log(`Successfully added ${type}: ${name}`);
    } catch (err) {
      console.error(`Failed to add ${type}:`, err);
      alert('Could not load the 3D model. Make sure it is a valid .glb or .gltf file.');
    } finally {
      setIsImporting(false);
    }
  };

  // A model made by PromptPanel (or picked again from its "You made" list).
  // It's stored on the server, so it can be saved, published and seen in VR.
  const handleGeneratedModel = ({ assetId, name }) =>
    handleAddAsset({
      source: generatedModelUrl(assetId),
      name,
      type: 'object',
      assetRef: { source: 'generated', id: assetId }
    });

  // "Save to My things" (TransformPanel): keeps the selected object, at its
  // current size and turn, as a card in the left panel. A model that's
  // already stored (built-in, generated, kept) is saved as a link; one
  // added from this computer is uploaded first, and the object in the world
  // then points at the stored copy so this world can be saved too.
  // Resolves to the saved item; throws with a message the panel shows.
  const handleSaveToLibrary = async () => {
    const engine = engineRef.current;
    if (!engine || !selection) return null;
    const entityId = selection.id;
    const info = engine.getSaveInfo(entityId);
    if (!info) throw new Error('Pick something to save first.');
    const { name, type, preset } = info;

    let item;
    if (info.assetRef) {
      item = await saveLinkToLibrary({ name, type, model: info.assetRef, preset });
    } else {
      const src = info.localSource;
      let blob = null;
      if (src instanceof Blob) {
        if (src.name && !/\.glb$/i.test(src.name)) {
          throw new Error('Only .glb models can be saved. This one is a .gltf, which needs its other files next to it.');
        }
        blob = src;
      } else if (typeof src === 'string') {
        try {
          const res = await fetch(src);
          if (res.ok) blob = await res.blob();
        } catch {
          // the other website blocked it, or we're offline
        }
        if (!blob) throw new Error('The website this model came from would not let it be saved.');
      } else {
        throw new Error('This model can\'t be saved.');
      }
      item = await keepInLibrary(blob, { name, type, preset });
      engine.setAssetRef(entityId, item.model);
    }
    setLibraryVersion((v) => v + 1);
    return item;
  };

  // Making characters move: the server gives a still model a skeleton and
  // moves (server/generate/autoRig.js), and the moving version takes its
  // place in the world (AppManager.swapModel): same name, place, size and
  // turn, still the player if it was. It happens by itself (autoRigNew) for
  // characters added to the world and for still ones in a world that's opened.
  // The server rigs each model once and remembers models it can't rig.
  // onProgress(job) gets each poll. Throws with a child-readable message.
  const rigInPlace = async (entityId, onProgress) => {
    const engine = engineRef.current;
    const before = engine?.getTransform(entityId);
    if (!before) return null;
    if (!before.assetId || !RIGGABLE_SOURCES.includes(before.source)) {
      throw new Error('Keep it in My things first, then it can learn to move.');
    }
    // Shown in the loading panel while it works.
    const loadKey = `rig:${entityId}`;
    const show = (stage) => engine.setLoading(loadKey, { name: before.name, kind: 'rig', stage, progress: null });
    show('Learning to move');
    const progress = (job) => {
      show(job?.status === 'running' && job.stage ? job.stage : job?.status === 'done' ? 'Getting it ready' : 'Learning to move');
      onProgress?.(job);
    };
    try {
      const { job } = await startRig({ source: before.source, id: before.assetId }, before.name);
      progress(job);
      const done = job.status === 'done' ? job : await waitForJob(job.id, progress, { intervalMs: 700 });
      if (done.status !== 'done') throw new Error(done.error || 'It could not learn to move.');

      // The engine may have been torn down, or the thing deleted or changed
      // (undo), meanwhile.
      const now = engineRef.current === engine && engine.getTransform(entityId);
      if (!now || now.assetId !== before.assetId || now.animated) return null;
      show('Getting it ready');
      const swapped = await engine.swapModel(entityId, generatedModelUrl(done.assetId), { source: 'generated', id: done.assetId });
      return swapped ? done : null;
    } finally {
      engine.setLoading(loadKey, null);
    }
  };

  // A still character just added: rig it in the background. Things that
  // aren't characters (a car, a lamp) are refused by the rigger and simply
  // stay as they are.
  const autoRigNew = (entityId) => {
    const t = engineRef.current?.getTransform(entityId);
    if (!t || t.type === 'environment' || t.animated || t.vehicle || t.isPart) return;
    if (!t.assetId || !RIGGABLE_SOURCES.includes(t.source)) return;
    rigInPlace(entityId)
      .then((done) => {
        if (done && engineRef.current?.activePlayerId !== entityId) {
          showInteractionMessage(`🚶 ${t.name} can move now. Play as it in 🎮 Player.`);
        }
      })
      .catch(() => {
        // Not a character, or the server is off: it just stays still.
      });
  };

  // Dropped from the AssetLibraryPanel onto the canvas
  const handleDropAsset = (asset, screenPos) => {
    handleAddAsset(asset, screenPos);
  };

  // Jump height: give it to the engine and remember it. (A new engine reads
  // the saved value itself, in handleEngineReady.)
  useEffect(() => {
    engineRef.current?.setJumpHeight(jumpHeight);
    try {
      localStorage.setItem(JUMP_HEIGHT_KEY, String(jumpHeight));
    } catch {
      // storage blocked: the setting just won't survive a reload
    }
  }, [jumpHeight]);

  // Character movement isn't tied to the current selection — it reads/writes
  // the camera's own "standing" position — so it doesn't go through
  // withSelection below. useCallback with an empty dependency array keeps
  // this stable across renders, which matters here: useKeyboardMovement only
  // attaches its window key listeners once, on mount, and closes over
  // whatever onMoveInputChange was passed in at that time. A function that
  // changed identity every render would still *work* (engineRef.current is
  // read at call time, not closed over early) but would be a needless prop
  // change on every App render, so it's kept stable regardless.
  const handleMoveInputChange = useCallback((input) => {
    engineRef.current?.setMoveInput(input);
  }, []);

  const withSelection = (fn) => (...args) => {
    if (!engineRef.current || !selection) return;
    fn(engineRef.current, selection.id, ...args);
  };

  const handlePositionChange = withSelection((engine, id, position) =>
    engine.setEntityPosition(id, position)
  );

  const handleRotationChange = withSelection((engine, id, rotation) =>
    engine.setEntityRotation(id, rotation)
  );

  const handleScaleLevelChange = withSelection((engine, id, level) =>
    engine.setEntityScaleLevel(id, level)
  );

  const handleDropToGround = withSelection((engine, id) => engine.dropToGround(id));
  const handleSetVehicle = (mode) => {
    const engine = engineRef.current;
    if (!engine || !selection) return;
    engine.setVehicle(selection.id, mode);
    setSelection(engine.getTransform(selection.id));
  };
  const movingId = driving?.vehicleId || playerEntityId;
  useEffect(() => {
    setPlayerMovement(movingId ? engineRef.current?.getMovement(movingId) || null : null);
    setSpeedInfo(null);
  }, [movingId, driving?.mode]);
  // The played character's superpowers (superpowers.js).
  const [playerPowers, setPlayerPowers] = useState([]);
  useEffect(() => {
    setPlayerPowers(playerEntityId ? engineRef.current?.getPowers(playerEntityId) || [] : []);
  }, [playerEntityId]);
  const handlePowersChange = (powers) => {
    const engine = engineRef.current;
    if (!engine || !playerEntityId) return;
    engine.setPowers(playerEntityId, powers);
    setPlayerPowers(engine.getPowers(playerEntityId));
  };
  const handleMovementChange = (partial) => {
    const engine = engineRef.current;
    if (!engine || !movingId) return;
    engine.setMovement(movingId, partial);
    setPlayerMovement(engine.getMovement(movingId));
  };
  const handleAmbienceChange = (partial) => {
    const engine = engineRef.current;
    if (!engine) return;
    engine.setAmbience(partial);
    setAmbienceState(engine.getAmbience());
  };
  const handleWeatherChange = (type) => {
    engineRef.current?.setWeather(type);
    setWeatherState(engineRef.current?.getWeather() || 'clear');
  };
  const handleSetWander = (on) => {
    const engine = engineRef.current;
    if (!engine || !selection) return;
    engine.setWander(selection.id, on);
    setSelection(engine.getTransform(selection.id));
  };
  // "What it does": the selected thing's "When ..., do ..." rules.
  const handleSetBehaviours = (rules) => {
    const engine = engineRef.current;
    if (!engine || !selection) return;
    engine.setBehaviours(selection.id, rules);
    setSelection(engine.getTransform(selection.id));
  };
  const handleSetPhysics = (mode) => {
    const engine = engineRef.current;
    if (!engine || !selection) return;
    engine.setPhysics(selection.id, mode);
    setSelection(engine.getTransform(selection.id));
  };
  const handleTryBehaviour = (rule) => {
    engineRef.current?.tryBehaviour(selection?.id, rule);
  };
  const handleFlipPart = (flip) => {
    const engine = engineRef.current;
    if (!engine || !selection) return;
    engine.setPartFlip(selection.id, flip);
    setSelection(engine.getTransform(selection.id));
  };
  const partPicking = {
    state: partPick,
    start: () => selection && engineRef.current?.startPartPicking(selection.id),
    setReach: (reach) => engineRef.current?.setPartReach(reach),
    takeOut: () => engineRef.current?.takeOutPickedPart(),
    cancel: () => engineRef.current?.cancelPartPicking()
  };

  const handleFocus = withSelection((engine, id) => engine.focusOn(id));

  const handleDelete = withSelection((engine, id) => {
    engine.removeEntity(id); // also exits player mode if `id` was the player
    setSelection(null);
  });

  const handleRename = withSelection((engine, id, name) => engine.renameEntity(id, name));

  // A copy next to it, selected (see AppManager.duplicateEntity).
  const handleDuplicate = withSelection(async (engine, id) => {
    try {
      const copy = await engine.duplicateEntity(id);
      if (copy) autoRigNew(copy); // a copy of a still character, made while it was learning
    } catch (err) {
      console.error('Could not duplicate:', err);
      alert('Could not make a copy of that.');
    }
  });

  // ---- Undo and redo (see AppManager's "Undo, redo and duplicate") ----
  // The engine records every change itself; this only asks it to step back
  // or forward, then brings the panels back in line with the world.
  const stepHistory = async (direction) => {
    const engine = engineRef.current;
    if (!engine || busyRef.current) return;
    const { ok, warnings } = await engine[direction]();
    if (!ok) return;
    setLighting({ ...engine.environmentState.lighting });
    setAmbienceState(engine.getAmbience());
    setWeatherState(engine.getWeather());
    setSkyType(engine.environmentState.sky.type);
    if (warnings.length) showInteractionMessage(warnings.join(' '));
  };
  const handleUndo = () => stepHistory('undo');
  const handleRedo = () => stepHistory('redo');

  // Ctrl+Z undo, Ctrl+Shift+Z or Ctrl+Y redo, Ctrl+D duplicate (Cmd on a
  // Mac). Not while typing, where Ctrl+Z belongs to the text box.
  const shortcutsRef = useRef({});
  shortcutsRef.current = { handleUndo, handleRedo, handleDuplicate, selection };
  useEffect(() => {
    const onKeyDown = (e) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      const t = e.target;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      const key = e.key.toLowerCase();
      const { handleUndo, handleRedo, handleDuplicate, selection } = shortcutsRef.current;
      if (key === 'z' && !e.shiftKey) handleUndo();
      else if (key === 'y' || (key === 'z' && e.shiftKey)) handleRedo();
      else if (key === 'd' && selection) handleDuplicate();
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // ---- "Things" list (see components/Editor/SceneListPanel) ----

  // Selecting opens the edit controls in the same tab (via onSelectionChange).
  const handleSelectItem = (id) => engineRef.current?.selectEntity(id);
  const handleFocusItem = (id) => engineRef.current?.focusOn(id);
  // "← All things": deselect, which shows the list again.
  const handleBackToList = () => engineRef.current?.selectEntity(null);

  // ---- Environment: skybox + terrain (see components/Editor/EnvironmentPanel) ----

  const handleSetSkyboxImage = async (file, options) => {
    if (!engineRef.current) return;
    setIsImporting(true);
    try {
      await engineRef.current.setSkyboxImage(file, options);
      setSkyType('image');
    } catch (err) {
      console.error('Failed to set skybox image:', err);
      alert('Could not load that image as a skybox. Try a .jpg or .png photo.');
    } finally {
      setIsImporting(false);
    }
  };

  const handleSetDynamicSky = () => {
    engineRef.current?.setDynamicSky();
    setSkyType('dynamic');
  };

  const handleClearSkybox = () => {
    engineRef.current?.clearSkybox();
    setSkyType('none');
  };

  const handleSetTerrainTexture = async (file, tiling) => {
    if (!engineRef.current) return;
    setIsImporting(true);
    try {
      await engineRef.current.setTerrainTexture(file, tiling);
    } catch (err) {
      console.error('Failed to set terrain texture:', err);
      alert('Could not load that image as a ground texture. Try a .jpg or .png.');
    } finally {
      setIsImporting(false);
    }
  };

  const handleClearTerrainTexture = () => {
    engineRef.current?.setTerrainColor();
  };

  const handleSetTimeOfDay = (hours) => {
    engineRef.current?.setTimeOfDay(hours);
    setLighting((prev) => ({ ...prev, timeOfDay: hours }));
  };

  // A setting for this computer, kept in the browser rather than the world.
  const handleGraphicsChange = (level) => {
    engineRef.current?.setGraphics(level);
    setGraphicsState(level);
    try {
      localStorage.setItem(GRAPHICS_KEY, level);
    } catch {
      // private browsing: it's just not remembered
    }
  };

  const handleSetShadows = (enabled) => {
    engineRef.current?.setShadows(enabled);
    setLighting((prev) => ({ ...prev, shadows: enabled }));
  };

  // ---- Interactable objects (see components/Editor/InteractableControls) ----
  // The engine only knows "close enough + E was pressed" (see
  // AppManager's Interaction section); what happens is decided by the
  // interaction handler set in handleEngineReady. The default is just a
  // brief on-screen toast.

  const showInteractionMessage = (text) => {
    setInteractionMessage(text);
    window.clearTimeout(interactionMessageTimeoutRef.current);
    interactionMessageTimeoutRef.current = window.setTimeout(
      () => setInteractionMessage(null),
      2500
    );
  };

  const handleSetInteractable = withSelection((engine, id, label) => {
    engine.setInteractable(id, {
      label,
      action: { type: 'message', text: label }
    });
    setSelection((prev) => (prev && prev.id === id ? engine.getTransform(id) : prev));
  });

  const handleClearInteractable = withSelection((engine, id) => {
    engine.clearInteractable(id);
    setSelection((prev) => (prev && prev.id === id ? engine.getTransform(id) : prev));
  });

  // ---- Save / open / new (see components/Editor/ScenePanel) ----

  // resolveAssetUrl (services/publish.js) turns a saved { source, id } ref
  // back into a URL; the VR viewer uses the same function.

  // Shared by "Open world" and "Carry on": replaces the current world with
  // a saved one and brings the React state back in line with the engine.
  // Returns the engine's warnings (things that couldn't be loaded).
  const loadWorld = async (doc) => {
    const engine = engineRef.current;
    busyRef.current = true;
    setIsImporting(true);
    try {
      const { warnings } = await engine.loadScene(doc, resolveAssetUrl);
      // Still characters in it (from before they learned by themselves) learn to move.
      engine.listEntities().forEach(autoRigNew);
      setSelection(null);
      setPlayerView(engine.playerView);
      setWorldTitle(engine.sceneMeta.title);
      setLighting({ ...engine.environmentState.lighting });
      setAmbienceState(engine.getAmbience());
      setWeatherState(engine.getWeather());
      setSkyType(engine.environmentState.sky.type);
      return warnings;
    } finally {
      busyRef.current = false;
      setIsImporting(false);
    }
  };

  // "Save world": stores the world on the world server ("My worlds"), with
  // a small picture for the Open world list. Saving again updates the same
  // world. If the server isn't running, offers a .world.json download instead.
  const handleSaveScene = async () => {
    const engine = engineRef.current;
    if (!engine) return;
    let scene;
    let warnings;
    try {
      ({ scene, warnings } = engine.serializeScene({ title: worldTitle }));
    } catch (err) {
      console.error(err);
      alert(err.message);
      return;
    }
    try {
      const thumbnail = await engine.captureThumbnail();
      const world = await saveWorld({ id: currentWorldId, scene, thumbnail });
      setCurrentWorldId(world.id);
      setLastSaved(new Date());
      if (warnings.length) alert('Saved, but some things were left out:\n\n' + warnings.join('\n'));
    } catch (err) {
      console.error(err);
      if (window.confirm(`${err.message}\n\nDownload this world as a file instead?`)) downloadWorldFile(scene);
    }
  };

  // Opening something replaces what's on screen; check first if there's anything.
  const okToReplace = (what) => {
    const engine = engineRef.current;
    if (!engine || engine.entities.size === 0) return true;
    return window.confirm(`Open ${what}? What's on screen now will be replaced. Save it first if you want to keep it.`);
  };

  // From the Open world dialog.
  const handleOpenWorld = async (summary) => {
    if (!engineRef.current || !okToReplace(`"${summary.title}"`)) return;
    try {
      const world = await getWorld(summary.id);
      const warnings = await loadWorld(world.scene);
      setCurrentWorldId(world.id);
      setLastSaved(null);
      setWorldsOpen(false);
      if (warnings.length) alert('Opened, but some things are missing:\n\n' + warnings.join('\n'));
    } catch (err) {
      console.error(err);
      alert(err.message);
    }
  };

  // "Open a file…" in the dialog: a .world.json downloaded earlier. It's
  // also saved into My worlds, so it shows up in the list from then on.
  const handleOpenFile = async (file) => {
    if (!engineRef.current || !okToReplace(`"${file.name}"`)) return;
    let doc;
    try {
      doc = JSON.parse(await file.text());
    } catch {
      alert('That file is not a saved world.');
      return;
    }
    try {
      const warnings = await loadWorld(doc);
      setWorldsOpen(false);
      try {
        const world = await saveWorld({ scene: doc, source: 'file', thumbnail: await engineRef.current.captureThumbnail() });
        setCurrentWorldId(world.id);
        setLastSaved(new Date());
      } catch (err) {
        console.warn('Opened, but could not add it to My worlds:', err);
        setCurrentWorldId(null);
      }
      if (warnings.length) alert('Opened, but some things are missing:\n\n' + warnings.join('\n'));
    } catch (err) {
      console.error(err);
      alert(err.message);
    }
  };

  // "New" asks which world to start from (WelcomeDialog).
  const handleNewScene = () => setWelcome('new');

  // After a world is started (empty or ready-made): nothing saved yet.
  const forgetSaves = () => {
    setCurrentWorldId(null); // the next Save adds a new world
    setLastSaved(null);
    clearAutosave();
    lastFingerprintRef.current = null;
    setLastAutosave(null);
  };

  const startEmptyWorld = () => {
    const engine = engineRef.current;
    if (!engine) return;
    engine.clearScene();
    engine.sceneMeta = { title: DEFAULT_TITLE, createdAt: new Date().toISOString() };
    setCurrentWorldId(null); // the next Save adds a new world
    setLastSaved(null);
    setSelection(null);
    setWorldTitle(DEFAULT_TITLE);
    setLighting({ ...engine.environmentState.lighting });
    setAmbienceState(engine.getAmbience());
    setWeatherState(engine.getWeather());
    setSkyType(engine.environmentState.sky.type);
    clearAutosave();
    lastFingerprintRef.current = null;
    setLastAutosave(null);
  };

  // A world from WelcomeDialog: a ready-made one (starters.js), or empty.
  const handlePickStarter = async (starter, { tour }) => {
    markWelcomed();
    if (!starter) {
      startEmptyWorld();
    } else {
      try {
        const warnings = await loadWorld(starter.scene);
        engineRef.current.sceneMeta.createdAt = new Date().toISOString();
        forgetSaves();
        if (warnings.length) alert('Opened, but some things are missing:\n\n' + warnings.join('\n'));
      } catch (err) {
        console.error('Could not open starter world:', err);
        alert('That world could not be opened.');
      }
    }
    setWelcome(null);
    if (tour) setTourOpen(true);
  };

  // ---- Restore prompt (see components/Editor/RestorePrompt) ----

  const handleRestore = async () => {
    if (!restoreOffer || !engineRef.current) return;
    try {
      const warnings = await loadWorld(restoreOffer.scene);
      if (warnings.length) alert('Opened, but some things are missing:\n\n' + warnings.join('\n'));
    } catch (err) {
      // An autosave that can't be loaded (e.g. from an older, incompatible
      // version) is thrown away rather than offered again on every load.
      console.error('Could not restore autosave:', err);
      alert('Your last world could not be opened, so a new one has been started.');
      clearAutosave();
    }
    setRestoreOffer(null);
    autosaveReadyRef.current = true;
  };

  const handleStartNew = () => {
    clearAutosave();
    setCurrentWorldId(null);
    setRestoreOffer(null);
    autosaveReadyRef.current = true;
    setWelcome('new');
  };

  // ---- Active player controls (see components/Controls/PlayerModePanel) ----

  const handleSelectPlayer = (id) => {
    engineRef.current?.setActivePlayer(id);
  };

  const handleExitPlayerMode = () => {
    engineRef.current?.clearActivePlayer();
  };

  const handleChangeViewMode = (mode) => {
    engineRef.current?.setPlayerView(mode);
    setPlayerView(mode);
  };

  // Re-measure when things are added, removed or swapped (a rigged copy),
  // and when loading finishes (a model's meshes arrive after it's listed).
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine) return undefined;
    const timer = setTimeout(() => setWorldWeight(engine.measureWorldWeight()), 150);
    return () => clearTimeout(timer);
  }, [sceneItems, loadingItems]);

  return (
    // Page layout: a bar across the top, the library on the left, the 3D
    // view in the middle and the controls on the right. Each has its own
    // space, so nothing sits on top of anything else.
    <div
      style={{
        ...shellStyle,
        gridTemplateColumns: `${collapsed.left ? RAIL_WIDTH : '280px'} minmax(0, 1fr) ${collapsed.right ? RAIL_WIDTH : '320px'}`
      }}
    >
      <header style={{ gridArea: 'top' }}>
        <ScenePanel
          title={worldTitle}
          onTitleChange={setWorldTitle}
          onNew={handleNewScene}
          onSave={handleSaveScene}
          onOpen={() => setWorldsOpen(true)}
          lastSaved={lastSaved}
          onViewInVR={() => setVrDialogOpen(true)}
          lastAutosave={lastAutosave}
          isBusy={isImporting || !!restoreOffer || !!welcome}
          guideOpen={guideOpen}
          onToggleGuide={() => setGuideOpen((o) => !o)}
          onShowTour={() => setTourOpen(true)}
          onUndo={handleUndo}
          onRedo={handleRedo}
          canUndo={history.canUndo && !history.busy && !isImporting}
          canRedo={history.canRedo && !history.busy && !isImporting}
          worldWeight={worldWeight}
        />
      </header>
      <aside data-tour="library" style={{ ...columnStyle, gridArea: 'left', borderRight: '1px solid #E2E8F0' }}>
        <SidePanel
          side="left"
          collapsed={collapsed.left}
          onCollapsedChange={(v) => setSideCollapsed('left', v)}
          activeTab={leftTab}
          onTabChange={setLeftTab}
          tabs={[
            {
              id: 'add',
              label: '📦 Add',
              content: <AssetLibraryPanel onAddAsset={handleAddAsset} isImporting={isImporting} libraryVersion={libraryVersion} />
            },
            {
              id: 'make',
              label: '✨ Make',
              content: <PromptPanel onCreated={handleGeneratedModel} disabled={isImporting || !!restoreOffer} />
            }
          ]}
        />
      </aside>
      <main data-tour="view" style={{ gridArea: 'view', position: 'relative', minWidth: 0, minHeight: 0, overflow: 'hidden' }}>
        <Canvas3D
          onEngineReady={handleEngineReady}
          onSelectionChange={handleSelectionChange}
          onTransformChange={handleTransformChange}
          onDropAsset={handleDropAsset}
          onPlayerChange={handlePlayerChange}
        />
        <LoadingPanel items={loadingItems} />
        <CharacterControls
          onMoveInputChange={handleMoveInputChange}
          driving={driving?.mode || null}
          visible={!!playerEntityId}
          powers={playerPowers}
        />
        <InteractionHud prompt={interactionPrompt} message={interactionMessage} speed={playerEntityId ? speedInfo : null} />
        <GuidePanel open={guideOpen} onOpenChange={setGuideOpen} />
      </main>
      {/* Right-hand column: World / Things / Player as tabs, so only one set
          of controls shows at a time. */}
      <aside data-tour="panel" style={{ ...columnStyle, gridArea: 'right', borderLeft: '1px solid #E2E8F0' }}>
      <SidePanel
        side="right"
        collapsed={collapsed.right}
        onCollapsedChange={(v) => setSideCollapsed('right', v)}
        activeTab={sideTab}
        onTabChange={setSideTab}
        tabs={[
          {
            id: 'world',
            label: '🌍 World',
            content: (
              <EnvironmentPanel
                skyType={skyType}
                onSetSkyboxImage={handleSetSkyboxImage}
                onSetDynamicSky={handleSetDynamicSky}
                onClearSkybox={handleClearSkybox}
                onSetTerrainTexture={handleSetTerrainTexture}
                onClearTerrainTexture={handleClearTerrainTexture}
                timeOfDay={lighting.timeOfDay}
                shadows={lighting.shadows}
                onSetTimeOfDay={handleSetTimeOfDay}
                onSetShadows={handleSetShadows}
                ambience={ambience}
                onAmbienceChange={handleAmbienceChange}
                weather={weather}
                onWeatherChange={handleWeatherChange}
                graphics={graphics}
                onGraphicsChange={handleGraphicsChange}
                isBusy={isImporting}
              />
            )
          },
          {
            // The list of everything in the world; picking something
            // (here or in the 3D view) swaps the list for its controls.
            id: 'object',
            label: '🧸 Things',
            dot: !!selection,
            content: selection ? (
              <TransformPanel
                selection={selection}
                onRename={handleRename}
                onBack={handleBackToList}
                onPositionChange={handlePositionChange}
                onRotationChange={handleRotationChange}
                onScaleLevelChange={handleScaleLevelChange}
                onDropToGround={handleDropToGround}
                onFocus={handleFocus}
                onDelete={handleDelete}
                onDuplicate={selection.type === 'environment' || selection.isPart ? null : handleDuplicate}
                onSaveToLibrary={selection.isPart ? null : handleSaveToLibrary}
                onSetVehicle={handleSetVehicle}
                onFlipPart={handleFlipPart}
                onSetWander={handleSetWander}
                onSetBehaviours={handleSetBehaviours}
                onTryBehaviour={handleTryBehaviour}
                onSetPhysics={handleSetPhysics}
                partPicking={partPicking}
              />
            ) : (
              <SceneListPanel items={sceneItems} onSelect={handleSelectItem} onFocus={handleFocusItem} />
            )
          },
          {
            id: 'player',
            label: '🎮 Player',
            dot: !!playerEntityId,
            content: (
              <PlayerModePanel
                objects={placedObjects}
                playerEntityId={playerEntityId}
                viewMode={playerView}
                onSelectPlayer={handleSelectPlayer}
                onExitPlayerMode={handleExitPlayerMode}
                onChangeViewMode={handleChangeViewMode}
                powers={playerPowers}
                onPowersChange={handlePowersChange}
                jumpHeight={jumpHeight}
                onJumpHeightChange={setJumpHeight}
                driving={driving}
                movement={playerMovement}
                onMovementChange={handleMovementChange}
                onGetOut={() => engineRef.current?.exitVehicle()}
              />
            )
          }
        ]}
      />
      </aside>
      {worldsOpen && (
        <WorldsDialog
          currentWorldId={currentWorldId}
          onOpenWorld={handleOpenWorld}
          onOpenFile={handleOpenFile}
          onClose={() => setWorldsOpen(false)}
        />
      )}
      {vrDialogOpen && (
        <ViewInVRDialog
          getScene={() => engineRef.current.serializeScene({ title: worldTitle })}
          onClose={() => setVrDialogOpen(false)}
        />
      )}
      {restoreOffer && (
        <RestorePrompt
          title={restoreOffer.scene?.meta?.title || DEFAULT_TITLE}
          savedAt={restoreOffer.savedAt}
          onRestore={handleRestore}
          onStartNew={handleStartNew}
          isBusy={isImporting}
        />
      )}
      {welcome && !restoreOffer && (
        <WelcomeDialog
          mode={welcome}
          hasContent={sceneItems.length > 0}
          onPick={handlePickStarter}
          onCancel={welcome === 'new' ? () => setWelcome(null) : null}
          isBusy={isImporting}
        />
      )}
      {tourOpen && !welcome && <Tour onClose={() => setTourOpen(false)} />}
    </div>
  );
}

export default App;

const shellStyle = {
  display: 'grid',
  gridTemplateAreas: '"top top top" "left view right"',
  gridTemplateRows: '52px minmax(0, 1fr)',
  width: '100vw',
  height: '100vh',
  overflow: 'hidden',
  background: '#F8FAFC'
};

const columnStyle = { minHeight: 0, overflow: 'hidden', background: '#FFF' };

const RAIL_WIDTH = '52px';

// Where a model must be kept for the server to rig it (see rigInPlace).
const RIGGABLE_SOURCES = ['generated', 'builtin', 'upload'];

// Rich or simple picture, chosen in the World tab (see graphics.js).
const GRAPHICS_KEY = 'vr-world-builder.graphics';
function readGraphics() {
  try {
    const level = localStorage.getItem(GRAPHICS_KEY);
    return level === 'rich' || level === 'simple' ? level : null;
  } catch {
    return null;
  }
}

// Set once someone has chosen how to start, so the welcome isn't shown again.
const WELCOMED_KEY = 'vr-world-builder.welcomed';
function readWelcomed() {
  try {
    return localStorage.getItem(WELCOMED_KEY) === '1';
  } catch {
    return false;
  }
}
function markWelcomed() {
  try {
    localStorage.setItem(WELCOMED_KEY, '1');
  } catch {
    // private browsing: the welcome just shows again next time
  }
}
const COLLAPSED_KEY = 'vr-world-builder.collapsed-panels';

function readCollapsed() {
  try {
    const saved = JSON.parse(localStorage.getItem(COLLAPSED_KEY) || '{}');
    return { left: !!saved.left, right: !!saved.right };
  } catch {
    return { left: false, right: false };
  }
}
