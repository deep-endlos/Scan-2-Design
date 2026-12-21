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
const optional = <S extends z.ZodType>(schema: S) =>
  z.preprocess(
    (value) => (value === "" ? undefined : value),
    schema.optional(),
  );

const baseSchema = z.object({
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
  CAD_DWG_QUALIFICATION: z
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
  NESTLIKE_AUTH_ORIGIN: z.preprocess(
    (value) => (value === "" ? undefined : value),
    originSchema.optional(),
  ),
  SCANNER_DASHBOARD_ENABLED: z.enum(["true", "false"]).default("false"),
  SCANNER_HANDOFF_ORIGIN: z.preprocess(
    (value) => (value === "" ? undefined : value),
    originSchema
      .refine(
        (value) => new URL(value).protocol === "https:",
        "Use an HTTPS associated domain for scanner handoff.",
      )
      .optional(),
  ),
  MAX_UPLOAD_BYTES: positiveInt
    .max(500 * 1024 * 1024)
    .default(DEFAULT_MAX_UPLOAD_BYTES),
  MAX_DXF_ENTITIES: positiveInt.default(DEFAULT_MAX_DXF_ENTITIES),
  MAX_PDF_PAGES: positiveInt.default(DEFAULT_MAX_PDF_PAGES),
  PRESIGN_TTL_SECONDS: positiveInt.max(600).default(120),
  UPLOAD_RATE_LIMIT_PER_MINUTE: positiveInt.default(30),
  // Accounts in NestLIKE's schemas, held in this service's database and enabled
  // by the signing secret.
  AUTH_JWT_SECRET: optional(z.string().min(32)),
  AUTH_ACCESS_MINUTES: positiveInt.max(1440).default(15),
  AUTH_REFRESH_DAYS: positiveInt.max(90).default(7),
  AUTH_COOKIE_SECURE: z
    .enum(["true", "false"])
    .default("true")
    .transform((value) => value === "true"),
  AUTH_COOKIE_DOMAIN: optional(z.string().regex(/^\.?[a-z0-9.-]+$/i)),
  AUTH_COOKIE_SAMESITE: z.enum(["lax", "strict", "none"]).default("lax"),
  AUTH_CODE_DELIVERY: z.enum(["provider", "console"]).default("provider"),
  EMAIL_HOST: optional(z.string()),
  EMAIL_SERVICE: optional(z.string()),
  EMAIL_PORT: optional(port),
  EMAIL_USER: optional(z.string()),
  EMAIL_PASS: optional(z.string()),
  MSG91_AUTH_KEY: optional(z.string()),
  MSG91_TEMPLATE_ID: optional(z.string()),
});

const configSchema = baseSchema.superRefine((config, context) => {
  const reject = (path: string) =>
    context.addIssue({ code: "custom", path: [path], message: "Invalid" });
  const local = config.AUTH_JWT_SECRET !== undefined;
  if (
    config.SCANNER_DASHBOARD_ENABLED === "true" &&
    (!local || !config.SCANNER_HANDOFF_ORIGIN || !config.AUTH_COOKIE_SECURE)
  )
    reject("SCANNER_DASHBOARD_ENABLED");
  if (local && config.NESTLIKE_AUTH_ORIGIN) reject("NESTLIKE_AUTH_ORIGIN");
  if (config.SCANNER_HANDOFF_ORIGIN && !local && !config.NESTLIKE_AUTH_ORIGIN)
    reject("SCANNER_HANDOFF_ORIGIN");
  if (!local) return;
  if (config.AUTH_CODE_DELIVERY === "console") {
    const hosts = config.CORS_ORIGIN.map((origin) => new URL(origin).hostname);
    if (!hosts.every((host) => host === "localhost" || host === "127.0.0.1"))
      reject("AUTH_CODE_DELIVERY");
  } else if (
    !(config.EMAIL_USER && config.EMAIL_PASS) &&
    !(config.MSG91_AUTH_KEY && config.MSG91_TEMPLATE_ID)
  )
    reject("AUTH_CODE_DELIVERY");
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
