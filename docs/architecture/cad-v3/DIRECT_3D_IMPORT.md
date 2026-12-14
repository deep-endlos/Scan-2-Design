# Direct CAD-to-3D import

## Preparing a drawing

Customers and drafters should follow the [CAD upload guide](../../CAD_UPLOAD_GUIDE.md). It relies on named wall and window layers, closed wall outlines and door swings.

Plans drawn entirely on layer 0 can still reach 3D through the tagged-plan recognizer described below, which needs:

1. Straight horizontal and vertical LINE entities, with parallel wall faces 75–400 mm apart.
2. A D, D1 or D2 tag near each tagged doorway, with the opening drawn on one wall face and the opposite face continued across the threshold.
3. A W or V tag between the jambs of each tagged window, with at least one uninterrupted glazing line. V is represented as a window.
4. Both door and window tags for the tagged path. Unmatched tags remain review items when independent supported rooms survive.

The measured-room path can work without tags. Leave room sizes such as `10'-3" X 11'-0"` inside their rooms. Keep both wall faces. Size text helps check a room and cannot create an absent wall.

## Using the app

Select **Upload floor plan**. A usable V3 draft opens directly in the Babylon viewer. Orbit, switch to top-down, toggle ceilings and adjust the model dimensions. **Edit in 2D** opens source comparison and wall tools on demand.

| Suggested value | Millimetres |
| --- | ---: |
| Ceiling height | 2700 |
| Door height | 2100 |
| Window height | 1200 |
| Window sill above floor | 900 |
| Beam depth below ceiling | 300 |

The preview uses the existing residential defaults policy. It leaves the imported version and unknown elevations intact. **Save dimensions** writes a new version. Accepted defaults carry their policy ID. Entered values are recorded as user choices. Measured or individually entered heights stay unchanged when applying defaults.

After saving, use **Inspect an element** or pick a surface to adjust a single opening, assign a room type or review structural suggestions. Validate the saved model to proceed. The server checks the exact version and controls all subsequent transitions.

If the importer asks for scale or region, confirm it against the original drawing. If the model has no rooms, invalid geometry or unresolved dimensions, use the repair controls or upload a simplified copy. Only closed rooms receive floor and ceiling surfaces. A wall-end warning can mean a space is missing even when validation passes.

## Repairing a local import

Use **View CAD drawing** on the model screen to open the original without leaving the preview. **Partial model** flags five or more loose ends, unresolved room or opening labels, unmatched sizes, or a draft built from individual sized rooms. The five-end cutoff is provisional. The import findings remain linked to the original extraction after manual corrections.

1. Choose **Edit in 2D** and keep the CAD drawing in model space with camera linking on. Select a location under **Check these areas from the import** to centre the linked views.
2. Choose **Repair area** and drag over loose ends on the original drawing. The editor checks opposing, aligned ends 10?2000 mm apart inside the box. It excludes intervening walls and offers up to three short connections. Check for omitted doors and windows before accepting a connection.
3. Choose **Trace over CAD** to draw wall centre lines directly over the original. Click a start and end, then repeat. Use **Done** to return to pan and zoom. Check the new wall thickness in the inspector. Undo and redo work across both tools.
4. If extraction stopped at source review, expand **Trace manually from the CAD drawing**, confirm the original unit and choose **Start tracing**. This creates an empty user layout linked to the verified source. It preserves the original file and does not fabricate an extraction trace.

## Implementation and evidence

The CAD worker uses deterministic V3.8 extraction. The vision experiment is disconnected from worker startup. The original CLI and offline tooling remain available for separate evaluation. Existing V2, historical V3 and assisted raster workflows retain their contracts.

For small, unclassified, orthogonal drawings with both door and window tags, the engine tries a bounded reconstruction before the general geometry fallback. It merges coincident lines, separates glazing from wall faces, suppresses repeated tread-like strokes, pairs wall faces, measures tagged spans and splits wall axes at junctions. The resulting hosts retain source references. An unsupported tag is marked for review. An invalid wall graph still blocks publication. The regular extraction and recovery paths remain available. The system cannot guarantee detection of every omitted element.

V3.8 compares recovered clear interior polygons with feet-and-inches labels in the selected region. Each dimension must be within 75 mm in either orientation and the room must occupy at least 95% of its bounding rectangle. A measured candidate requires four independently paired sides. Gaps over 1350 mm or more than 60% missing coverage on a side block that candidate. Opening tags, aligned glazing bars or a quarter swing can support a measured break. The candidate must improve the number of distinct matches and retain previously hosted openings. Exact ties keep the original draft. The search is bounded and skips explicit layer or wall mode choices.

Run `cad-engine/tools/vision/room_score.py` with explicit local DXF paths and `cad-engine/src` on PYTHONPATH. It selects the first suggested region on ambiguous sheets and counts model-space size labels across the entire sheet. The score uses the same sizes that guide reconstruction. The fixed-output shuffle is a sanity check only. Neither score establishes architectural accuracy, room access or complete opening recovery.

V3.7 can continue a measured wall along a single drawn face. An exterior extension requires four continuous rectangle edges with a measured wall on each side. An interior extension requires a common face joining two wall returns. A small break at a stair can be bridged only with a drawn U-shaped return. A GATE label needs a matching inset line between two jambs. The opening remains editable.

Use **Check estimated wall thickness** below the preview to highlight segments with nominal thickness. Use the room buttons to inspect spaces without a detected access opening. Review widths and access against the original before relying on the layout. Reimport into a new project to use V3.8 on an old drawing. Existing saved versions keep their original geometry.

### Local V3.8 checks on 14 December 2026

The house-plan run used all 40 local house-plan DXFs with 437 parseable model-space dimension labels. The V3.7 control used revision `42f5e56e`. Both runs used the same scorer. Each room counted at most once, with its text anchor inside or within 75 mm of the clear polygon. Multi-plan sheets contribute labels from the entire sheet but only the first selected region produces a draft.

| Engine | Room-size matches | Drawings with a match | Matches after a fixed-output shuffle |
| --- | ---: | ---: | ---: |
| V3.7 | 6 | 2 | 0 |
| V3.8 | 42 | 17 | 2 |

The earlier prototype used a different set and scoring approach. The comparison above cannot establish equivalent performance. The app contracts accepted 36 drafts and four review responses on these 40 inputs. A separate unscored contract check covered 12 approved development exports and four controls. It accepted 15 drafts and one review response. Contract acceptance does not establish architectural correctness or readiness for 3D.

Local Chrome checks recovered seven rooms and eleven openings in the tagged house. Two additional examples remained partial with three rooms and two openings, and one room and no openings. An offline synthetic symbol trial returned one hint and did not change the review outcome.

### Earlier local verification on 14 December 2026

| Drawing | Result |
| --- | --- |
| 23 × 33 ft residential DXF, original engine with vision off | 5 wall segments, 1 opening, 0 rooms |
| Same DXF, V3.6 | 19 wall segments, 5 doors, 5 windows including two ventilators, 4 enclosed rooms |
| Same DXF, V3.7 | 24 wall segments, 5 doors, 5 windows including two ventilators, 1 gate opening, 7 enclosed spaces, 0 dangling ends |
| Prior 33 × 33 ft furnished DXF, V3.6 without vision | 48 wall segments, 0 openings, 0 rooms. Requires repair or a different input. |

The original 23 × 33 ft drawing previously lost the left perimeter and two cross walls. V3.7 recovers the lobby, central circulation area and stair enclosure in addition to the bedroom, bath, W.C. and living hall. Six segments have partly or entirely inferred thickness. The W.C. assignment uses a nearby label and the dimensions in its text. Two spaces remain untyped. The lobby has no detected doorway. Check openings beside the stairs and lobby. There is no generated stair flight.

In Chrome the unmodified V3.7 import went straight to a temporary 2700 mm 3D preview. The wall inspector and the lobby access warning identified the affected elements. On a separate test import, a saved ceiling of 2900 mm survived reload. Assigning passage and staircase to the two untyped spaces allowed review and final validation to pass. The access advisory is independent of the validation gate.

Separate V3.6 copies verified the initial 2700 mm preview, persistence of a 2900 mm ceiling, persistence of a 1150 mm window height, return from the optional editor and passing review and final validation. These checks do not establish architectural completeness or broad accuracy. No private source or screenshot belongs in Git.

The V3 browser suite includes direct preview, invalid height rejection, explicit saving, structural confirmation, source replacement, unit ambiguity, 2D repair and regression checks on control drawings. Run it with the existing Playwright configuration against a disposable loopback-only stack. The suite creates projects.

