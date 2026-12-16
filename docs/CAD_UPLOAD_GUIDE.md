# Preparing a CAD floor plan for Scan To Design

Scan To Design checks a single model-space plan before deciding how to open it.
A supported plan can open a 3D preview with suggested heights. A partial plan opens
in 2D with the original import findings. If recognition cannot produce a draft,
choose the units, area or layers requested, or start a manual trace. A file that
fails format or integrity checks must be replaced.

If two plan options share a sheet, choose the area for one option. Use separate projects to keep both drafts.

These steps improve recognition. Some drawings still need manual repair. Work on a copy and keep your original file.

## The five rules that matter most

1. **Put walls on a layer called `WALLS` and windows on a layer called `WINDOWS`.**
2. **Draw each wall as a closed outline** showing both faces, 75–400 mm thick.
3. **Draw a swing arc on every door.**
4. **Set the drawing units**, and draw at real size.
5. **Keep one floor plan per file**, in model space, saved as an ASCII DXF.

## File

| | Requirement |
| --- | --- |
| Format | ASCII DXF, AutoCAD R12 to 2018 format |
| Not accepted | DWG and binary DXF. In your CAD program, use *Save As* and choose ASCII DXF. |
| Size | Up to 50 MB |
| Where to draw | Model space. A plan that exists only on a layout sheet is not read. |
| Floors | One. If a sheet has several plans, we ask you to choose one. |
| External references | Bind them into the drawing before exporting. |

No CAD file? Upload a PDF, JPG or PNG instead. You set the scale and trace the walls over it.

## Units and scale

Draw at real size and set the units to millimetres, centimetres, metres, inches or feet. In AutoCAD, use the `UNITS` command.

**Check it:** measure a wall you know. A 3 m wall should read 3000 in millimetres, 3 in metres, or about 118 in inches. If the unit is wrong, the model can open at the wrong size without a warning.

## Layers

Layer names tell us what each line means. These names work, in capitals or lowercase:

| Element | Use | Also recognised |
| --- | --- | --- |
| Walls | `WALLS` | `WALL`, `A-WALL`, `PARTITION`, `MASONRY` |
| Windows | `WINDOWS` | `WINDOW`, `WIN`, `A-GLAZ` |
| Doors | `DOORS` | `DOOR`, `A-DOOR` |
| Columns | `COLUMNS` | `COLUMN`, `COL`, `PILLAR` |
| Beams | `BEAMS` | `BEAM`, `BM` |
| Furniture | `FURNITURE` | `FURN` |

Avoid short codes such as `W-1` or `D-1`. Avoid leaving everything on layer `0`, which is the most common reason a plan does not become a 3D model.

## Walls

- Draw both faces. A single line is not read as a wall.
- Use closed polylines or solid hatches. Separate lines also work, but a door close to a corner can then create a false thick wall.
- Keep walls between 75 and 400 mm thick. Anything under 50 mm is ignored.
- Make corners meet exactly. A 50 mm gap can stop a room from closing.
- Use straight walls. Curved walls are not supported.
- Align the plan with the horizontal and vertical axes. Turn a rotated plan before exporting.

## Doors and openings

- Leave a gap in the wall and draw the door leaf with its quarter-circle swing.
- Double doors work when each leaf has its own swing.
- A gap with no swing is not recognised as a door, and the rooms beside it may not close. A label alone cannot establish an opening. In assisted imports a label such as `D1` can help locate an opening with a drawn threshold and jambs.
- A measured gap with jambs and an ARCH label can appear as a generic opening. Check the width and height in 2D. Add sliding doors manually.

## Windows

On measured plans, paired glazing lines can identify a window even when the wall outlines run through it. Check the placement against the CAD overlay.

- Leave a gap in the wall and fill it with two to four parallel lines on the `WINDOWS` layer, running the full width of the window.
- Make the lines span the thickness of the wall. A single line or an empty gap is not recognised.

## Rooms

- Every room must be fully enclosed by walls, doors and windows.
- Write the room name inside the room, for example `BEDROOM`, `KITCHEN`, `TOILET` or `LIVING`.
- Put the room size on a separate line, not after the name:

  ```text
  BEDROOM
  12'-0" X 11'-0"
  ```

## Columns and beams

Draw each one as a closed outline or hatch on its own layer. We show them as suggestions for you to confirm.

## Remove before exporting

Delete these from your copy. Switching their layer off may not be enough.

- Furniture and sanitary fittings, unless they are on a `FURNITURE` layer
- Plot boundaries, roads, cars, trees and title blocks
- Elevations, sections, details and other floors
- Floor patterns and tile hatches

## Final check

- [ ] One floor, in model space
- [ ] Units set, and one known wall measured
- [ ] Walls on `WALLS`, as closed outlines
- [ ] Windows on `WINDOWS`, with two to four lines each
- [ ] A swing on every door
- [ ] No gaps at corners
- [ ] A name inside every room
- [ ] Saved as ASCII DXF

## If something goes wrong

| What you see | Likely cause | What to do |
| --- | --- | --- |
| "DWG uploads are unavailable" | The file is a DWG | Save it as ASCII DXF |
| "Which unit was this drawing made in?" | Units are missing or do not fit the drawing | Choose the unit, or set it and export again |
| "Choose the floor plan" | More than one plan on the sheet | Pick one |
| "We couldn't tell what this drawing shows" | Walls are on layer `0` or an unclear layer, or the plan is on a layout sheet | Rename the layers or assign them on screen |
| "We couldn't find the walls" | Single-line walls, or walls under 50 mm | Draw both faces |
| "No closed room was found" | A gap at a corner, a door without a swing, or a window not on `WINDOWS` | Fix it in your file, or use *Edit in 2D* |
| Some rooms are missing in 3D | Those rooms are not fully enclosed | Close the gaps in *Edit in 2D* |

## If part of the plan is missing

**Overlay CAD** places the editable geometry over the verified drawing in model space.
Adjust CAD opacity or turn off the overlay for side-by-side comparison. Room labels
show interior area. Wall lengths run between wall nodes. Overall dimensions span
the recovered plan, which may be smaller than the source.

Choose **Trace from scratch** to start a blank trace. The first completed wall replaces the current layout after confirmation.
The new version keeps the source and its coordinate frame. Use **Undo** during
the same editing session to restore the previous geometry. The original import
findings remain attached to the source even after repairs.

Use **View CAD drawing** to compare the original with the model. In **Edit in 2D**, keep the cameras linked and use **Repair area** to select loose wall ends. Check that the gap is not a doorway before closing it. Use **Trace over CAD** to draw a missing wall with two clicks. Check its thickness before continuing.

If no layout was recovered, open **Trace manually from the CAD drawing** at source review and choose the drawing unit. The original CAD file stays available while you draw.

## After import

Compare the 3D model with your drawing before designing with it. A floor plan has no heights, so we suggest a 2700 mm ceiling, 2100 mm doors, and 1200 mm windows set 900 mm above the floor. Change them to match your home.

## Draw over a CAD plan

Use the floor plan palette beside the registered Model view. Turn on **Overlay CAD** and **Snap to CAD** to align edits with the source. Layer visibility determines the available guides. The viewer reads up to 50,000 model-space entities and polyline segments. Guides include straight lines and straight polyline edges. Nested blocks, curved segments, hidden layers and common annotation layers are excluded.

- **CAD wall** previews the shared length between parallel lines 75 to 400 mm apart. Check the preview and click to place the measured wall. Check corners and junctions before adding openings.
- **Straight wall** and **Partition** use two endpoints. **Room** takes opposite corners. **Arc wall** takes two endpoints and a point on the curve. It saves a chain of straight wall segments. Undo reverses the whole operation.
- **Outdoor area** marks an enclosed space as open above. Confirm the boundary and height of perimeter walls separately.
- Choose **Door**, **Window**, **Opening** or **Arch**, then click an existing wall. Turn off **Use CAD jamb width when available** to enter the width yourself. The preview follows clear space on the host wall. Review the suggested location before placing it.
- Choose **Column** and click its centre, or choose **Beam** and pick both ends. Review heights in the inspector.
- **Live 3D** follows the working geometry with provisional elevations. Incomplete walls can appear in the sketch. Saved review and final validation still apply.

Repeated wall widths and matching jambs can recover a partial layout even without door tags. These openings are provisional. Check stairs, entrances, mixed-use rooms, plot boundaries and open spaces against the source. A stairwell label describes floor space only.
