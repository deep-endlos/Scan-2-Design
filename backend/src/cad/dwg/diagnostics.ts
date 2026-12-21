import { createReadStream } from "node:fs";
import { createHash } from "node:crypto";

// A successful converter may report unsupported metadata or read past the
// final legacy index. Never recover explicit entity loss or interior overruns.
export function canAuditConversion(lines: readonly string[], size: number) {
  return lines.every((line) => {
    if (/\b(?:entity|entities|truncated|corrupt|fatal)\b/iu.test(line)) return false;
    if (line.startsWith("Warning: ")) return true;
    const end = /^ERROR: bit_read_R[CSL] buffer overflow at (\d+)\.0 >= (\d+)$/u.exec(line);
    return end
      ? Number(end[1]) === size && Number(end[2]) === size
      : /^ERROR: Invalid (?:num_segidx$|type 0x[0-9a-f]+, expected )/iu.test(line);
  });
}

// Compare the actual ASCII records on either side of ezdxf, including
// nested block contents. Handles are stable even when record order changes.
export async function graphicDigest(path: string, signal: AbortSignal) {
  const records = new Set<string>();
  let section = "", kind = "", tail = "";
  let code: number | undefined;
  let groups = 0;
  for await (const chunk of createReadStream(path, { encoding: "latin1", signal })) {
    const lines = (tail + chunk).split("\n");
    tail = lines.pop()!;
    if (tail.length > 65536) return null;
    for (const line of lines) {
      if (line.length > 65536) return null;
      if (code === undefined) {
        if (++groups > 8_000_000 || !/^\s*\d{1,4}\s*$/u.test(line)) return null;
        code = Number(line);
        continue;
      }
      const value = line.trim().toUpperCase();
      if (code === 0) {
        if (kind) return null;
        if (value === "SECTION") section = "pending";
        else if (value === "ENDSEC") section = "";
        else if ((section === "BLOCKS" || section === "ENTITIES") &&
                 !["BLOCK", "ENDBLK", "SEQEND"].includes(value)) {
          if (!value || value.length > 128) return null;
          kind = value;
        }
      } else if (section === "pending" && code === 2) section = value;
      else if (kind && code === 5) {
        if (!/^[0-9A-F]{1,16}$/u.test(value)) return null;
        const key = [section, kind, value].join(":");
        if (records.has(key) || records.size >= 500_000) return null;
        records.add(key);
        kind = "";
      }
      code = undefined;
    }
  }
  if (!records.size || kind || section || tail.trim() || code !== undefined) return null;
  return createHash("sha256").update([...records].sort().join("\n")).digest("hex");
}
