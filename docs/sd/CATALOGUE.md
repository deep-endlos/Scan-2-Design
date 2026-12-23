# Design Studio catalogue

The approved Design Studio route reads the catalogue from the API. Choose a room in the plan, model or room selector, then select a compatible finish. Changes save immediately. The first editor supports whole room floors. Selected wall faces accept wall finishes the same way. So do columns, square or round: pick one in either view and the finish covers all its sides. A bare wall tip continues face A, or face B when only that one is finished. A wall piece under 300 mm, such as one between a junction and a column, continues the wall it runs into until it gets its own finish. Furniture stands on the floor at its real size.

To place furniture, drag its card into a room, or click the card and then a floor. Both work in 2D and 3D. Escape cancels. Click a placed item to select it, then drag it to move it. In 2D the round knob turns it in steps of 15 degrees, or freely with Shift. R turns it by 90 degrees and Delete removes it. Arrow keys nudge a focused item in 2D by 10 mm, or 100 mm with Shift. The panel has rotation, Duplicate and Remove. A red outline warns about walls, columns, fixtures or other furniture. It does not block saving. Undo and redo cover every step.

The sidebar lists every category as a vertical tree beside the item grid. Numbers count the items filed under a category and its children. Grey categories are empty and ready for new items. A click opens a group and shows its contents, and a second click closes it. Collections are separate lists below the tree.

## Import

Build shared and backend with npm run build in each directory. Use the same backend environment, MongoDB database, S3 bucket and S3_OBJECT_PREFIX as the API. Initialize the bucket through the existing infrastructure setup first.

From backend, run `npm run catalogue:seed`. The default source directory is `../assets/sources/materials/ambientcg`. To use another directory, run `npm run catalogue:seed -- /path/to/ambientcg`. For a Compose installation with the updated image, use a one-off API command with the source directory mounted read-only and run `node dist/seed-catalogue.js /materials`. Pass the furniture model directory as the second argument when it is not `../assets/sources/models/nestlike`. Source packs are local inputs and are not required at runtime.

Categories and solid colours live in backend/src/catalogue-data.ts. Category order there is the order in the sidebar, and names must be unique because each ID is the hyphenated name. Each solid colour is one sRGB hex value and needs no source file. It works on floors and walls. Increment solidRevision after changing a published colour.

For furniture, copy the GLB into the model directory, then run `node scripts/catalogue-preview.mjs path/to/model.glb` from the repository root. It renders the thumbnail beside the model and prints width, height and depth in millimetres. Add both to the models list in backend/src/seed-catalogue.ts. The original GLB is stored unchanged and served from the model file endpoint. The two seeded models carry no recorded rights, so confirm them before any public release.

For a surface texture, add a manifest row in backend/src/seed-catalogue.ts and a matching NAME_2K-JPG directory. The importer requires NAME_2K-JPG_Color.jpg and discovers NormalGL, Roughness, Displacement and AmbientOcclusion siblings. It makes a 256 px thumbnail, stores JPEGs by SHA-256 under the catalogue prefix in RustFS and publishes metadata in MongoDB. Use an alphanumeric ambientCG name and a category from the tree. Keep the name stable. Increment revision for changed files or metadata. An unchanged import can be repeated. A conflicting revision fails the unique assetId and revision index. The importer assumes square textures and estimated repeat dimensions in millimetres. These represent a texture repeat, not a product or tile size.

The three texture packs are [Tiles043](https://ambientcg.com/view?id=Tiles043), [WoodFloor007](https://ambientcg.com/view?id=WoodFloor007) and [Wallpaper002C](https://ambientcg.com/view?id=Wallpaper002C), from [ambientCG under CC0](https://docs.ambientcg.com/license/). The importer records the source and license for each revision. No supplier or SKU match is implied.

## Data and endpoints

- sd_catalogue_categories stores the parent links. sd_catalogue_collections stores independent curated lists of stable asset IDs. sd_catalogue_assets stores immutable revisions with optional NestLIKE product and SKU links.
- GET /catalogue accepts q, category, collection and offset. It returns the latest revisions in pages of 24 with the total, and includes descendants in category results. It also returns the number of items filed directly under each category. GET /catalogue/:assetId/:revision/:file streams a named map, thumbnail or model. Both use the existing API base path.
- GET and POST /projects/:id/design read and append sd_design_versions scoped to the project and approved floorplan version. POST requires versionId, baseRevision, levelId, a surface (roomId, wallId with side, or columnId) and an asset reference or null to clear. Stale writes return 409. For furniture, POST takes versionId, baseRevision, levelId, itemId and an item (asset reference, x, y, rotationDeg) or null to remove it. x and y are the footprint centre in plan millimetres. Rotation is counter-clockwise on the plan and at zero the front (glTF +Z) faces down the plan. A design holds up to 500 items. Designs saved earlier have none. A new floorplan version starts a separate design.
- The SVG plan clips colour patterns to room contours and holes. Babylon uses the same plan origin and repeat dimensions in metres, plus normal and roughness maps. Displacement and occlusion are stored for future use.

## Furniture models

Use glTF 2.0 binary files in metres, Y up, with embedded textures. Placement recentres the model on its footprint and stands its lowest point on the floor. The viewer and Cycles read core metallic-roughness materials and KHR_texture_transform. The viewer has no Draco, Meshopt or KTX2 decoder. Specular-glossiness values are ignored, so export core values too. A model that cannot load shows as a plain block of the right size.

## Acceptance

With the seeded API, validation worker and frontend running, set SD_PRODUCT_URL to the frontend origin and SD_CATALOGUE_ACCEPTANCE to 1. From frontend run `node node_modules/@playwright/test/cli.js test --config e2e/playwright.config.ts`. The scenario creates a fresh template project, validates it and exercises catalogue filtering, floor edits, stale and incompatible writes, and reload. It captures screenshots under the Playwright output directory. The furniture scenario in the same run places, moves, turns, copies and removes items in both views and checks invalid writes.

