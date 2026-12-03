import { readFileSync, writeFileSync } from "node:fs";

const fixture = JSON.parse(
  readFileSync(new URL("../simple-1bhk.json", import.meta.url), "utf8"),
);
const { nodes, walls } = fixture.levels[0];
const points = new Map(nodes.map((node) => [node.id, node]));

const pairs = [
  0,
  "SECTION",
  2,
  "HEADER",
  9,
  "$ACADVER",
  1,
  "AC1015",
  9,
  "$INSUNITS",
  70,
  4,
  0,
  "ENDSEC",
  0,
  "SECTION",
  2,
  "TABLES",
  0,
  "TABLE",
  2,
  "LAYER",
  70,
  1,
  0,
  "LAYER",
  2,
  "A-WALL",
  70,
  0,
  62,
  7,
  6,
  "CONTINUOUS",
  0,
  "ENDTAB",
  0,
  "ENDSEC",
  0,
  "SECTION",
  2,
  "ENTITIES",
];
for (const wall of walls) {
  const a = points.get(wall.startNodeId);
  const b = points.get(wall.endNodeId);
  const handle = (256 + Number.parseInt(wall.source.ref, 16))
    .toString(16)
    .toUpperCase();
  pairs.push(
    0,
    "LINE",
    5,
    handle,
    8,
    "A-WALL",
    10,
    a.x,
    20,
    a.y,
    30,
    0,
    11,
    b.x,
    21,
    b.y,
    31,
    0,
  );
}
pairs.push(0, "ENDSEC", 0, "EOF");
writeFileSync(
  new URL("./simple-centerline.dxf", import.meta.url),
  `${pairs.join("\n")}\n`,
);
