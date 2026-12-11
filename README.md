# Jeep Hotlap: Magny-Cours

A browser time-trial racing game. Take a Jeep Wrangler Rubicon around the full **Circuit de Nevers Magny-Cours** (4.411 km), launch off F1-style start lights, and chase your best lap against your own ghost.

It's built with **three.js**, a hand-written vehicle physics engine and plain JavaScript. There's no build step: serve the folder and play.

![Start lights and launch](docs/media/start-lights.gif)

| Chase cam | Cockpit (hands follow the wheel) |
| --- | --- |
| ![Chase camera](docs/media/chase-cam.gif) | ![Cockpit camera](docs/media/cockpit.gif) |

---

## Screenshots

| Loading screen | Attract-mode menu |
| --- | --- |
| ![Loading screen](docs/media/shot-loading.jpg) | ![Menu](docs/media/shot-menu.jpg) |
| **Start lights** | **Chase camera** |
| ![Start lights](docs/media/shot-start-lights.jpg) | ![Chase](docs/media/shot-chase.jpg) |
| **Hood camera** | **Cockpit camera** |
| ![Hood](docs/media/shot-hood.jpg) | ![Cockpit](docs/media/shot-cockpit.jpg) |

![Loading screen](docs/media/loading.gif)

---

## Quick start

```bash
git clone https://github.com/asil-eng/jeep-hotlap.git
cd jeep-hotlap
./play.command          # macOS: or double-click it in Finder
# or, on any OS:
python3 serve.py 8123   # then open http://localhost:8123/
```

The game has to be served over HTTP: browsers won't load the 3D models from `file://`. `serve.py` is a small static server that turns off caching, so code changes show up on a normal reload. Use a desktop browser with WebGL 2 (Chrome, Edge, Brave, Firefox or Safari).

## Controls

| Keyboard | Gamepad | Action |
| --- | --- | --- |
| W / ↑ | RT | Throttle |
| S / ↓ | LT | Brake; hold when stopped to reverse |
| A D / ← → | Left stick | Steer |
| Space | A | Handbrake |
| R | X | Reset to track (invalidates the lap) |
| C | Y | Camera: chase / far chase / hood / cockpit |
| G | — | Ghost of your best lap on/off |
| T, then Q / E | LB / RB | Manual gearbox, shift down/up |
| M | — | Mute |
| Esc | Start | Pause menu: lap history, paint, restart from grid |
| H | — | Hide the controls hint |

## Features

### Racing
- **Full Magny-Cours circuit:** the 2019 layout, with grandstands, pit building, kerbs, gravel traps and tyre walls.
- **F1-style start:** five red lights, one per second, then a random hold before lights out. The car is held on the grid, but you can rev the engine.
- **Lap timing:**
  - Three sectors. Sector boxes are purple for your best ever, green for better than your best lap, yellow for slower.
  - Split deltas at each sector.
  - A live delta against your best lap.
- **Track limits:** if all four wheels leave the track (kerbs count as track) for more than 0.3 s, the lap is invalidated. Resetting also invalidates it.
- **Ghost car:** a translucent replay of your best lap, recorded at 30 Hz.
- **Saved progress:** your best lap, its ghost, sector times and top 15 laps are stored in the browser (`localStorage`).
- **Minimap, wrong-way warning, automatic flip recovery.**

### Vehicle physics (`game/js/vehicle.js`)
- Rigid-body simulation at a fixed **240 Hz** time step, with render interpolation.
- **Raycast suspension** on each wheel: spring, separate bump and rebound damping, bump stops, front and rear anti-roll bars.
- **Pacejka "magic formula" tyre model** on slip angle, with a friction circle that combines braking, driving and cornering grip.
- **AWD powertrain:**
  - 3.6 V6 torque curve (285 hp).
  - 6-speed gearbox, automatic or manual.
  - Clutch slip at launch, engine braking, rev limiter.
- Speed-sensitive steering, aero drag and rolling resistance.
- **Surfaces** each have their own grip and rolling resistance: asphalt, kerbs, green run-off, astroturf, grass and gravel.

### Collision (`game/js/collision.js`)
- The circuit's materials are sorted into **ground** and **barriers**. Each is merged into a BVH ([three-mesh-bvh](https://github.com/gkjohnson/three-mesh-bvh)), about 124k ground triangles and 78k wall triangles.
- Each wheel casts a ray against the ground BVH. The ground is tagged by surface type, so each wheel knows what it's on.
- The car body is three spheres. They're tested against the barrier BVH with closest-point queries, and collisions are resolved with impulses (restitution plus scraping friction).

### Track data (`game/js/track-data.js`)
- The circuit model has no racing line, so I traced one from the road mesh. The road was rasterised and marched, with dead-end stubs and the Club-circuit link masked out, then smoothed. The result is resampled at 2 m: 2,229 points.
- The line drives the sector gates, lap progress, live delta, minimap, wrong-way detection and track resets.

### Presentation
- **Racing-game loading screen:** crossfading Blender renders of the Jeep on the grid (`game/assets/`), with track and vehicle cards, rotating tips and a progress bar.
- **Attract-mode menu:** after loading, the camera orbits your Jeep on the real grid while the engine idles. You can change the paint here.
- **Driver:** a low-poly race-car driver posed in the seat in Blender. **Two-bone arm IK** keeps his hands on the steering wheel as it turns.
- **Cameras:** chase, far chase, hood and cockpit (the driver's helmet is hidden in cockpit view).
- **Procedural audio** with WebAudio, no sound files: engine (V6 firing frequency), tyre squeal, surface rumble, wind, impacts and start-light beeps.
- Sky with an image-based lighting environment, a sun shadow that follows the car, ACES tone mapping, and working brake lights.

## Tested

The physics was checked headlessly in Node against the real track geometry:
- An AI driver following the racing line completes laps in about 2:36 with no off-track time, no wall contact and no rollover.
- A full-throttle crash test stops at the tyre wall without passing through it.
- Held on the grid at full throttle, the car moves less than 5 cm.

## Project structure

```
index.html                 UI, HUD, loading screen, menus (CSS + markup)
game/js/main.js            renderer, scene/material setup, cameras, timing, ghost, input, driver IK
game/js/vehicle.js         vehicle physics
game/js/collision.js       ground/barrier BVHs and surface types
game/js/track-data.js      traced racing line (2 m spacing)
game/js/audio.js           procedural audio
game/vendor/               three.js r170, GLTFLoader, Sky, three-mesh-bvh (vendored, works offline)
game/assets/               loading-screen renders and render_loading.py (Blender)
race-car-driver-low-poly/glb/  seated driver GLB and pose_driver.py (Blender)
docs/media/                README screenshots and GIFs
serve.py, play.command     local no-cache server / macOS launcher
```

### Regenerating the Blender assets

```bash
# loading-screen renders (front and rear shots)
/Applications/Blender.app/Contents/MacOS/Blender -b --python game/assets/render_loading.py -- shot=front out=game/assets/loading_front.png
# seated driver (run from the repo root)
/Applications/Blender.app/Contents/MacOS/Blender -b race-car-driver-low-poly/source/driver.blend \
  --python race-car-driver-low-poly/glb/pose_driver.py -- scale=0.40 lean=-18 hy_gl=0.92 hz_gl=-0.03 hip=-75 knee=30 render=0
```

## Credits

- **3D models:** Jeep Wrangler Adventure Rubicon (vecarz.com), Circuit de Nevers Magny-Cours 2019 layout, and a low-poly race car driver. These are third-party assets and belong to their original authors; their licenses apply. If you're a rights holder and want an asset removed, please open an issue.
- **Libraries:** [three.js](https://threejs.org/) (MIT) and [three-mesh-bvh](https://github.com/gkjohnson/three-mesh-bvh) (MIT).
- Built with [Claude Code](https://claude.com/claude-code).
