import { parentPort, workerData } from "node:worker_threads";
import { sourceError } from "./error.js";
import { processSourceTask, type SourceTask } from "./task.js";

if (!parentPort) throw new Error("Source tasks must run in a worker thread.");
const port = parentPort;
try {
  const result = await processSourceTask(workerData as SourceTask);
  if (result.kind === "pdf-rasterize") {
    const png = Uint8Array.from(result.png);
    port.postMessage({ result: { ...result, png } }, [png.buffer]);
  } else {
    port.postMessage({ result });
  }
} catch (error) {
  port.postMessage({ error: sourceError(error) });
} finally {
  port.close();
}
