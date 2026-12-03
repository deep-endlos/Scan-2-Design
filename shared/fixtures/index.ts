import { floorplanDocumentSchema } from "../src/contracts/index.js";
import simple1bhk from "./simple-1bhk.json" with { type: "json" };
import lShaped2bhk from "./l-shaped-2bhk.json" with { type: "json" };
import withColumns from "./with-columns.json" with { type: "json" };
import brokenGaps from "./broken-gaps.json" with { type: "json" };

export const floorplanFixtures = {
  "simple-1bhk": floorplanDocumentSchema.parse(simple1bhk),
  "l-shaped-2bhk": floorplanDocumentSchema.parse(lShaped2bhk),
  "with-columns": floorplanDocumentSchema.parse(withColumns),
  "broken-gaps": floorplanDocumentSchema.parse(brokenGaps),
};

export type FloorplanFixtureName = keyof typeof floorplanFixtures;
