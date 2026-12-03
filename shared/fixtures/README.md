# Scan To Design floorplan fixtures

All four JSON documents use schema version 1, millimetres, and valid local references.

| Fixture              | Review | Final | Coverage                                                                                                     |
| -------------------- | ------ | ----- | ------------------------------------------------------------------------------------------------------------ |
| `simple-1bhk.json`   | Pass   | Pass  | Four typed rooms, wall junctions, a door and a window.                                                       |
| `l-shaped-2bhk.json` | Pass   | Pass  | Asymmetric six-room plan with a recessed upper-right corner for the 3D orientation test.                     |
| `with-columns.json`  | Pass   | Fail  | A confirmed beam and a suggested column. Confirming or dismissing the column clears `STRUCTURAL_UNRESOLVED`. |
| `broken-gaps.json`   | Fail   | Fail  | A 300 mm gap in the south wall. `OPEN_ROOM_LOOP` points to `{ x: 2000, y: 0 }`.                              |

`dxf/simple-centerline.dxf` is a synthetic ASCII DXF with the 13 wall centerlines of the simple plan on `A-WALL` and `$INSUNITS` set to millimetres. It contains wall lines only. Regenerate it from the checkout with `node fixtures/dxf/generate.mjs` in `shared`. The other fixture fields are authored expectations for the UI and validation.
