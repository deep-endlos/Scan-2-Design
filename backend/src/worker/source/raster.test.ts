import { createCanvas, loadImage } from "@napi-rs/canvas";
import { describe, expect, it } from "vitest";
import { inspectImage, rasterizePdf } from "./raster.js";
import { UnimplementedRasterExtractor } from "./raster-extractor.js";

export function testPdf(encrypted = false) {
  const stream = (content: string) =>
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R 5 0 R] /Count 2 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 100] /Contents 4 0 R >>",
    stream("0 0 1 rg 0 0 200 100 re f"),
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 200] /Contents 6 0 R >>",
    stream("1 0 0 rg 0 0 100 200 re f"),
  ];
  if (encrypted)
    objects.push(
      `<< /Filter /Standard /V 1 /R 2 /P -4 /O <${"01".repeat(32)}> /U <${"02".repeat(32)}> >>`,
    );
  let pdf = "%PDF-1.4\n";
  const offsets = objects.map((object, i) => {
    const offset = pdf.length;
    pdf += `${i + 1} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets)
    pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R${encrypted ? " /Encrypt 7 0 R /ID [<01><01>]" : ""} >>\nstartxref\n${xref}\n%%EOF\n`;
  return new Uint8Array(Buffer.from(pdf, "ascii"));
}

describe("PDF and raster source processing", () => {
  it(
    "actually renders the default page and selected page as PNG",
    { timeout: 30_000 },
    async () => {
      const first = await rasterizePdf(testPdf(), 20);
      const second = await rasterizePdf(testPdf(), 20, 2);
      expect(first).toMatchObject({
        pdf: { pageCount: 2 },
        pageNumber: 1,
        widthPx: 4000,
        heightPx: 2000,
      });
      expect(second).toMatchObject({
        pageNumber: 2,
        widthPx: 2000,
        heightPx: 4000,
      });
      const context = createCanvas(1, 1).getContext("2d");
      context.drawImage(await loadImage(first.png), 0, 0, 1, 1);
      expect([...context.getImageData(0, 0, 1, 1).data]).toEqual([
        0, 0, 255, 255,
      ]);
      context.drawImage(await loadImage(second.png), 0, 0, 1, 1);
      expect([...context.getImageData(0, 0, 1, 1).data]).toEqual([
        255, 0, 0, 255,
      ]);
    },
  );

  it("rejects too many pages, invalid page numbers and encrypted PDFs", async () => {
    await expect(rasterizePdf(testPdf(), 1)).rejects.toMatchObject({
      code: "PDF_TOO_MANY_PAGES",
    });
    await expect(rasterizePdf(testPdf(), 20, 3)).rejects.toMatchObject({
      code: "PDF_PAGE_OUT_OF_RANGE",
    });
    await expect(rasterizePdf(testPdf(true), 20)).rejects.toMatchObject({
      code: "PDF_ENCRYPTED",
    });
  });

  it("reads real PNG and JPEG inputs and rejects undersized and corrupt images", async () => {
    const canvas = createCanvas(240, 120);
    const png = canvas.toBuffer("image/png");
    await expect(inspectImage(png, "png")).resolves.toEqual({
      widthPx: 240,
      heightPx: 120,
    });
    await expect(
      inspectImage(canvas.toBuffer("image/jpeg"), "jpg"),
    ).resolves.toEqual({ widthPx: 240, heightPx: 120 });
    await expect(
      inspectImage(createCanvas(10, 70).toBuffer("image/png"), "png"),
    ).rejects.toMatchObject({ code: "IMAGE_TOO_SMALL" });
    await expect(
      inspectImage(png.subarray(0, 33), "png"),
    ).rejects.toMatchObject({ code: "IMAGE_DECODE_FAILED" });
    await expect(inspectImage(png, "jpg")).rejects.toMatchObject({
      code: "UNSUPPORTED_FORMAT",
    });
  });

  it("keeps automated extraction behind a typed stub", async () => {
    const extractor = new UnimplementedRasterExtractor();
    await expect(
      extractor.extract({
        schemaVersion: 1,
        projectId: "project",
        sourceId: "source",
        rasterKey: "raster",
      }),
    ).rejects.toMatchObject({ code: "NOT_IMPLEMENTED" });
  });
});
