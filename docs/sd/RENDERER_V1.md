# Renderer V1

Open an approved project in Design Studio and choose **Render**. In 2D the button enters the interior walk camera. From 3D it keeps the current camera. Ceilings appear in the walk view and whenever you frame a render, as they do in the image. The Ceiling button hides them in the live view only. Drag to look around and use WASD to move. Check the 16∶9 composition, choose Daylight or Neutral clay, adjust exposure in stops and select draft or standard. Select **Render current view**. You can leave the project and return to the gallery. Select a completed image to open the PNG.

## Data flow

The project ownership middleware protects all three routes under `/api/v1/scan-design/projects/:id/renders`. POST accepts the strict V1 schema in `shared/src/contracts/render.ts` and requires the current approved floorplan and saved design revision. GET lists the last 50 requests. GET `/:renderId/image` streams the project's completed image from RustFS. MongoDB stores status and metrics in `sd_renders`. The dedicated BullMQ queue `cycles-v1` uses the existing Redis prefix. The worker reloads the pinned immutable versions even if the project has advanced.

The Node 24 exporter builds an isolated Babylon scene with the Studio mesh builder. The GLB carries Babylon PBR factors, transformed UVs, IDs, roles and a finish index in node extras. The export is a job bundle. Catalogue maps are separate original JPEGs supplied by the worker from the pinned asset revisions. The GLB alone does not contain those JPEGs. Colour uses sRGB. Roughness and tangent-space OpenGL normals use non-colour data. The physical repeats come from the catalogue dimensions, which the current seed marks as estimates. Placed furniture travels separately. The worker stages each catalogue model beside a furniture.json with positions, and Cycles imports it after the architecture. It drops the retired specular-glossiness extension from the job copy so colours match Studio. Clay covers furniture too. Studio helper nodes, selections, visibility overrides and temporary finish previews are excluded.

Coordinates are Babylon metres, Y up. The serializer reflects X. Blender then maps glTF Y up to Z up, giving (-x, -z, y) for both camera points. Vertical sensor fit preserves the vertical field of view in radians. Import checks element identity and horizontal room surface winding. Cycles uses the bundled [Garden Nook](https://polyhaven.com/a/garden_nook) 2K HDRI by Dimitrios Savva and Jarod Guest (Poly Haven, CC0) for daylight and the exterior. The HDRI contains direct sunlight, so there is no second sun. See Interior daylight below for its balance and the exposure. A single thin pane reflects at grazing angles and passes light straight through. The view uses AgX with medium high contrast. Cycles allows eight diffuse bounces and uses OpenImageDenoise.

## Interior daylight

The lighting aims for a bright, evenly lit daytime room. It is an artistic balance, not a daylight simulation. The constants are at the top of `deploy/render.py`.

- **Sun and sky.** About 11 pixels of the HDRI hold over 80% of its light. Radiance above 10 is scaled to 0.1, which keeps sun direction and shadows while limiting clipped floor patches. Light saturation is 0.55 so white paint stays close to neutral. World strength is 4.
- **Room fill.** Every ceiling gets an emissive copy 20 mm below it. Rooms without windows are therefore lit too. The panels are invisible to the camera and reflections and cast no shadow. Outdoor areas have no ceiling and get no fill.
- **Metering.** A 160 by 90 pass measures the median diffuse light on visible surfaces, excluding surface colour. Exposure brings that median to a fixed target, so dark finishes stay dark. The Exposure slider adds stops to the metered result. The same camera gives the same exposure.
- **Backdrop.** The garden seen by the camera follows the metered exposure and stays readable from bright and dark rooms.

Every PNG, including drafts and clay, carries a translucent NestLIKE watermark in the lower right corner. It is drawn into the stored image after the black image check. No unmarked copy is kept.

## Surface fidelity

The Garden Nook lookup rotates by −75° about world Z. The same rotation applies to the visible sky, reflections and illumination. Sunlight stays fixed relative to the house when the camera moves. Window orientation and obstructions determine which surfaces receive direct light.

The shared scene places warm white skirting 80 mm high and 12 mm deep along straight interior wall bases, using the clipped edges to stop at openings. It picks the host wall and retains its own paint when wallpaper changes. These boards are visual trim only. They leave room areas and floorplan revisions unchanged.

Cycles uses a satin coat over finished floors, a soft sheen over wall coverings and fine bump detail on painted plaster. The floor coat follows the source normals. A 1.5 mm shading bevel catches highlights on trim and frames without changing the opening dimensions. Studio retains its interactive shading and the same underlying maps.

The Cycles camera uses the walk camera's 25 mm near clip. When it clips the near wall face, the opposite face is seen from inside the wall. Cycles hides wall back faces from camera rays only, matching Babylon while preserving indirect light and shadows. The renderer rejects PNGs whose RGB channels never exceed 8/255, including dithered black images. This can also reject intentionally near-black exposures.

For the one-bedroom starter, set `SD_RENDER_WALL_TEST=1` when running the browser regression below to reproduce a view 1 mm from the southern wall. The test checks the decoded gallery pixels after reload.

Room floors stop at the wall faces. The shared builder spans each zero-sill door, arch or open passage with an upward-facing surface between the jambs at the level elevation. Its stable mesh ID belongs to the aperture. It borrows the floor selection and finish from the room 1 mm beyond the positive wall face, then tries the opposite face. Without a host it uses the default floor material and opening selection. A finish change between rooms thus occurs at one wall face. Room areas, boundaries and holes stay unchanged.

Studio and daylight export use the same linear base colours, including charcoal (#3a3f45) for doors and window frames. Clay overrides opaque materials intentionally. Lighting and tone mapping differ between engines. The [ambientCG metadata](https://ambientcg.com/api/v2/full_json?id=WoodFloor007,Tiles043,Wallpaper002C) reported zero for all three physical dimensions on 2026-12-22. Keep revision 1 marked estimated. All three colour images are 2048 by 2048. WoodFloor007 and Tiles043 repeat every 2 m on both axes, Wallpaper002C every 1 m. For each metre of planar geometry the browser scales UVs by 0.5 or 1. Export applies the same scale and flips V for glTF. Blender's importer restores V. Check colour, OpenGL normal and roughness at the same scale.

The bundled file is [garden_nook_2k.hdr](https://dl.polyhaven.org/file/ph-assets/HDRIs/hdr/2k/garden_nook_2k.hdr), SHA-256 fe1cbe0b62d5a4696626afc7b66d172a8de670b9092af1fdee9302d86748fde1. Rendering requires no external asset requests.

## Local operation

Build the existing Compose project with the same env file and overlays used for the app. Include `renderer` alongside `api` and `frontend`. The renderer target in `deploy/backend.Dockerfile` includes headless Blender via bpy 4.5.3. Default configuration uses `CYCLES_DEVICE=CPU`, `RENDER_CPUS=6`, one job at a time, a 3 GiB container limit and a 10 minute timeout per subprocess. GPU hardware and drivers are not provisioned or tested. The worker requires MongoDB, Redis and RustFS. It has no listening port.

For standalone replay use an isolated working directory with a trusted `snapshot.json` containing `document`, optional approved `cadDraft`, `design` (including ordered assets and finishes), and `settings`. Stage the asset maps as `0-color.jpg`, `0-normalGL.jpg`, `0-roughness.jpg`, etc., using zero-based asset indices. Run these commands inside the renderer image in that directory.

```sh
node /app/frontend/src/viewer3d/export.mjs
python /app/render.py
```

Outputs are `scene.glb`, `settings.json`, `image.png` and `metrics.json`. Keep project snapshots and renders out of version control. The app removes temporary files after publication.

## Daylight validation, 2026-12-22

The timings in this and the following sections predate the interior daylight and watermark changes.

Replayed the four original apartment assignments at the camera documented below. Each 1024 × 576 still used the standard 48 sample limit and zero user exposure adjustment. Each export had four threshold meshes. The original references predate the Studio trim adjustment. Checks compared Babylon texture scales and linear trim factors with GLB data and measured triangle edge lengths against imported UV distances in Blender for all three materials.

| Still | Seconds | Peak MiB |
| --- | ---: | ---: |
| Clay | 83.01 | 898 |
| Wood and paint | 79.00 | 937 |
| Tile and wallpaper | 109.78 | 971 |
| Wood, paint and wallpaper | 73.01 | 972 |
| CAD house, 12 rooms | 116.92 | 937 |
| Approved RoomPlan room | 90.92 | 898 |

Builds and browser checks overlapped parts of this batch. These are observed durations under load. The CAD view shows a thin dark corner seam. The scan shows daylight above six 2430 mm walls under its 2515 mm ceiling. Both preserve source geometry. A separate five-room scan in layout review rendered as a private standalone draft in 5.23 seconds. No project versions changed.

### Timing check

The gallery displays the Python timer from after module imports through PNG write. Browser wait also includes queueing, reading assets, export, process startup, publication, polling at 2.5 second intervals and image loading. With six CPUs, the same wood draft and camera gave these individual measurements.

| Path | Python seconds | Observed seconds |
| --- | ---: | ---: |
| Standalone | 5.63 | — |
| App with viewport closed | 5.46 | 7.88 to completed status |
| App with Playwright software WebGL | 10.72 | 17.61 to decoded image |
| Same browser during another render | 17.62 | 29.69 to decoded image |

Decoded browser and standalone RGB pixels matched exactly. The timing change is consistent with CPU contention, especially with software WebGL. This small comparison cannot attribute the historical 108.7 second standard job to a specific process. Compare identical snapshots, device quotas and host loads when profiling.

## Original CPU validation

A saved four-room apartment produced 127 meshes. Its outer bounds including wall thickness measured 8.2 × 6.2 × 2.7 m. Validation used temporary finish assignments without changing the saved design. The camera was at (4.03, 1.45, 3.19) aimed at (1, 0.92, 1.25) with vertical FOV 0.90 radians. These are individual measurements with a six-CPU Docker quota, measured from after bpy import through PNG write. Peak RSS covers the Python process, excluding Node, Docker and the queue.

| Interior | Resolution | Sample limit | Seconds | Peak MiB |
| --- | --- | ---: | ---: | ---: |
| Clay | 1024 × 576 | 48 | 44.39 | 804 |
| Wood and paint | 1024 × 576 | 48 | 51.54 | 844 |
| Tile and wallpaper | 1024 × 576 | 48 | 53.41 | 881 |
| Wood, paint and wallpaper | 1024 × 576 | 48 | 52.08 | 882 |
| Same finished room, draft | 512 × 288 | 8 | 4.64 | 542 |

Draft preserved composition and the shadow direction but softened the grain and wallpaper pattern. Standard showed sharper floor seams and more even shadow gradients. The initial measurements preceded the final Studio charcoal trim adjustment.

For browser regression testing set `SD_PRODUCT_URL`, `SD_RENDER_PROJECT` and, when authenticated, `SD_RENDER_SESSION` to a private Playwright storage-state path. Run `node node_modules/@playwright/test/cli.js test --config e2e/playwright.config.ts` from frontend. This creates a real draft render and checks gallery persistence, stale revisions and invalid schema versions.
