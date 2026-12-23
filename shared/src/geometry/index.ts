export { nichePlacementError } from "./niches.js";
export {
  arcThrough,
  circleThrough,
  findArcs,
  type ArcChain,
} from "./arc-chains.js";
export { columnJunctions } from "./column-junctions.js";
export { detectRooms } from "./rooms.js";
export * from "./studio.js";
export { itemFootprint, placementIssue } from "./placement.js";
export { strictlyInside } from "./math.js";
export {
  structuralElevation,
  structureOutline,
  suggestStructural,
} from "./structural.js";
export {
  VALIDATION_DEFAULTS,
  validateFloorplan,
  type ValidationOptions,
  type ValidationTolerances,
} from "./validation.js";
export {
  alignWallEndpoints,
  buildWallFootprints,
  mergeCollinearWalls,
  snapWallEndpoints,
  splitWallJunctions,
  type WallGraphSegment,
} from "./wall-graph.js";
