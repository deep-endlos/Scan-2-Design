# Design Studio rollout proposal

Start with the catalogue and one complete bathroom floor edit. The long-term goal is to select any supported surface or product in the house and edit it in context. This proposal leaves Phase 3A validation and deployment unchanged.

## Catalogue

Keep one record per asset revision. Collections are curated views. A chair can appear in Dining and Home office without duplicating its model. Separate generic visualization assets from verified supplier products. Only map a supplier SKU when the supplier confirms the match.

| Left navigation | Collections |
| --- | --- |
| Construction | Doors, windows, stairs, partitions, trims |
| Finishes | Floor and wall tiles, wood, stone, paint, plaster, wallpaper, panels, laminates, fabrics, metals, glass |
| Rooms | Living, bedroom, dining, kitchen, bathroom, kids, home office, entertainment, hallway, prayer, utility, commercial |
| Outdoor | Paving, decking, landscaping, outdoor furniture |
| Accessories | Lighting, décor, rugs, curtains, electronics |
| Personal | Favourites, uploads, recently used |

Filter by selected target, dimensions, colour, style, brand and application. Show the active target above results. Keep room suitability and manufacturer specifications separate from visual tags.

### Intake checklist

- Record source URL, creator, rights evidence, revision, checksum, dimensions, category, tags and optional brand/SKU. Verify modification, hosting, browser delivery and preview rights before publishing. Generate our own thumbnails. Store approved versions in RustFS.
- Start with [ambientCG](https://docs.ambientcg.com/license/) and [Poly Haven](https://polyhaven.com/license). Test [Sofa 02](https://polyhaven.com/a/sofa_02) for part separation and [brick paving](https://polyhaven.com/a/patterned_brick_floor) for repeat scale. Obtain separate supplier agreements for branded collections.
- Materials need a seamless base colour map, physical repeat width and height, orientation and compatible targets. Add normal and roughness maps where available. Distinguish a single tile from a scan containing many tiles and baked joints. Enable adjustable grout only for layouts with separate joints.
- Prepare furniture as GLB with verified dimensions, floor pivot, footprint, top view, clean UVs and named material slots. Map each slot to specific mesh primitives and compatible finishes. Check shadows, texture stretching, download size and rendering on a mid-range laptop. Mark fixed parts explicitly.

## Shared design state

Pin each immutable design revision to an approved floorplan version. Save design changes separately with a base revision for conflict detection. Validate project ownership of referenced resources, target existence, asset revisions and compatibility on the server. Reconcile changed or missing surfaces explicitly after a layout revision.

Use stable targets for room floor or ceiling, wall ID plus side and optional region, outdoor area, or placed item ID plus slot. Include level ID. Store placements in millimetres with rotation and per-instance overrides. Never mutate a shared material when editing one instance.

Use one shared function to subtract the pattern origin, apply inverse rotation and divide by the physical repeat dimensions in surface coordinates. Apply renderer axis conventions at the boundary. In the existing PixiJS Studio plan, clip the base colour pattern to room contours minus holes. In Babylon use the same coordinates for all material maps. Keep labels and selection outlines above the pattern. For curved walls use distance along the wall and height so the pattern continues across segments.

## Dedicated workspaces

Pick in 2D or 3D, open the relevant editor with the selected target isolated, show its dimensions and a whole-house locator, preview changes, then Apply or Cancel. Restore the previous camera and selection. Apply creates one undoable change. Keep drafts separate from saved revisions.

1. Floor editor. Start with whole-room patterns, rotation, measured offset and centre alignment. Add borders, zones, tile layouts and grout next. Reuse for outdoor paving.
2. Wall editor. Show the chosen face in elevation with openings cut out. Add partial-height tiling, paint above, accent panels and skirting. Extend to ceiling plans.
3. Furniture placement and material editor. Placing, rotating, duplicating and moving items is built. The rest of this step is not. Isolate a product, highlight the selected part and preview fabric, texture scale, grain direction and colour. Refresh the plan representation when a visible part changes.

## First release checks

- Select the 1524 × 1219 mm bathroom in 3D, centre an asymmetric pattern, rotate and offset it. Switch to 2D and back. Verify identical orientation, repeat count and cuts with no bleed into the adjacent bathroom. Compare landmarks, allowing for lighting differences.
- Repeat with an L-shaped room and a floor opening. Pan and zoom without moving the pattern. Cancel restores the original. Apply, undo, redo and reload preserve the expected result.
- Later checks cover opposite wall faces, windows, curved walls and two identical sofas with only one cushion changed. Reject stale saves and retain the previous design when an asset fails to load.
