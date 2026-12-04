# Agent 2 source processing

The source worker consumes the frozen shared package on `feat/processing`. Start it from the backend worker host with `startSourceWorker` in `backend/src/worker/index.ts`. It consumes `inspect`, `rasterize`, and `normalize` under the configured BullMQ prefix. The worker uses compiled JavaScript for its isolated tasks, so the backend build must emit `worker/source/task-thread.js` beside `isolation.js`.

## Integration handoff

- Agent 1 supplies the frozen `WorkerRepository` and `SourceObjectStorage` adapters, a connected Redis client, and the shared prefix. For native ESM, pass an instantiated ioredis client with `maxRetriesPerRequest: null` and no `keyPrefix`. The backend host owns client shutdown after closing all three workers.
- The queue job name is `JobPayload.kind`. The API should enqueue `dxf-inspect`, `image-inspect`, or `pdf-rasterize` for the applicable verified source. `source-validate` returns only a verification result. The source processor reads the verified object key and checks its recorded byte length and SHA-256.
- `publishJob` writes inspect metadata or the first immutable floorplan through Agent 1's atomic repository boundary. It must compare the active source, job, version, and attempt and handle duplicate publication. Progress checks stop obsolete work early. If a reset races a PDF write, the old attempt can leave an unreferenced raster at its own key. The object storage port does not expose deletion. Use a lifecycle rule or an integration cleanup process if those objects need reclamation.
- Bind Agent 5's shared `detectRooms` and `suggestStructural` implementations to the worker's dependency ports. The worker passes parser-derived structure hints to that shared code before publication. The parser uses the shared geometry tolerances and contract integrity checks. Room detection, structural suggestion policy, and model validation remain in shared geometry.
- Agent 1 owns the backend manifest and lockfile. Add or reconcile these verified registry pins when integrating. Build the shared package before installing its local backend dependency.

| Runtime dependency                                                       | Pin     | License    | Purpose                                                                                          |
| ------------------------------------------------------------------------ | ------- | ---------- | ------------------------------------------------------------------------------------------------ |
| [dxf-parser](https://www.npmjs.com/package/dxf-parser/v/1.1.2)           | 1.1.2   | MIT        | ASCII CAD parser mandated by the project. About 193 kB unpacked.                                 |
| [pdfjs-dist](https://www.npmjs.com/package/pdfjs-dist/v/6.5.438)         | 6.5.438 | Apache-2.0 | Mozilla PDF parsing, fonts and page rendering. About 37.6 MB unpacked.                           |
| [@napi-rs/canvas](https://www.npmjs.com/package/@napi-rs/canvas/v/1.2.1) | 1.2.1   | MIT        | PDF.js-compatible canvas and PNG/JPEG dimension verification. Includes a platform-native binary. |
| [bullmq](https://www.npmjs.com/package/bullmq/v/6.7.12)                  | 6.7.12  | MIT        | Existing queue architecture, about 3.6 MB unpacked.                                              |
| [ioredis](https://www.npmjs.com/package/ioredis/v/6.1.1)                 | 6.1.1   | MIT        | Instantiated Redis client for the worker host.                                                   |

Agent 0 does not need to change the frozen schemas for this worker. Coordinate the public shared geometry package export with Agent 0 if Agent 5's implementation requires a new entrypoint.

## Processing assumptions

- The unit guess is advisory. For an unknown or implausible declaration, raw extents below 60 suggest metres, extents below 1,000 suggest centimetres, and larger extents suggest millimetres. Inspection preserves raw y-up preview coordinates. Normalization requires explicit units and a role for every inspected layer, including explicit ignores.
- The importer handles planar model space with ordinary 2D entity coordinates. Block inserts support nesting, arrays, base points, scale, and rotation. External references, arbitrary CAD extrusion planes, curved hatch edges, and 3D geometry are outside the tested subset. Hatches use closed polyline or straight-edge exterior boundary paths. Curves used as walls or opening hints are sampled at up to 11.25° intervals.
- The wall-face matcher prefers greater shared length, then coverage, then smaller spacing. Unpaired faces produce warnings and are discarded. The 10 mm shared snap tolerance applies to endpoint snapping and T-junctions. Double-line intersections may shorten or extend a centerline by the combined half-thicknesses plus snap tolerance. Ambiguous linework needs a layer or wall-mode adjustment.
- Openings use projected block extents or swing-arc gap endpoints. Attachment permits 150 mm lateral clearance plus half the wall thickness. Gap closure assumes matching wall thicknesses and a door swing radius of 300–2,400 mm. Default door height is 2,100 mm. Default window height and sill are 1,200 and 900 mm. Linear beam hints use a 200 × 300 mm provisional section. Ceiling height stays unset.
- The defaults are 50 MiB per upload, 500,000 DXF records before expansion, 20 PDF pages, a 30-second source read and a separate 30-second CPU task budget. One CPU task can run per queue in each worker process. Worker-thread V8 old-generation memory is capped at 384 MiB. DXF expansion, flattened points, candidate matching, raster dimensions and PDF scratch surfaces also have explicit limits. Native decoding allocations are controlled through the raster limits. The V8 limit covers the JavaScript heap.
- PNG and JPEG uploads require at least 64 pixels on each side, at most 32 million decoded pixels and sides no larger than 16,384 pixels. PDF output defaults to page 1 and renders the selected page at a longest edge of 4,000 pixels. The original image is its own underlay, while the PDF underlay is a separate PNG. `RasterExtractor.extract` deliberately returns `NOT_IMPLEMENTED` until automatic extraction has a later-phase implementation.
- Structured logs carry project, source, job, attempt and progress identifiers when available. The frozen queue payload has no `requestId`. The worker retains the job ID for cross-process correlation and suppresses third-party parser stdout and stderr.

## Verification

Run the following from the worktree root after installing the dependencies. The backend dependencies were installed locally with `--no-save --package-lock=false` pending integration into Agent 1's manifest.

```powershell
npm ci --prefix shared
npm run build --prefix shared
npm test --prefix shared
$src = Get-ChildItem backend/src -Recurse -Filter *.ts | ForEach-Object FullName
& ./shared/node_modules/.bin/tsc.cmd --strict --skipLibCheck --target es2023 --module esnext --moduleResolution bundler --types node --typeRoots ./backend/node_modules/@types --rootDir backend/src --outDir backend/.worker-build @src
& ./backend/node_modules/.bin/vitest.cmd run backend/src
& ./shared/node_modules/.bin/prettier.cmd --config shared/.prettierrc --check backend/src/dxf backend/src/worker docs/agent-2.md
git diff --check
```

The shared and worker suites passed with 21 tests each. Tests cover the shared synthetic DXF golden, mixed-thickness face pairing, transformed blocks, door gaps, structural candidates, bounded previews, image decoding, PDF PNG pixels and typed worker failures. The compiled worker-thread smoke checked DXF success, malformed input, timeout and heap exhaustion. Redis required authentication. The live queue smoke remains pending an approved local connection configuration. Agent 1's real MongoDB and RustFS adapters and Agent 5's geometry were absent from this worktree, so publication and geometry tests use compatible mocks. Realistic anonymized DXFs and browser end-to-end verification remain integration inputs.
