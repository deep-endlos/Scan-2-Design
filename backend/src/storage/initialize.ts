import { readConfig } from "../config.js";
import { createS3Storage } from "./s3.js";

const config = readConfig();
const storage = createS3Storage(config);
try {
  await storage.initializeBucket();
  console.log(
    JSON.stringify({ event: "infra.bucket_ready", bucket: config.S3_BUCKET }),
  );
} catch {
  console.error(
    JSON.stringify({
      event: "infra.bucket_initialization_failed",
      bucket: config.S3_BUCKET,
    }),
  );
  process.exitCode = 1;
} finally {
  storage.close();
}
