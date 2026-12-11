import { isAbsolute } from "node:path";
import { loadEnvFile } from "node:process";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import {
  DEFAULT_MAX_DXF_ENTITIES,
  DEFAULT_MAX_PDF_PAGES,
  DEFAULT_MAX_UPLOAD_BYTES,
  DEFAULT_QUEUE_PREFIX,
} from "@scan-design/shared";

const positiveInt = z.coerce.number().int().positive();
const port = positiveInt.max(65_535);
const httpUrl = z.url({ protocol: /^https?$/ });
const originSchema = httpUrl.refine(
  (value) => new URL(value).origin === value,
  "Use an exact HTTP origin without a trailing slash.",
);
const configSchema = z.object({
  MONGODB_URI: z.string().regex(/^mongodb(?:\+srv)?:\/\//),
  REDIS_URL: z.url({ protocol: /^rediss?$/ }),
  REDIS_QUEUE_PREFIX: z
    .string()
    .regex(/^[\w-]+$/)
    .default(DEFAULT_QUEUE_PREFIX),
  S3_ENDPOINT: httpUrl,
  S3_BROWSER_ENDPOINT: httpUrl.optional(),
  S3_REGION: z.string().min(1).default("us-east-1"),
  S3_ACCESS_KEY_ID: z.string().min(1),
  S3_SECRET_ACCESS_KEY: z.string().min(1),
  S3_BUCKET: z.string().regex(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/),
  S3_FORCE_PATH_STYLE: z
    .enum(["true", "false"])
    .default("true")
    .transform((value) => value === "true"),
  S3_OBJECT_PREFIX: z
    .string()
    .regex(/^[\w-]+(?:\/[\w-]+)*$/)
    .default("dev"),
  API_PORT: port.default(4100),
  API_BIND_HOST: z.enum(["127.0.0.1", "0.0.0.0"]).default("127.0.0.1"),
  WORKER_HEALTH_PORT: port.optional(),
  CAD_V2_ENABLED: z
    .enum(["true", "false"])
    .default("false")
    .transform((value) => value === "true"),
  CAD_V3_ENABLED: z
    .enum(["true", "false"])
    .default("false")
    .transform((value) => value === "true"),
  CAD_PYTHON: z.string().min(1).default("/opt/sd-cad/bin/python"),
  CAD_SCRATCH: z.string().min(1).default("/tmp"),
  // Optional ONNX plan detector whose hints corroborate CAD V3 evidence. Unset: no detection.
  CAD_VISION_MODEL: z
    .string()
    .refine(isAbsolute, "CAD_VISION_MODEL must be an absolute path.")
    .optional(),
  CAD_VISION_THREADS: positiveInt.max(8).default(2),
  CORS_ORIGIN: z
    .string()
    .transform((value) => value.split(",").map((origin) => origin.trim()))
    .pipe(z.array(originSchema).min(1)),
  MAX_UPLOAD_BYTES: positiveInt
    .max(50 * 1024 * 1024)
    .default(DEFAULT_MAX_UPLOAD_BYTES),
  MAX_DXF_ENTITIES: positiveInt.default(DEFAULT_MAX_DXF_ENTITIES),
  MAX_PDF_PAGES: positiveInt.default(DEFAULT_MAX_PDF_PAGES),
  PRESIGN_TTL_SECONDS: positiveInt.max(600).default(120),
  UPLOAD_RATE_LIMIT_PER_MINUTE: positiveInt.default(30),
});

export type Config = z.output<typeof configSchema>;

export function readConfig(environment?: NodeJS.ProcessEnv): Config {
  if (!environment) {
    try {
      loadEnvFile(fileURLToPath(new URL("../../.env", import.meta.url)));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  const result = configSchema.safeParse(environment ?? process.env);
  if (!result.success) {
    const keys = result.error.issues
      .map((issue) => issue.path.join("."))
      .join(", ");
    throw new Error("Invalid environment configuration for " + keys);
  }
  return result.data;
}
