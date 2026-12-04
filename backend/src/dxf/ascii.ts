import { SourceProcessingError } from "../worker/source/error.js";

export interface Group {
  code: number;
  value: string;
}
export interface RawEntity {
  type: string;
  groups: Group[];
}

export function malformedDxf(): never {
  throw new SourceProcessingError(
    "DXF_PARSE_FAILED",
    "The ASCII DXF drawing is malformed.",
  );
}

/** Check group framing and count entities before the parser allocates its object graph. */
export function readAscii(bytes: Uint8Array, maxEntities: number) {
  let source: string;
  try {
    source = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    source = new TextDecoder("windows-1252").decode(bytes);
  }
  if (source.startsWith("AutoCAD Binary DXF"))
    throw new SourceProcessingError(
      "DXF_BINARY_NOT_SUPPORTED",
      "Export the drawing as ASCII DXF.",
    );
  const ascii = source;
  if (ascii.includes("\u0000")) malformedDxf();

  const entities: RawEntity[] = [];
  const blockHatches = new Map<string, RawEntity[]>();
  let blockName: string | undefined;
  let section = "";
  let expectingSection = false;
  let sawEntities = false;
  let eof = false;
  let count = 0;
  let entity: RawEntity | undefined;
  const pair = /([^\r\n]*)\r?\n([^\r\n]*)(?:\r?\n|$)/y;
  while (pair.lastIndex < ascii.length) {
    const start = pair.lastIndex;
    const match = pair.exec(ascii);
    const [, codeText, valueText] = match ?? [];
    if (
      codeText === undefined ||
      valueText === undefined ||
      !/^\s*\d+\s*$/.test(codeText)
    ) {
      if (!ascii.slice(start).trim()) break;
      malformedDxf();
    }
    const code = Number(codeText);
    const value = valueText.trim();
    if (eof) malformedDxf();
    if (expectingSection) {
      if (code !== 2 || !value) malformedDxf();
      expectingSection = false;
      section = value;
      sawEntities ||= section === "ENTITIES";
      continue;
    }
    if (code !== 0) {
      if (entity?.type === "BLOCK" && code === 2 && !blockName)
        blockName = value;
      if (
        entity &&
        (entity.type === "HATCH" || code === 5 || code === 8 || code === 67)
      )
        entity.groups.push({ code, value });
      continue;
    }
    entity = undefined;
    switch (value) {
      case "SECTION":
        if (section) malformedDxf();
        expectingSection = true;
        break;
      case "ENDSEC":
        if (!section) malformedDxf();
        section = "";
        break;
      case "EOF":
        if (section) malformedDxf();
        eof = true;
        break;
      default:
        if (section !== "ENTITIES" && section !== "BLOCKS") break;
        if (++count > maxEntities)
          throw new SourceProcessingError(
            "DXF_ENTITY_LIMIT_EXCEEDED",
            "The drawing exceeds the DXF entity limit.",
          );
        entity = { type: value, groups: [] };
        if (section === "BLOCKS" && (value === "BLOCK" || value === "ENDBLK"))
          blockName = undefined;
        if (section === "BLOCKS" && value === "HATCH" && blockName) {
          const hatches = blockHatches.get(blockName) ?? [];
          hatches.push(entity);
          blockHatches.set(blockName, hatches);
        }
        if (section === "ENTITIES" && value !== "VERTEX" && value !== "SEQEND")
          entities.push(entity);
    }
  }
  if (!eof || !sawEntities) malformedDxf();
  return { ascii, entities, blockHatches };
}

export function hatchBoundary(groups: Group[]) {
  type Path = {
    flags: number;
    unsupported: boolean;
    vertices: { x: number; y: number; bulge?: number }[];
  };
  const paths: Path[] = [];
  let path: Path | undefined;
  let mode: "polyline" | "line" | undefined;
  let x: number | undefined;
  for (const { code, value } of groups) {
    const number = Number(value);
    if (code === 92) {
      path = { flags: number, unsupported: false, vertices: [] };
      paths.push(path);
      mode = number & 2 ? "polyline" : undefined;
      x = undefined;
    }
    if (!path) continue;
    if (code === 97 || code === 75) {
      path = undefined;
      continue;
    }
    if (code === 72 && mode !== "polyline") {
      mode = number === 1 ? "line" : undefined;
      if (!mode) path.unsupported = true;
      x = undefined;
    }
    if (!mode) continue;
    if (code === 10 || (mode === "line" && code === 11)) x = number;
    if ((code === 20 || (mode === "line" && code === 21)) && x !== undefined) {
      path.vertices.push({ x, y: number });
      x = undefined;
    }
    if (code === 42 && mode === "polyline") {
      const last = path.vertices.at(-1);
      if (last) last.bulge = number;
    }
  }
  const exterior = paths.filter(({ flags }) => (flags & (1 | 16)) !== 0);
  return (exterior.length ? exterior : paths.slice(0, 1))
    .filter(({ vertices, unsupported }) => !unsupported && vertices.length >= 3)
    .map(({ vertices }) => vertices);
}
