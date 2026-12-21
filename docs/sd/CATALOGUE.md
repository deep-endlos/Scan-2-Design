# Design Studio catalogue

The approved Design Studio route reads the catalogue from the API. Choose a room in the plan, model or room selector, then select a compatible finish. Changes save immediately. The first editor supports whole room floors. Wall finishes are visible for browsing. Furniture, architectural components and lighting have data types only.

## Import

Build shared and backend with npm run build in each directory. Use the same backend environment, MongoDB database, S3 bucket and S3_OBJECT_PREFIX as the API. Initialize the bucket through the existing infrastructure setup first.

From backend, run `npm run catalogue:seed`. The default source directory is `../assets/sources/materials/ambientcg`. To use another directory, run `npm run catalogue:seed -- /path/to/ambientcg`. For a Compose installation with the updated image, use a one-off API command with the source directory mounted read-only and run `node dist/seed-catalogue.js /materials`. Source packs are local inputs and are not required at runtime.

Add a manifest row in backend/src/seed-catalogue.ts and a matching NAME_2K-JPG directory. The importer requires NAME_2K-JPG_Color.jpg and discovers NormalGL, Roughness, Displacement and AmbientOcclusion siblings. It makes a 256 px thumbnail, stores JPEGs by SHA-256 under the catalogue prefix in RustFS and publishes metadata in MongoDB. Use an alphanumeric ambientCG name and a category that converts to a lowercase hyphenated slug. Keep the name stable. Increment revision for changed files or metadata. An unchanged import can be repeated. A conflicting revision fails the unique assetId and revision index. The importer assumes square textures and estimated repeat dimensions in millimetres. These represent a texture repeat, not a product or tile size.

The three seed packs are [Tiles043](https://ambientcg.com/view?id=Tiles043), [WoodFloor007](https://ambientcg.com/view?id=WoodFloor007) and [Wallpaper002C](https://ambientcg.com/view?id=Wallpaper002C), from [ambientCG under CC0](https://docs.ambientcg.com/license/). The importer records the source and license for each revision. No supplier or SKU match is implied.

## Data and endpoints

- sd_catalogue_categories stores the parent links. sd_catalogue_collections stores independent curated lists of stable asset IDs. sd_catalogue_assets stores immutable revisions with optional NestLIKE product and SKU links.
- GET /catalogue accepts q, category, collection and offset. It returns the latest revisions in pages of 24 and includes descendants in category results. GET /catalogue/:assetId/:revision/:file streams a named map or thumbnail. Both use the existing API base path.
- GET and POST /projects/:id/design read and append sd_design_versions scoped to the project and approved floorplan version. POST requires versionId, baseRevision, levelId, roomId and an asset reference or null to clear. Stale writes return 409. A new floorplan version starts a separate design.
- The SVG plan clips colour patterns to room contours and holes. Babylon uses the same plan origin and repeat dimensions in metres, plus normal and roughness maps. Displacement and occlusion are stored for future use.

## Acceptance

With the seeded API, validation worker and frontend running, set SD_PRODUCT_URL to the frontend origin and SD_CATALOGUE_ACCEPTANCE to 1. From frontend run `node node_modules/@playwright/test/cli.js test --config e2e/playwright.config.ts`. The scenario creates a fresh template project, validates it and exercises catalogue filtering, floor edits, stale and incompatible writes, and reload. It captures design.png under the Playwright output directory.

