# VR World Builder

A browser-based 3D world builder for children, built on the [PlayCanvas](https://playcanvas.com/) engine. Users drag environments and objects into a scene, arrange them, change the sky and ground, walk around as a character, and (in progress) publish the world and step into it in VR through WebXR.

Final-year project: *Build it in 3D, Step Inside it in VR*.

## Getting started

**Prerequisites:** Node.js 22 or later, and npm.

```bash
npm install
npm run dev        # front end, http://localhost:5173
npm run server     # backend API, http://localhost:3001 (second terminal)
```

Run both commands from the repo root, where `index.html` is. Vite forwards any request to `/api/...` to the backend, so the browser only talks to one address.

| Command | Purpose |
|---|---|
| `npm run dev` | Front-end dev server with hot reload |
| `npm run server` | Backend API, restarts when server files change |
| `npm run build` | Production build into `dist/` |
| `npm run preview` | Serve the production build locally to check it |

In production, `npm run build` then `node server/index.js` serves both the API and the built front end from one process.

**Testing VR:** building and editing work in any WebGL2 browser. Entering VR needs a WebXR browser on a headset (for example the Meta Quest browser) loading the site over HTTPS or `localhost`. WebXR will not start on plain HTTP.

## Running the tests

```bash
npm test            # everything
npm run test:unit   # scene format and the "Make it move" rigger (Node only, a few seconds)
npm run test:e2e    # the editor in a headless browser (about a minute)
```

The first time, install the test browser with `npx playwright install chromium` (or point `CHROME_PATH` at an installed Chrome). The browser tests start the API server and the Vite dev server themselves if they aren't already running. None of the tests call Hugging Face, so they cost nothing and give the same result every run. The VR viewer and real-headset behaviour are not covered yet.

## Project structure

```
index.html                    # Entry page; loads apps/web/src/main.jsx
vite.config.js                # Vite config: public folder location, /api proxy
package.json

apps/web/
  public/assets/              # Static files served from the site root (/assets/...)
    objects/                  # Placeable objects (.glb)
      old_rusty_car.glb
      low_poly_person.glb
    environments/             # Whole-scene environments
      american_school_classroom_interior_high-poly.glb
      city/                   # glTF environment: scene.gltf + scene.bin + textures/
        license.txt           #   (these must stay together)
  src/
    main.jsx                  # React entry point; mounts <App />
    App.jsx                   # Application shell: top-level state, wires UI to the engine
    index.css
    assets/
      AssetLibrary.js         # Catalog of built-in objects and environments shown in the library
    components/
      Editor/
        Canvas3D.jsx          # Hosts the PlayCanvas <canvas>; forwards pointer and drop events
        AssetLibraryPanel.jsx # Object/environment library, plus upload of your own .glb/.gltf
        EnvironmentPanel.jsx  # Skybox (gradient or image) and ground texture settings
        TransformPanel.jsx    # Position, rotation and scale of the selected object
      Controls/
        CharacterControls.jsx # Keyboard walk/run input
        usekeyboardMovement.jsx # Hook tracking which movement keys are held
        Keybindings.js        # Key → movement action mapping
        PlayerModePanel.jsx   # Pick an object to control; normal / 1st / 3rd person camera
      Generator/
        PromptPanel.jsx       # Text prompt UI for AI-generated assets (not wired in yet)
    playcanvas/
      AppManager.js           # Owns the PlayCanvas Application: entities, camera, loading, XR
    services/
      index.js                # Placeholder for front-end API calls (empty)

server/
  index.js                    # Express app: /api routes, serves dist/ in production
  route/
    publish.js                # POST /api/scenes (publish, returns room code), GET /api/scenes/:code
    generate.js               # /api/generate: text-to-3D jobs (stub, returns 501)
  data/                       # Published scenes as JSON files (created at runtime, not in git)
```

## Architecture

```mermaid
flowchart TD
    User([Scene creator])

    subgraph UI["Front end (React)"]
        App["App.jsx<br/>application shell"]
        Canvas["Canvas3D.jsx"]
        Library["AssetLibraryPanel.jsx"]
        Env["EnvironmentPanel.jsx"]
        Transform["TransformPanel.jsx"]
        Player["PlayerModePanel.jsx<br/>CharacterControls.jsx"]
    end

    subgraph Runtime["Scene runtime"]
        Manager["AppManager.js"]
        Engine["PlayCanvas engine"]
    end

    Catalog[("AssetLibrary.js")]
    Files[("public/assets<br/>.glb / .gltf")]
    API["server/<br/>Express API"]
    XR(["WebXR"])

    User --> Canvas & Library & Env & Transform & Player
    Library -->|reads| Catalog
    Library & Env & Transform & Player -->|callbacks| App
    Canvas -->|drops, clicks| App
    App -->|public methods| Manager
    Manager -->|selection, transforms| App
    Manager --> Engine
    Manager -->|loads models| Files
    Manager -.->|planned| XR
    App -.->|planned: publish / load| API
```

**Front end.** `App.jsx` holds top-level state and renders the panels. Panels are presentational: they receive state as props and report user actions through callbacks. None of them touch the engine directly.

**Scene runtime.** `AppManager.js` is the only code that owns PlayCanvas objects. It manages the entity map, selection and transforms, camera modes (orbit, first person, third person), player movement with simple collision, skybox and terrain, proximity interactions, and model loading. `App.jsx` uses it only through its public methods (`loadGlbAsset`, `setSkyboxImage`, `setTerrainTexture`, `enterVR`, ...) and its callbacks.

**Assets.** Library items and user uploads both go through `AppManager.loadGlbAsset()`, which uses PlayCanvas's `container` loader and accepts `.glb` and `.gltf`. Library URLs point at `public/assets/`, which is served from the site root, so `apps/web/public/assets/objects/old_rusty_car.glb` is loaded as `/assets/objects/old_rusty_car.glb`. Uploaded files are held as temporary `blob:` URLs in the browser and are not yet saved anywhere.

**Backend.** A small Express server. Published scenes are stored as JSON files and retrieved by a six-character room code that avoids easily confused characters (0/O, 1/I/L).

## Adding a built-in asset

1. Put the file in `apps/web/public/assets/objects/` or `.../environments/`. A `.gltf` with separate `.bin` and texture files gets its own folder.
2. Add an entry to `apps/web/src/assets/AssetLibrary.js` with a URL starting `/assets/...` (no `public`).
3. Record the source and licence under [Credits](#credits).

Large models should be optimised before use, since a Quest headset has far less memory and GPU power than a laptop:

```bash
npx @gltf-transform/cli optimize "path/to/scene.gltf" "path/to/out.glb" --texture-compress webp --texture-size 1024
```

## Status

| Area | State |
|---|---|
| Editor: place, select, transform, delete objects | Working |
| Skybox, terrain texture, collision, player mode | Working |
| Proximity interactions | Engine side done; no UI to assign them yet |
| Saving / loading scenes | Not started (scene format to be defined) |
| Publishing | Backend routes done; front end not connected |
| VR viewing | `enterVR()` exists; no button, locomotion or controller input yet |
| AI-generated assets | UI stub only; backend returns 501 |

## Credits

- Physics while a world is played: [Rapier](https://rapier.rs/) (`@dimforge/rapier3d-compat`, Apache-2.0), loaded only when a world has something that can be pushed or bounces (`apps/web/src/playcanvas/physics.js`).
- "full_gameready_city_buildings" by [ap-school](https://sketchfab.com/ap-school), [Sketchfab](https://sketchfab.com/3d-models/full-gameready-city-buildings-19d5a4e5416c458982486e608a34930b), licensed under [CC-BY-4.0](http://creativecommons.org/licenses/by/4.0/).
- `fox.glb`: "Fox" from the [Khronos glTF Sample Assets](https://github.com/KhronosGroup/glTF-Sample-Assets/tree/main/Models/Fox); low-poly fox by PixelMannen (CC0), rigging and animation by @tomkranis (CC-BY-4.0), glTF conversion by @AsoboStudio and @scurest.
- `super_human.glb`: "Injured Super Human | Male T Pose Rigged Free" by [9A Films / Nihar Arora](https://sketchfab.com/Nihar-9Afilms), [Sketchfab](https://sketchfab.com/3d-models/injured-super-human-male-t-pose-rigged-free-3436ef3c4c7f4e2ba1367f1d7d33ac24), licensed under [CC-BY-4.0](http://creativecommons.org/licenses/by/4.0/). Changed: its parts put into one scale and the right way up, its skeleton removed (the editor rigs it again), and its textures made smaller (`tools/fix-super-human.mjs`, `tools/shrink-textures.mjs`).
- `woman_purple_top.glb`: "Low Poly African Girl" by [micaelsampaio](https://sketchfab.com/micaelsampaio), [Sketchfab](https://sketchfab.com/models/e3c17648c6d84120abcf0ddefef445aa), licensed under [CC-BY-4.0](http://creativecommons.org/licenses/by/4.0/). Changed with `tools/prepare-model.mjs`: its skeleton (if any) baked into a still pose, stood upright with its feet on the ground, and large textures made smaller; the editor rigs it again.
- `woman_casual.glb`: "Lowpoly casual girl - Game character" by [maryssoul24](https://sketchfab.com/maryssoul24), [Sketchfab](https://sketchfab.com/models/dca00a109a6a40bf86219c39d48a3a52), licensed under [CC-BY-4.0](http://creativecommons.org/licenses/by/4.0/). Changed with `tools/prepare-model.mjs`: its skeleton (if any) baked into a still pose, stood upright with its feet on the ground, and large textures made smaller; the editor rigs it again.
- `woman_checked_top.glb`: "Cute Female Full Body 3D Model" by [Hackpur](https://sketchfab.com/Hackpur), [Sketchfab](https://sketchfab.com/models/77f49ac4ceab4e71833735fba788bcc3), licensed under [CC-BY-4.0](http://creativecommons.org/licenses/by/4.0/). Changed with `tools/prepare-model.mjs`: its skeleton (if any) baked into a still pose, stood upright with its feet on the ground, and large textures made smaller; the editor rigs it again.
- `woman_hijab.glb`: "hijab muslim woman" by [Yasser.Hamedah](https://sketchfab.com/Yasser.Hamedah), [Sketchfab](https://sketchfab.com/models/6f4d486e45464220beeda01fb6e495a5), licensed under [CC-BY-4.0](http://creativecommons.org/licenses/by/4.0/). Changed with `tools/prepare-model.mjs`: its skeleton (if any) baked into a still pose, stood upright with its feet on the ground, and large textures made smaller; the editor rigs it again.
- `young_man_hoodie.glb`: "Savage 21 | Free 3D Model (c)" by [Sam0508](https://sketchfab.com/Sam0508), [Sketchfab](https://sketchfab.com/models/b2f1d35ebe724d27a1417feb9bd66f17), licensed under [CC-BY-4.0](http://creativecommons.org/licenses/by/4.0/). Changed with `tools/prepare-model.mjs`: its skeleton (if any) baked into a still pose, stood upright with its feet on the ground, and large textures made smaller; the editor rigs it again.
- `old_man_suit.glb`: "Low Poly Old Man On Suit" by [micaelsampaio](https://sketchfab.com/micaelsampaio), [Sketchfab](https://sketchfab.com/models/3b04cc2bed4d43adae957f00a3c2b8c9), licensed under [CC-BY-4.0](http://creativecommons.org/licenses/by/4.0/). Changed with `tools/prepare-model.mjs`: its skeleton (if any) baked into a still pose, stood upright with its feet on the ground, and large textures made smaller; the editor rigs it again.
- `woman_office.glb`: "Female Secretary Character PSX" by [vinrax](https://sketchfab.com/vinrax), [Sketchfab](https://sketchfab.com/models/8898a87225604a1fb335b47efff9c088), licensed under [CC-BY-4.0](http://creativecommons.org/licenses/by/4.0/). Changed with `tools/prepare-model.mjs`: its skeleton (if any) baked into a still pose, stood upright with its feet on the ground, and large textures made smaller; the editor rigs it again.
- `city_park.glb`: "City Park at Sunset" by [virginiavidonis](https://sketchfab.com/virginiavidonis), [Sketchfab](https://sketchfab.com/models/ec70492df60b4d42b37b7219b7b2149e), licensed under [CC-BY-4.0](http://creativecommons.org/licenses/by/4.0/). Changed with `tools/prepare-model.mjs`: parts put into one frame and its lowest point set on the ground.
- `farm.glb`: "Low Poly Farm" by [Edwin3D](https://sketchfab.com/Edwin3D), [Sketchfab](https://sketchfab.com/models/879d61d8dfc048548ee380cace6f79d3), licensed under [CC-BY-4.0](http://creativecommons.org/licenses/by/4.0/). Changed with `tools/prepare-model.mjs`: made 0.15 times the size (it was about 200 m across), the rock under it and a cloud left out, and its lowest point set on the ground.
- `robot.glb`, `treehouse.glb`, `spongebob.glb`: made in the editor with its Make panel (FLUX.1-schnell picture, then TRELLIS, MIT licence), then built into the library.
- `old_rusty_car.glb`, `low_poly_person.glb`, `american_school_classroom_interior_high-poly.glb`: source and licence to be added.
