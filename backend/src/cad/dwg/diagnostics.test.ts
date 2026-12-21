import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { canAuditConversion, graphicDigest } from "./diagnostics.js";

const signal = new AbortController().signal;
const size = 4096;

it("audits metadata warnings and end-of-file overruns", () => {
  expect(
    canAuditConversion(
      [
        "Warning: Unstable Class object 510 BLOCKXYGRIP (0x481) 42/0",
        "Warning: Object handle not found 10/0xA in 95 objects of max 0xFF handles",
        `ERROR: bit_read_RC buffer overflow at ${size}.0 >= ${size}`,
        "ERROR: Invalid num_segidx",
        "ERROR: Invalid type 0x1f, expected 0x2",
      ],
      size,
    ),
  ).toBe(true);
});

it("never recovers entity loss or interior overruns", () => {
  for (const line of [
    "Warning: skipped entity",
    "Warning: truncated object",
    "ERROR: corrupt section",
    `ERROR: bit_read_RL buffer overflow at ${size - 8}.0 >= ${size}`,
    "ERROR: something unknown",
  ])
    expect(canAuditConversion([line], size)).toBe(false);
});

function dxf(blocks: string[], entities: string[]) {
  const record = ([type, handle]: string[]) => `0\n${type}\n5\n${handle}\n`;
  return (
    "0\nSECTION\n2\nBLOCKS\n0\nBLOCK\n5\n1\n" +
    blocks.map((b) => record(b.split(":"))).join("") +
    "0\nENDBLK\n0\nENDSEC\n0\nSECTION\n2\nENTITIES\n" +
    entities.map((e) => record(e.split(":"))).join("") +
    "0\nENDSEC\n0\nEOF\n"
  );
}

it("digests graphic records independent of order and detects loss", async () => {
  const dir = await mkdtemp(join(tmpdir(), "sd-digest-"));
  try {
    const digest = async (name: string, text: string) => {
      const path = join(dir, name);
      await writeFile(path, text);
      return graphicDigest(path, signal);
    };
    const base = await digest("a.dxf", dxf(["LINE:A"], ["LINE:B", "ARC:C"]));
    expect(base).toMatch(/^[0-9a-f]{64}$/u);
    expect(await digest("b.dxf", dxf(["LINE:A"], ["ARC:C", "LINE:B"]))).toBe(
      base,
    );
    expect(await digest("c.dxf", dxf(["LINE:A"], ["LINE:B"]))).not.toBe(base);
    expect(await digest("d.dxf", dxf([], ["LINE:B", "ARC:C"]))).not.toBe(base);
    expect(await digest("e.dxf", "not a dxf")).toBeNull();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
