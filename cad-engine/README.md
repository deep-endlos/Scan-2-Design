# Scan To Design CAD engine

The Python 3.12 CLI inspects a verified ASCII DXF, including a verified DXF derived from DWG. It checks the staged byte length, SHA-256 and original `$ACADVER`, then uses ezdxf for decoding and Shapely for planar geometry. The existing worker owns conversion, process isolation, cancellation escalation and publication. [Frozen CAD V2 contract](../docs/architecture/cad-v2/CAD_CONTRACTS.md)

## Locked installation

From the repository root on Linux, install and verify the wheels before building the local package. The `engine` extra declares the approved runtime dependencies. `--no-deps --no-build-isolation` keeps the package build on the locked environment. On Windows use the venv's `Scripts/python.exe` for the same commands.

```sh
python3.12 -m venv cad-engine/.venv
cad-engine/.venv/bin/python -m pip install --require-hashes --only-binary=:all: \
  -r cad-engine/requirements-engine.txt -r cad-engine/requirements-build.txt
cad-engine/.venv/bin/python -m pip install --no-build-isolation --no-deps './cad-engine[engine]'
cad-engine/.venv/bin/python -m pip check
```

The runtime lock includes ezdxf 1.4.5 (MIT) and Shapely 2.1.2 (BSD-3-Clause), with transitive `fonttools`, `numpy`, `pyparsing` and `typing-extensions`. No code imports NumPy directly. The tested x86-64 Linux Shapely wheel contains GEOS 3.13.1 (LGPL-2.1). Keep the wheel notices with distributed runtimes. The wheel-only install fails if the platform has no compatible pinned wheel. [ezdxf release](https://pypi.org/project/ezdxf/1.4.5/) · [Shapely release](https://pypi.org/project/shapely/2.1.2/)

## Commands and Python interfaces

```text
python -m cad_engine inspect INPUT.dxf --request REQUEST.json --output INSPECTION.json
python -m cad_engine extract INPUT.dxf --request REQUEST.json --output EXTRACTION.json
```

Use a private invocation directory and a fresh output path. The CLI writes version 1 JSON atomically, with empty stdout. DXF library logs stay out of the reply and CLI error messages. Exit 0 covers successful inspection or a typed review decision. Exit 2 identifies an invalid request or artifact mismatch. Exit 1 covers unsupported format, malformed data, resource limits and engine failures. Cooperative interruption exits 130.

- `cad_engine.ingest.read_dxf(path, request)` verifies and decodes one byte snapshot. It returns frozen `CadRecords` plus diagnostics. IDs are derived from the verified digest, authored handle, ordered INSERT path, and part ordinal. Source coordinates are WCS drawing units. Model-space path and hatch geometry define the bounds. Top-level layer counts cover authored model and paper entities, including INSERTs and otherwise unsupported entities.
- `cad_engine.ingest.inspection.inspect_drawing(drawing, request)` returns header and dimensional unit evidence. Architectural formatting alone is tentative. Conflicting or missing evidence returns `AMBIGUOUS_UNITS`. The mode and region decisions belong to architectural extraction.
- `cad_engine.ingest.units.resolve_units(drawing, override=None)` provides confidence and representative source refs to Python callers. A confirmed override wins. Model dimensions compare measured spans with explicit imperial or metric display text. Only dimensions with a credible unscaled length factor contribute. `cad_engine.geometry.wcs_to_mm` applies the frozen conversion factor once, preserving origin and Y-up orientation.
- `cad_engine.ingest.metadata.drawing_metadata(drawing)` exposes optional local details by record ID, including original and decoded revision, audit counts, layer and entity style, block units, and dimension graphics references. Frozen plain-dict mocks return `None`. The inspection reply carries only fields from the frozen schema.
- `cad_engine.geometry.planar` provides `SpatialIndex`, `intersection`, `distance`, `overlap_ratio`, `snap_to_reference`, `merge_collinear`, `polygonize_lines`, `oriented_footprint`, `validity_reason`, `repair_geometry` and `duplicate_geometry`. Use a single unit throughout each operation. Snapping uses reference vertices. Line merging preserves graph junctions and bends. Polygonization returns the unused linework and invalid rings alongside polygons.

The extraction entry point uses the same reader and dispatches to Agent 11's `extract_drawing`. The frozen contract vectors in `tests/fixtures/contract-v1.json` provide mock records for that work.

## Supported content and limits

The accepted ASCII revision codes are `AC1009`, `AC1012`, `AC1014`, `AC1015`, `AC1018`, `AC1021`, `AC1024`, `AC1027` and `AC1032`. A complete header with the original revision is required. R13 and R14 can be upgraded in memory by ezdxf. Records without usable authored handles are reported as unsupported because their source identity cannot be preserved.

The reader preserves source ownership, local nested INSERTs and arrays, mirrored and non-uniform transforms, layer 0 inheritance, BYLAYER and BYBLOCK styles, bulges, supported planar paths, hatch shells and holes, text anchors, and dimension measurements and graphic references. Path coordinates use a 0.01 drawing-unit curve subdivision tolerance after transforms. Non-uniformly transformed arcs retain an internal center but supply no circular swing hint. Hatch loops with disconnected edges or ambiguous nesting are reported explicitly. Standalone splines, clipped inserts, proxy entities, images, meshes and non-XY geometry can appear as diagnostic or ignored records. Paper and unknown ownership are excluded from model bounds and must stay out of topology. External block references are left unresolved. Font rendering and display of dimension graphics are handled by the independent source viewer.

| Budget | Ceiling |
| --- | ---: |
| Verified DXF / request / reply | 100 MiB / 128 KiB / 8 MiB |
| Source tags / records | 2,000,000 / 500,000 |
| Single recovery pass / total audit findings | 16 MiB and 250,000 tags / 10,000 |
| INSERT depth / expansion visits / emitted records | 32 / 500,000 / 500,000 |
| Flattened vertices per path / overall | 8,192 / 1,000,000 |
| Hatch boundaries / distinct layers | 128 per hatch / 4,096 |
| Text per value / total annotation text | 16,384 / 1,000,000 characters |
| Maximum supported absolute coordinate / diagnostic examples | 10¹² drawing units / 20 per code |

## Verification

Use Node 24 for the independent raw inventory and TypeScript schema checks. `CAD_REQUIRE_DATASETS=1` makes absent exact local fixtures a test failure. The test can use an explicit Node path via `CAD_TEST_NODE`. Private data belongs in the ignored directory described in the [CAD dataset guide](../docs/testing/CAD_DATASET_GUIDE.md).

```sh
npm --prefix shared ci
npm --prefix shared run build
CAD_REQUIRE_DATASETS=1 CAD_VALIDATE_WIRE=1 cad-engine/.venv/bin/python -m unittest discover -s cad-engine/tests -v
cad-engine/.venv/bin/python cad-engine/tests/test_ingest_benchmark.py --runs 7
```

The Linux benchmark measures elapsed time and peak resident memory in fresh inspection processes. It includes startup, artifact verification, reading and reply publication. Architectural scoring and production worker limits are separate acceptance gates.
