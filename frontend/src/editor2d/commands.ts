import {
  DEFAULT_CEILING_HEIGHT_MM,
  DEFAULT_SNAP_TOLERANCE_MM,
  DEFAULT_WALL_THICKNESS_MM,
  type DetectRooms,
  type FloorplanDocument,
  type Level,
  type Opening,
  type Point,
  type RoomType,
  type StructuralElement,
  type StructuralHint,
  type SuggestStructural,
  type Wall,
} from "@scan-design/shared";
import {
  nichePlacementError,
  alignWallEndpoints,
  findArcs,
  structuralElevation,
} from "@scan-design/shared/geometry";
import { distance, positive } from "./coordinates";

export type PlanSelection = {
  type: "wall" | "node" | "opening" | "room" | "structural";
  id: string;
};

export interface EditorGeometry {
  detectRooms: DetectRooms;
  suggestStructural?: SuggestStructural;
  structuralHints?: readonly StructuralHint[];
}

export type EditorCommand =
  | {
      type: "add-wall";
      a: Point;
      b: Point;
      source: Wall["source"]["kind"];
      id: string;
      endIds: [string, string];
      snapMm?: number;
      thicknessMm?: number;
    }
  | { type: "move-node"; id: string; point: Point }
  | { type: "move-nodes"; moves: readonly { id: string; point: Point }[] }
  | { type: "wall-thickness"; id: string; thicknessMm: number }
  | { type: "save-opening"; opening: Opening }
  | { type: "delete"; selection: PlanSelection }
  | { type: "room-type"; id: string; roomType: RoomType | null }
  | { type: "ceiling-height"; heightMm: number }
  | {
      type: "structural-status";
      id: string;
      status: StructuralElement["status"];
    }
  | { type: "structural-size"; id: string; widthMm: number; depthMm: number }
  | {
      type: "structural-elevation";
      id: string;
      bottomMm: number;
      topMm: number;
    };

export type CommandResult = { document: FloorplanDocument; error?: string };
type LevelResult = { level: Level; error?: string; derive?: boolean };

export function endpoints(level: Level, wall: Wall) {
  const a = level.nodes.find(({ id }) => id === wall.startNodeId);
  const b = level.nodes.find(({ id }) => id === wall.endNodeId);
  return a && b ? { a, b, length: distance(a, b) } : undefined;
}

export function closestNode(
  level: Level,
  point: Point,
  tolerance: number,
  accept: (point: Point) => boolean = () => true,
) {
  let best: Level["nodes"][number] | undefined;
  let nearest = tolerance;
  for (const node of level.nodes) {
    const gap = distance(node, point);
    if (gap <= nearest && accept(node)) {
      nearest = gap;
      best = node;
    }
  }
  return best;
}

export function wallEndpoint(
  level: Level,
  a: Point,
  pointer: Point,
  orthogonal: boolean,
  lengthMm: number | undefined,
  snapMm: number,
): Point {
  let dx = pointer.x - a.x;
  let dy = pointer.y - a.y;
  if (orthogonal) {
    if (Math.abs(dx) >= Math.abs(dy)) dy = 0;
    else dx = 0;
  }
  const length = Math.hypot(dx, dy);
  if (!length) return a;
  const ratio = lengthMm === undefined ? 1 : lengthMm / length;
  const b = { x: a.x + dx * ratio, y: a.y + dy * ratio };
  return (
    closestNode(
      level,
      b,
      snapMm,
      (node) =>
        (!orthogonal || node.x === a.x || node.y === a.y) &&
        (lengthMm === undefined ||
          Math.abs(distance(a, node) - lengthMm) < 0.000001),
    ) ?? b
  );
}

export function openingError(
  level: Level,
  opening: Opening,
): string | undefined {
  const wall = level.walls.find(({ id }) => id === opening.wallId);
  const line = wall && endpoints(alignWallEndpoints(level), wall);
  if (!line) return "Select a wall for the opening.";
  const { offsetMm, widthMm, heightMm, sillHeightMm } = opening;
  if (
    !positive(widthMm) ||
    !Number.isFinite(offsetMm) ||
    offsetMm < 0 ||
    offsetMm + widthMm > line.length + 0.000001
  ) {
    return "The opening must fit within the wall.";
  }
  if(opening.niche){
    const error = nichePlacementError(level,opening);
    if(error) return error;
  }
  const wallHeight = wall.heightMm ?? level.ceilingHeightMm;
  if (
    !positive(heightMm) ||
    !Number.isFinite(sillHeightMm) ||
    sillHeightMm < 0 ||
    (wallHeight !== null && heightMm + sillHeightMm > wallHeight)
  ) {
    return "The opening and sill must fit within the wall height.";
  }
  if (
    level.openings.some(
      (other) =>
        other.id !== opening.id &&
        other.wallId === opening.wallId &&
        offsetMm < other.offsetMm + other.widthMm - 0.000001 &&
        other.offsetMm < offsetMm + widthMm - 0.000001,
    )
  ) {
    return "The opening overlaps another opening on this wall.";
  }
}

export function openingPlacement(
  length: number,
  wallId: string,
  openings: readonly Pick<Opening, "wallId" | "offsetMm" | "widthMm">[],
) {
  let start = 0;
  let best = { offset: 0, width: 0 };
  const occupied = openings
    .filter((opening) => opening.wallId === wallId)
    .sort((a, b) => a.offsetMm - b.offsetMm);
  for (const opening of occupied) {
    if (opening.offsetMm - start > best.width)
      best = { offset: start, width: opening.offsetMm - start };
    start = Math.max(start, opening.offsetMm + opening.widthMm);
  }
  if (length - start > best.width)
    best = { offset: start, width: length - start };
  if (!positive(best.width)) return;
  const widthMm = Math.min(900, best.width);
  return { offsetMm: best.offset + (best.width - widthMm) / 2, widthMm };
}

export function newOpening(
  level: Level,
  wall: Wall,
  id: string,
): Opening | undefined {
  const line = endpoints(alignWallEndpoints(level), wall);
  const placement =
    line && openingPlacement(line.length, wall.id, level.openings);
  if (!placement) return;
  return {
    id,
    wallId: wall.id,
    kind: "door",
    ...placement,
    heightMm: Math.min(
      2100,
      wall.heightMm ?? level.ceilingHeightMm ?? DEFAULT_CEILING_HEIGHT_MM,
    ),
    sillHeightMm: 0,
  };
}

const changed = (level: Level, derive = false): LevelResult => ({
  level,
  derive,
});
const invalid = (level: Level, error: string): LevelResult => ({
  level,
  error,
});

// Keep the saved chord IDs for hosted openings, but edit the same wall
// group that the canvas highlights, even when picked from a list or 3D.
function wallGroup(level: Level, id: string) {
  const arc = findArcs(level).find(({ wallIds }) => wallIds.includes(id));
  return new Set(arc?.wallIds ?? [id]);
}

function editLevel(level: Level, command: EditorCommand): LevelResult {
  switch (command.type) {
    case "add-wall": {
      const {
        a,
        b,
        source,
        id,
        endIds,
        snapMm = DEFAULT_SNAP_TOLERANCE_MM,
      } = command;
      const start = closestNode(level, a, snapMm) ?? { ...a, id: endIds[0] };
      const end = closestNode(level, b, snapMm) ?? { ...b, id: endIds[1] };
      if (!positive(distance(start, end)))
        return invalid(level, "Choose two distinct wall endpoints.");
      if (
        level.walls.some(
          ({ startNodeId, endNodeId }) =>
            (startNodeId === start.id && endNodeId === end.id) ||
            (endNodeId === start.id && startNodeId === end.id),
        )
      ) {
        return invalid(level, "A wall already connects these nodes.");
      }
      const nodes = [
        ...level.nodes,
        ...[start, end].filter((node) => !level.nodes.includes(node)),
      ];
      const wall: Wall = {
        id,
        startNodeId: start.id,
        endNodeId: end.id,
        source: { kind: source },
        thicknessMm: command.thicknessMm ?? DEFAULT_WALL_THICKNESS_MM,
        loadBearing: null,
      };
      return changed({ ...level, nodes, walls: [...level.walls, wall] }, true);
    }
    case "move-node":
    case "move-nodes": {
      // A group move (an arc reshaped as one curve) is checked on the final
      // geometry only, so no intermediate chord can reject the whole edit.
      const moves = new Map(
        (command.type === "move-node" ? [command] : command.moves).map(
          ({ id, point }) => [id, point] as const,
        ),
      );
      if (
        [...moves.values()].some(
          (point) => !Number.isFinite(point.x) || !Number.isFinite(point.y),
        )
      )
        return invalid(level, "Enter finite node coordinates.");
      for (const [id, point] of moves) {
        const node = level.nodes.find((item) => item.id === id);
        if (!node || distance(node, point) === 0) moves.delete(id);
      }
      if (!moves.size) return changed(level);
      const next = {
        ...level,
        nodes: level.nodes.map((node) => {
          const point = moves.get(node.id);
          return point ? { ...node, x: point.x, y: point.y } : node;
        }),
      };
      const before = new Map(
        alignWallEndpoints(level).nodes.map((node) => [node.id, node]),
      );
      const after = new Map(
        alignWallEndpoints(next).nodes.map((node) => [node.id, node]),
      );
      const openingEnds = new Map<string, number>();
      for (const { wallId, offsetMm, widthMm } of next.openings) {
        openingEnds.set(
          wallId,
          Math.max(openingEnds.get(wallId) ?? 0, offsetMm + widthMm),
        );
      }
      for (const wall of next.walls) {
        const { id: wallId, startNodeId, endNodeId } = wall;
        const incident = moves.has(startNodeId) || moves.has(endNodeId);
        const a = after.get(startNodeId);
        const b = after.get(endNodeId);
        const previousA = before.get(startNodeId);
        const previousB = before.get(endNodeId);
        if (!incident && (!a || !b || !previousA || !previousB)) continue;
        const length = a && b ? distance(a, b) : 0;
        const previousLength =
          previousA && previousB ? distance(previousA, previousB) : 0;
        if (!incident && length === previousLength) continue;
        if (!length || (incident && !endpoints(next, wall)?.length))
          return invalid(level, "Moving this node would collapse a wall.");
        if ((openingEnds.get(wallId) ?? 0) > length + 0.000001) {
          return invalid(
            level,
            "Moving this node would shorten a wall past an opening.",
          );
        }
      }
      return changed(next, true);
    }
    case "wall-thickness": {
      if (!positive(command.thicknessMm))
        return invalid(level, "Wall thickness must be above zero.");
      const group = wallGroup(level, command.id);
      const walls = level.walls.map((wall) =>
        group.has(wall.id) && wall.thicknessMm !== command.thicknessMm
          ? { ...wall, thicknessMm: command.thicknessMm }
          : wall,
      );
      return walls.some((wall, index) => wall !== level.walls[index])
        ? changed({ ...level, walls }, true)
        : changed(level);
    }
    case "save-opening": {
      const error = openingError(level, command.opening);
      if (error) return invalid(level, error);
      const exists = level.openings.some(({ id }) => id === command.opening.id);
      const openings = exists
        ? level.openings.map((opening) =>
            opening.id === command.opening.id ? command.opening : opening,
          )
        : [...level.openings, command.opening];
      return changed({ ...level, openings }, true);
    }
    case "delete": {
      const { id, type } = command.selection;
      if (type === "opening") {
        const openings = level.openings.filter((opening) => opening.id !== id);
        return openings.length === level.openings.length
          ? changed(level)
          : changed({ ...level, openings }, true);
      }
      if (type !== "wall" && type !== "node") return changed(level);
      const group = type === "wall" ? wallGroup(level, id) : null;
      const walls = level.walls.filter((wall) =>
        group
          ? !group.has(wall.id)
          : wall.startNodeId !== id && wall.endNodeId !== id,
      );
      if (
        walls.length === level.walls.length &&
        (type !== "node" || !level.nodes.some((node) => node.id === id))
      )
        return changed(level);
      const remaining = new Set(walls.map(({ id }) => id));
      const used = new Set(
        walls.flatMap(({ startNodeId, endNodeId }) => [startNodeId, endNodeId]),
      );
      const removed = new Set(
        level.walls
          .filter((wall) => !remaining.has(wall.id))
          .flatMap(({ startNodeId, endNodeId }) => [startNodeId, endNodeId]),
      );
      if (type === "node") removed.add(id);
      return changed(
        {
          ...level,
          walls,
          nodes: level.nodes.filter(
            (node) => !removed.has(node.id) || used.has(node.id),
          ),
          openings: level.openings.filter(({ wallId }) =>
            remaining.has(wallId),
          ),
        },
        true,
      );
    }
    case "room-type": {
      const rooms = level.rooms.map((room) =>
        room.id === command.id && room.type !== command.roomType
          ? { ...room, type: command.roomType }
          : room,
      );
      return rooms.some((room, index) => room !== level.rooms[index])
        ? changed({ ...level, rooms })
        : changed(level);
    }
    case "ceiling-height": {
      if (!positive(command.heightMm))
        return invalid(level, "Ceiling height must be above zero.");
      if (level.ceilingHeightMm === command.heightMm) return changed(level);
      const next = { ...level, ceilingHeightMm: command.heightMm };
      const defaultHeightWalls = new Set(
        next.walls
          .filter(({ heightMm }) => heightMm === undefined)
          .map(({ id }) => id),
      );
      if (
        next.openings.some(
          ({ wallId, heightMm, sillHeightMm }) =>
            defaultHeightWalls.has(wallId) &&
            heightMm + sillHeightMm > command.heightMm,
        )
      ) {
        return invalid(
          level,
          "The ceiling would be below the top of an opening.",
        );
      }
      return changed(next, true);
    }
    case "structural-status": {
      const structural = level.structural.map((item) =>
        item.id === command.id && item.status !== command.status
          ? { ...item, status: command.status }
          : item,
      );
      return structural.some((item, index) => item !== level.structural[index])
        ? changed({ ...level, structural })
        : changed(level);
    }
    case "structural-size": {
      const { widthMm, depthMm, id } = command;
      if (!positive(widthMm) || !positive(depthMm))
        return invalid(level, "Structural dimensions must be above zero.");
      const structural = level.structural.map((item) => {
        if (
          item.id !== id ||
          (item.geometry.widthMm === widthMm &&
            item.geometry.depthMm === depthMm)
        )
          return item;
        const adjusted = {
          ...item,
          geometry: { ...item.geometry, widthMm, depthMm },
        };
        return { ...adjusted, elevation: structuralElevation(adjusted) };
      });
      return structural.some((item, index) => item !== level.structural[index])
        ? changed({ ...level, structural })
        : changed(level);
    }
    case "structural-elevation": {
      const { id, bottomMm, topMm } = command;
      if (
        !Number.isFinite(bottomMm) ||
        !Number.isFinite(topMm) ||
        topMm <= bottomMm
      )
        return invalid(level, "Top elevation must be above bottom elevation.");
      const structural = level.structural.map((item) => {
        if (item.id !== id) return item;
        const geometry =
          item.kind === "beam" && item.geometry.shape === "segment"
            ? { ...item.geometry, depthMm: topMm - bottomMm }
            : item.geometry;
        if (
          item.elevation.topMm === topMm &&
          item.elevation.bottomMm === bottomMm
        )
          return item;
        return {
          ...item,
          geometry,
          elevation: { topMm, bottomMm },
          status: "suggested" as const,
        };
      });
      return structural.some((item, index) => item !== level.structural[index])
        ? changed({ ...level, structural })
        : changed(level);
    }
  }
}

export function applyEditorCommand(
  document: FloorplanDocument,
  levelId: string,
  command: EditorCommand,
  geometry: EditorGeometry,
): CommandResult {
  const level = document.levels.find(({ id }) => id === levelId);
  if (!level) return { document, error: "This level is no longer available." };
  const result = editLevel(level, command);
  if (result.error) return { document, error: result.error };
  if (result.level === level) return { document };
  let next = result.level;
  if (result.derive) {
    next = { ...next, rooms: geometry.detectRooms(next) };
    if (geometry.suggestStructural) {
      const resolved = new Map(
        next.structural
          .filter(({ status }) => status !== "suggested")
          .map((item) => [item.id, item]),
      );
      const suggestions = geometry.suggestStructural(
        next,
        geometry.structuralHints ?? [],
      );
      next = {
        ...next,
        structural: [
          ...resolved.values(),
          ...suggestions.filter(({ id }) => !resolved.has(id)),
        ],
      };
    }
  }
  return {
    document: {
      ...document,
      levels: document.levels.map((item) =>
        item.id === levelId ? next : item,
      ),
    },
  };
}

export function selectionExists(level: Level, selection: PlanSelection) {
  const groups = {
    wall: level.walls,
    node: level.nodes,
    room: level.rooms,
    opening: level.openings,
    structural: level.structural,
  };
  return groups[selection.type].some(({ id }) => id === selection.id);
}
