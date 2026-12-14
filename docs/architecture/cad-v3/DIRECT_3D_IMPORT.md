# Direct CAD-to-3D import

## Preparing a drawing

Use a copy of the drawing. Keep the original file intact. Export one floor in model space as an ASCII DXF at actual size, with drawing units set. A 3 m wall should measure 3000 in a millimetre drawing. Known inch, foot, centimetre and metre units also work.

1. Keep both faces of each wall and join their ends at corners. The tagged-plan recognizer looks for parallel faces 75–400 mm apart. Use straight horizontal and vertical LINE entities for this path.
2. Keep conventional door swings if present. For a tagged doorway beside a return wall, draw the opening extent on one wall face, continue the opposite face across the threshold and place D, D1 or D2 near the gap.
3. For a tagged window, keep both jambs and at least one uninterrupted glazing line between them. Place W or V next to the opening, between the jambs. V is represented as a window. Check its sill and height individually.
4. Put each room name inside its boundary, on a separate line from dimensions. Check open spaces such as stairs and lobbies carefully. A single line across an open area does not establish a wall or an enclosed room.
5. Remove furniture, plumbing details, site lines, duplicate plans and irrelevant hatch patterns from the export. Keep wall footprints. Remove unnecessary entities from the exported file rather than relying on layer visibility.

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

## Implementation and evidence

The CAD worker uses deterministic V3.7 extraction. The vision experiment is disconnected from worker startup. The original CLI and offline tooling remain available for separate evaluation. Existing V2, historical V3 and assisted raster workflows retain their contracts.

For small, unclassified, orthogonal drawings with both door and window tags, the engine tries a bounded reconstruction before the general geometry fallback. It merges coincident lines, separates glazing from wall faces, suppresses repeated tread-like strokes, pairs wall faces, measures tagged spans and splits wall axes at junctions. The resulting hosts retain source references. Missing or conflicting tag support abandons this candidate. The regular extraction and recovery paths remain available. The system cannot guarantee detection of every omitted element.

V3.7 can continue a measured wall along a single drawn face. An exterior extension requires four continuous rectangle edges with a measured wall on each side. An interior extension requires a common face joining two wall returns. A small break at a stair can be bridged only with a drawn U-shaped return. A GATE label needs a matching inset line between two jambs. The opening remains editable.

Use **Check estimated wall thickness** below the preview to highlight segments with nominal thickness. Use the room buttons to inspect spaces without a detected access opening. Review widths and access against the original before relying on the layout. Reimport into a new project to use V3.7 on an old drawing. Existing saved versions keep their original geometry.

### Local verification on 14 December 2026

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

