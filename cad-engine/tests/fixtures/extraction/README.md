# Architectural extraction verification

The two JSON inputs are neutral internal record snapshots of the synthetic rectangle and house. `test_extract.py` feeds them through extraction with an inspection test double. Geometry and labels are checked against the existing independent references under `backend/test/cad/fixtures`. Neither the office drawing nor its record dump belongs in this directory.

Use Python 3.12 with Agent 10's engine dependencies and shared geometry utilities. With both implementations in the checkout, run `python -m unittest discover -s cad-engine/tests -p 'test_extract.py' -v`. Set `CAD_EXTRACTION_REAL=1` to invoke the CLI on the exact local datasets. The office test requires the private drawing under `datasets/cad`, checks the dimension-supported inch decision, then probes a suggested region for the published false-pair and remote-footprint regressions. That probe has no independently annotated office accuracy reference.

Build the shared and backend packages with the locked npm dependencies before checking a real CLI response. Pass the reference and source only for the two independent synthetic fixtures.

```text
node cad-engine/tests/fixtures/extraction/verify-canonical.mjs RESPONSE.json backend/test/cad/fixtures/sample_house_mm.json datasets/cad/sample_house_mm.dxf
```

The script checks the frozen wire and canonical schemas, runs the existing architecture scorer, and checks room polygon and ID parity with TypeScript. It exercises the server deriver after a geometry edit and checks that reviewed room labels and structural decisions survive. During first publication seed TypeScript derivation with the extracted rooms. For subsequent edits pass the prior saved level so reviewed room assignments win. Keep the standard review and final validation gates.

Centerline walls use the existing 150 mm thickness. Opening defaults are the existing 2,100 mm door height and 1,200 mm window height with a 900 mm sill. Two verified jambs can yield a generic opening with the provisional door-height default. Structural elevations use the existing 2,700 mm suggestion, with the beam bottom based on its footprint depth. The level ceiling stays unset. Opening and structure defaults are reported through `MISSING_DIMENSION`, and structural candidates require ordinary review.

The frozen output carries wall provenance in `source.ref`, structure witnesses in each suggestion's reason, and bounded aperture and conflict evidence in diagnostics. Opening and room records have no separate source-reference field. Inspect the registered source when resolving an uncertain attachment or reviewing semantic labels. Incomplete wall outlines and comparable working regions require review. Overlaid floors and unusual symbol conventions can require layer or region selection or manual correction.
