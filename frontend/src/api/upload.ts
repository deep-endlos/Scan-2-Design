import {
  DEFAULT_MAX_UPLOAD_BYTES,
  MAX_DWG_BYTES,
  inferSourceKind,
  presignSourceRequestSchema,
  type PresignSourceResponse,
} from "@scan-design/shared";

export const uploadLimit =
  Number(import.meta.env.VITE_SD_MAX_UPLOAD_BYTES) || DEFAULT_MAX_UPLOAD_BYTES;
export const dwgQualification =
  import.meta.env.VITE_SD_DWG_QUALIFICATION === "true";
const fallbackTypes: Record<string, string> = {
  dxf: "application/dxf",
  pdf: "application/pdf",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
};

export function checkFile(file: File) {
  const extension = file.name.split(".").at(-1)?.toLowerCase() ?? "";
  if (extension === "dwg" && !dwgQualification)
    throw new Error("DWG uploads are disabled on this server.");
  const mimeType =
    extension === "dwg"
      ? "application/octet-stream"
      : inferSourceKind(file.name, file.type)
        ? file.type
        : fallbackTypes[extension];
  if (!mimeType)
    throw new Error("Choose a supported CAD drawing, PDF, JPG, or PNG file.");
  if (extension === "dwg" && file.size > MAX_DWG_BYTES)
    throw new Error("DWG files must be 50 MB or smaller.");
  if (!file.size) throw new Error("The selected file is empty.");
  if (file.size > uploadLimit)
    throw new Error("The selected file exceeds the upload limit.");
  return presignSourceRequestSchema.parse({
    fileName: file.name,
    mimeType,
    sizeBytes: file.size,
  });
}

export function putUpload(
  reservation: PresignSourceResponse,
  file: File,
  signal: AbortSignal,
  onProgress: (percent: number) => void,
) {
  return new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const abort = () => xhr.abort();
    const canceled = () => new DOMException("Upload canceled.", "AbortError");
    if (signal.aborted) {
      reject(canceled());
      return;
    }
    xhr.open("PUT", reservation.uploadUrl);
    xhr.timeout = 120_000;
    for (const [header, value] of Object.entries(reservation.headers))
      xhr.setRequestHeader(header, value);
    xhr.upload.onprogress = ({ loaded, total, lengthComputable }) => {
      if (lengthComputable && total)
        onProgress(Math.round((100 * loaded) / total));
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) resolve();
      else
        reject(
          new Error(
            `Storage rejected the upload (HTTP ${xhr.status}). Try uploading the file again.`,
          ),
        );
    };
    xhr.onerror = () =>
      reject(
        new Error(
          "Could not reach upload storage. Check your connection and try again.",
        ),
      );
    xhr.ontimeout = () =>
      reject(new Error("The upload timed out. Try uploading the file again."));
    xhr.onabort = () => reject(canceled());
    xhr.onloadend = () => signal.removeEventListener("abort", abort);
    signal.addEventListener("abort", abort, { once: true });
    xhr.send(file);
  });
}
