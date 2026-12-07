# CAD V2 technology decision

**Approved by the coordinator.** This amends the Agent 8 foundation at `d3477d28`. The earlier audit, measured baseline and independent fixture references remain historical evidence. This decision governs implementation. [Baseline audit](CAD_EXTRACTION_AUDIT.md) · [Benchmark report](CAD_BENCHMARK_REPORT.md)

| Responsibility | Approved implementation |
| --- | --- |
| Original drawing in the browser | React wrapper over MIT `@mlightcad/cad-simple-viewer` and its MIT DXF stack. Use its documented framework-neutral core and load verified DXF bytes. Exclude the full Vue editor, DWG converter and its browser assets. [Core integration](https://mlightcad.com/cad-viewer/docs/development/integrate-simple-cad-viewer.html) · [Upstream licensing boundary](https://github.com/mlightcad/cad-viewer/blob/main/README.md#license) |
| DXF ingestion | Python ezdxf decodes the verified ASCII DXF for inspection and architectural interpretation. Verify source revision from original input metadata. ezdxf can upgrade legacy DXF internally, including R14. [ezdxf DXF support](https://pypi.org/project/ezdxf/) |
| Plan computation | Custom Python architectural rules with Shapely/GEOS for planar operations and spatial indexing. Direct NumPy use requires a measured justification. The approved reader and geometry packages can depend on NumPy transitively. [Shapely](https://pypi.org/project/shapely/) · [ezdxf dependencies](https://pypi.org/project/ezdxf/) |
| DWG | Native GNU LibreDWG in a backend-only isolated child process. A backend libredwg-web shim or ACadSharp is a fallback candidate after approval and parity verification. The original upload and verified derived ASCII DXF are separate immutable objects. [Provider decision and release gates](DWG_ADAPTER_EVALUATION.md) |
| Execution and product | Existing BullMQ worker runs a local Python CLI launched via argument array. Existing Express, MongoDB, Redis, RustFS, React/Konva, Babylon, canonical floorplan and validation stay in service. Docker Compose retains the same topology with a future worker runtime extension. |

The scaffold pins Python 3.12 and direct optional engine dependencies in `cad-engine/pyproject.toml`. Agent 10 owns verification of exact transitive versions, locks and Linux wheel/GEOS behavior. Agent 9 pins the browser stack and audits its reachable dependency and asset graph. Agent 12 pins the converter build, records source and notices, and verifies Linux resource limits. This foundation does not change deployed dependencies.

First-order acceptance remains empirical. Verify R14 text, stacked fractions, dimensions, nested blocks and font fallback on the exact private office input at working zoom. Test camera landmarks against the extracted metric plan. Score architectural geometry independently of the viewer. Verify real equivalent DWG fixtures before enabling a revision. [Implementation and acceptance](CAD_IMPLEMENTATION_PLAN.md)
