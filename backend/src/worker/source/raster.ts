import { fileURLToPath } from "node:url";
import {
  createCanvas,
  loadImage,
  type Canvas,
  type SKRSContext2D,
} from "@napi-rs/canvas";
import { SourceProcessingError } from "./error.js";

const TARGET_LONG_EDGE = 4000;
const MAX_CANVAS_PIXELS = TARGET_LONG_EDGE ** 2;
const MAX_LIVE_PIXELS = MAX_CANVAS_PIXELS * 3;
const MIN_IMAGE_SIDE = 64;
const PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

export function sniffSource(
  bytes: Uint8Array,
  kind: "pdf" | "png" | "jpg" | "dxf",
) {
  const prefix = Buffer.from(
    bytes.buffer,
    bytes.byteOffset,
    Math.min(bytes.byteLength, 1024),
  );
  if (
    kind === "dxf" &&
    prefix.toString("ascii").startsWith("AutoCAD Binary DXF")
  )
    throw new SourceProcessingError(
      "DXF_BINARY_NOT_SUPPORTED",
      "Export the drawing as ASCII DXF.",
    );
  if (kind === "dxf") return; // Full group framing is checked by the DXF parser.
  const matches =
    kind === "pdf"
      ? /%PDF-\d\.\d/.test(prefix.toString("latin1"))
      : kind === "png"
        ? prefix.subarray(0, 8).equals(PNG)
        : prefix[0] === 255 && prefix[1] === 216 && prefix[2] === 255;
  if (!matches)
    throw new SourceProcessingError(
      "UNSUPPORTED_FORMAT",
      "File content does not match the uploaded type.",
    );
}

function imageDimensions(bytes: Uint8Array, kind: "png" | "jpg") {
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (kind === "png") {
    if (
      data.byteLength >= 33 &&
      data.getUint32(8) === 13 &&
      data.getUint32(12) === 0x49484452
    )
      return { widthPx: data.getUint32(16), heightPx: data.getUint32(20) };
  } else {
    let offset = 2;
    while (offset < bytes.length && bytes[offset++] === 255) {
      while (bytes[offset] === 255) offset++;
      const marker = bytes[offset++];
      if (
        marker === undefined ||
        marker === 0xd9 ||
        marker === 0xda ||
        offset + 2 > bytes.length
      )
        break;
      if (marker === 1 || (marker >= 0xd0 && marker <= 0xd7)) continue;
      const length = data.getUint16(offset);
      if (length < 2 || offset + length > bytes.length) break;
      if (
        marker >= 0xc0 &&
        marker <= 0xcf &&
        ![0xc4, 0xc8, 0xcc].includes(marker) &&
        length >= 8
      )
        return {
          widthPx: data.getUint16(offset + 5),
          heightPx: data.getUint16(offset + 3),
        };
      offset += length;
    }
  }
  throw new SourceProcessingError(
    "IMAGE_DECODE_FAILED",
    "Could not read the image dimensions.",
  );
}

export async function inspectImage(bytes: Uint8Array, kind: "png" | "jpg") {
  sniffSource(bytes, kind);
  const { widthPx, heightPx } = imageDimensions(bytes, kind);
  if (!widthPx || !heightPx)
    throw new SourceProcessingError(
      "IMAGE_DECODE_FAILED",
      "Image dimensions are invalid.",
    );
  if (widthPx < MIN_IMAGE_SIDE || heightPx < MIN_IMAGE_SIDE)
    throw new SourceProcessingError(
      "IMAGE_TOO_SMALL",
      `Image sides must be at least ${MIN_IMAGE_SIDE} pixels.`,
    );
  if (
    widthPx * heightPx > MAX_CANVAS_PIXELS * 2 ||
    Math.max(widthPx, heightPx) > 16384
  )
    throw new SourceProcessingError(
      "JOB_MEMORY_LIMIT_EXCEEDED",
      "The image exceeds the decoded pixel limit.",
    );
  try {
    const image = await loadImage(
      Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength),
    );
    const rotated = image.width === heightPx && image.height === widthPx;
    if (!rotated && (image.width !== widthPx || image.height !== heightPx))
      throw new Error();
    return { widthPx: image.width, heightPx: image.height };
  } catch {
    throw new SourceProcessingError(
      "IMAGE_DECODE_FAILED",
      "Could not decode the uploaded image.",
    );
  }
}

interface Surface {
  canvas: Canvas | null;
  context: SKRSContext2D | null;
}

/** Limit both the page canvas and live PDF.js scratch surfaces. */
class BoundedCanvasFactory {
  private pixels = 0;

  private resize(previous: number, width: number, height: number) {
    const next = width * height;
    if (
      !Number.isSafeInteger(width) ||
      !Number.isSafeInteger(height) ||
      width < 1 ||
      height < 1 ||
      width > 16384 ||
      height > 16384 ||
      next > MAX_CANVAS_PIXELS ||
      this.pixels - previous + next > MAX_LIVE_PIXELS
    )
      throw new SourceProcessingError(
        "JOB_MEMORY_LIMIT_EXCEEDED",
        "PDF exceeds the canvas memory limit.",
      );
    this.pixels += next - previous;
  }

  create(width: number, height: number) {
    this.resize(0, width, height);
    const canvas = createCanvas(width, height);
    return { canvas, context: canvas.getContext("2d") };
  }

  getNoAlphaContext(canvas: Canvas) {
    return canvas.getContext("2d", { alpha: false });
  }

  reset(surface: Surface, width: number, height: number) {
    if (!surface.canvas) throw new Error("Canvas is released.");
    this.resize(surface.canvas.width * surface.canvas.height, width, height);
    // Shrink the first axis before growing the other to bound intermediate allocations.
    if (height < surface.canvas.height) surface.canvas.height = height;
    surface.canvas.width = width;
    if (surface.canvas.height !== height) surface.canvas.height = height;
  }

  destroy(surface: Surface) {
    if (!surface.canvas) return;
    this.pixels -= surface.canvas.width * surface.canvas.height;
    surface.canvas.width = 1;
    surface.canvas.height = 1;
    surface.canvas = null;
    surface.context = null;
  }
}

export async function rasterizePdf(
  bytes: Uint8Array,
  maxPages: number,
  pageNumber = 1,
) {
  sniffSource(bytes, "pdf");
  const entry = new URL(import.meta.resolve("pdfjs-dist/legacy/build/pdf.mjs"));
  const resource = (dir: string) =>
    fileURLToPath(new URL(`../../${dir}/`, entry)).replaceAll("\\", "/");
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const factory = new BoundedCanvasFactory();
  class DocumentCanvasFactory {
    create = factory.create.bind(factory);
    getNoAlphaContext = factory.getNoAlphaContext.bind(factory);
    reset = factory.reset.bind(factory);
    destroy = factory.destroy.bind(factory);
  }
  const task = getDocument({
    data: bytes,
    CanvasFactory: DocumentCanvasFactory,
    maxImageSize: MAX_CANVAS_PIXELS,
    canvasMaxAreaInBytes: MAX_CANVAS_PIXELS * 4,
    useSystemFonts: false,
    isOffscreenCanvasSupported: false,
    isImageDecoderSupported: false,
    useWorkerFetch: false,
    stopAtErrors: true,
    cMapUrl: resource("cmaps"),
    standardFontDataUrl: resource("standard_fonts"),
    wasmUrl: resource("wasm"),
  });
  let surface: Surface | undefined;
  try {
    const pdf = await task.promise;
    if (await pdf.getPermissions())
      throw new SourceProcessingError(
        "PDF_ENCRYPTED",
        "Upload an unencrypted copy of the PDF.",
      );
    if (pdf.numPages > maxPages)
      throw new SourceProcessingError(
        "PDF_TOO_MANY_PAGES",
        `PDFs may contain at most ${maxPages} pages.`,
      );
    if (
      !Number.isSafeInteger(pageNumber) ||
      pageNumber < 1 ||
      pageNumber > pdf.numPages
    )
      throw new SourceProcessingError(
        "PDF_PAGE_OUT_OF_RANGE",
        "The requested PDF page does not exist.",
      );
    const page = await pdf.getPage(pageNumber);
    const nominal = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({
      scale: TARGET_LONG_EDGE / Math.max(nominal.width, nominal.height),
    });
    const widthPx = Math.max(
      1,
      Math.min(TARGET_LONG_EDGE, Math.ceil(viewport.width)),
    );
    const heightPx = Math.max(
      1,
      Math.min(TARGET_LONG_EDGE, Math.ceil(viewport.height)),
    );
    surface = factory.create(widthPx, heightPx);
    // PDF.js uses only the canvas/context methods supplied by the Node adapter at runtime.
    await page.render({
      canvas: surface.canvas as unknown as HTMLCanvasElement,
      viewport,
    }).promise;
    const png = surface.canvas!.toBuffer("image/png");
    return {
      pdf: { pageCount: pdf.numPages },
      pageNumber,
      widthPx,
      heightPx,
      png,
    };
  } catch (error) {
    if (error instanceof SourceProcessingError) throw error;
    if (error instanceof Error && error.name === "PasswordException")
      throw new SourceProcessingError(
        "PDF_ENCRYPTED",
        "Upload an unencrypted copy of the PDF.",
      );
    throw new SourceProcessingError(
      "PDF_RASTERIZE_FAILED",
      "The selected PDF page could not be rendered.",
    );
  } finally {
    if (surface) factory.destroy(surface);
    await task.destroy();
  }
}
