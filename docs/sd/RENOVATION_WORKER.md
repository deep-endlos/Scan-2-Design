# Renovation worker

A small 3D worker appears in the Design Studio's 3D view when a finish is picked and
"applies" it while the new finish spreads over the wall or floor. It is decoration only:
the finish is saved first, in the usual way, and the effect can be dropped at any moment.

## Code (`frontend/src/viewer3d/renovation/`)

| File | Role |
|---|---|
| `config.ts` | Asset manifest, tool grips, operations, timing, texture grid sizes, on/off preference |
| `assets.ts` | Lazy loading and caching of the GLBs; everything sits under one transient root |
| `motion.ts` | Full-body work animations for the skeleton (inverse kinematics) |
| `placement.ts` | Finds a clear spot in the room; pure and unit-tested |
| `reveal.ts` | Moving mask between the old and new finish |
| `controller.ts` | States: idle, preparing, spawning, working, completing, cleanup |

`useDesign` (`DesignStudio.tsx`) sends a cue when a finish is picked. Undo, redo, reload and
removing a finish send none. `Viewer3D` cancels any running effect before each design change,
so the design always wins and nothing queues up.

## Decisions

- **Animation is made in code.** The only clip supplied is "Idle", and it is never played
  (it is dropped on load). Every frame starts from the rest pose, and legs, hips, back, head
  and both arms are driven by the job. This also keeps the tool on the surface.

| Job | What the worker does |
|---|---|
| Paint | Long roller strokes, dipping at the knees and stretching up, other hand on hip |
| Wallpaper | Holds the paper with one hand and sweeps it down into a squat |
| Wall tiles | Wide trowel arcs, weight swinging from foot to foot, other hand on the wall |
| Floor tiles, other floors | Kneels on one hand and rocks with each sweep |
| Wood floor | Rises with the mallet and drops into each strike |
| Finished | Stands up, hops and gives a pumping thumbs-up |

- **Reveal.** Two private material copies, old and new, draw the same geometry with opposite
  masks. Each pixel is drawn once, so there is no z-fighting. Shared materials are not edited,
  and the normal finish is back in place when the work ends.
- **No fitting spot, missing files or slow textures (over 5 s):** the finish simply appears.
- **Renders are separate.** Cycles builds its scene on the server from the saved design. The
  worker is also marked `transient`, cannot be picked and is not serialised.

## Assets

`scripts/prepare-renovation-assets.mjs` turns the supplied files into `frontend/public/renovation/`.
Tool textures go from 2048 to 512 px. `.gitignore` and `.dockerignore` have exceptions for this folder.

| File | Supplied | Served | Triangles |
|---|---|---|---|
| Worker (34 bones, Idle) | 1.53 MiB | 1.53 MiB | 10,000 |
| Paint roller | 5.87 MiB | 0.96 MiB | 39,222 |
| Notched trowel | 7.28 MiB | 0.52 MiB | 10,000 |
| Rubber mallet | 5.09 MiB | 0.46 MiB | 10,000 |
| Paint bucket | 8.13 MiB | 0.57 MiB | 10,000 |
| Wallpaper smoother (from an untextured STL, plain orange) | 0.48 MiB | 0.23 MiB | 10,000 |

## Limits

- The worker stays in one spot; there is no walking clip. On long walls the finish spreads past its reach.
- New tiled or plank textures need an entry in `CELLS` (`config.ts`), or a 4 × 4 grid is assumed.
- Beside a column or doorway the worker turns up to 60 degrees to reach the narrow strip of wall.
  A wall that is one full-width opening has nothing to work on, so its finish simply appears.
- The worker keeps clear of placed furniture; in a full room the finish simply appears.
- Outer wall faces have no room to stand in, so they change without the worker.
