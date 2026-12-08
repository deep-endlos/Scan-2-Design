/** Independent group-pair inventory. No dxf-parser or application CAD imports. */
export function scanDxf(bytes) {
  let source;
  try {
    source = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    source = new TextDecoder("windows-1252").decode(bytes);
  }
  if (source.startsWith("AutoCAD Binary DXF"))
    throw new Error("The raw inventory accepts ASCII DXF.");

  const groups = /([^\r\n]*)\r?\n([^\r\n]*)(?:\r?\n|$)/y;
  const sections = new Map();
  const header = {};
  let section;
  let awaitSection = false;
  let headerVariable;
  let record;
  let block;
  for (let offset = 0; offset < source.length; offset = groups.lastIndex) {
    const match = groups.exec(source);
    if (!match || !/^\s*\d+\s*$/.test(match[1])) {
      if (!source.slice(offset).trim()) break;
      throw new Error("Invalid ASCII DXF group framing.");
    }
    const code = Number(match[1]);
    const value = match[2].trim();
    if (awaitSection) {
      if (code !== 2) throw new Error("Missing ASCII DXF section name.");
      section = value;
      if (!sections.has(section)) sections.set(section, []);
      awaitSection = false;
      continue;
    }
    if (code === 0) {
      record = undefined;
      if (value === "SECTION") awaitSection = true;
      else if (value === "ENDSEC") section = undefined;
      else if (section && section !== "HEADER") {
        if (section === "BLOCKS" && value === "ENDBLK") block = undefined;
        record = { type: value, groups: [], block };
        sections.get(section).push(record);
        if (section === "BLOCKS" && value === "BLOCK") block = record;
      }
    } else if (record) record.groups.push([code, value]);
    else if (section === "HEADER") {
      if (code === 9) headerVariable = value;
      else if (headerVariable)
        (header[headerVariable] ??= []).push([code, value]);
    }
  }
  const entities = sections.get("ENTITIES");
  if (!entities) throw new Error("Missing ASCII DXF ENTITIES section.");
  const blocks = sections.get("BLOCKS") ?? [];
  const blockDefinitions = blocks.filter(({ type }) => type === "BLOCK");
  const objects = sections.get("OBJECTS") ?? [];
  const layouts = objects.filter(({ type }) => type === "LAYOUT");
  const layoutBlocks = layouts.map((record) => ({
    name: values(record, 1).at(-1),
    owner: ownerHandle(record),
  }));
  const ownerSpaces = new Map(
    layoutBlocks
      .map(({ name, owner }) => [
        owner,
        name?.toLowerCase() === "model" ? "model" : "paper",
      ])
      .filter(([owner]) => owner),
  );
  for (const table of sections.get("TABLES") ?? []) {
    if (table.type !== "BLOCK_RECORD") continue;
    const name = value(table, 2)?.toLowerCase();
    const owner = value(table, 5);
    if (name?.startsWith("*model_space")) ownerSpaces.set(owner, "model");
    if (name?.startsWith("*paper_space")) ownerSpaces.set(owner, "paper");
  }
  return {
    entities,
    blocks,
    blockDefinitions,
    layoutBlocks,
    layerCount: (sections.get("TABLES") ?? []).filter(
      ({ type }) => type === "LAYER",
    ).length,
    header,
    space(record) {
      if (value(record, 67) === "1") return "paper";
      const layout = value(record, 410);
      if (layout) return layout.toLowerCase() === "model" ? "model" : "paper";
      return ownerSpaces.get(ownerHandle(record)) ?? "unmarked";
    },
  };
}

export const values = (record, code) =>
  record?.groups
    .filter(([group]) => group === code)
    .map(([, value]) => value) ?? [];
export const value = (record, code) => values(record, code)[0];

function ownerHandle(record) {
  let depth = 0;
  for (const [code, value] of record.groups) {
    if (code === 102 && value.startsWith("{")) depth++;
    if (code === 102 && value === "}") depth--;
    if (code === 330 && depth === 0) return value;
  }
  return undefined;
}

export function histogram(items, key = (item) => item) {
  const counts = new Map();
  for (const item of items) {
    const label = key(item);
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  return Object.fromEntries(
    [...counts].sort(([a], [b]) => String(a).localeCompare(String(b))),
  );
}
