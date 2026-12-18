import "dotenv/config";
import { z } from "zod";

const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  CORS_ORIGIN: z.string().url().default("http://localhost:3000"),
  MOSS_PROJECT_ID: z.string().optional(),
  MOSS_PROJECT_KEY: z.string().optional(),
  MOSS_INDEX_NAME: z.string().min(1).max(80).default("labtrace-research-v1"),
  MOSS_MODEL: z.string().min(1).default("moss/fastlane-1"),
  LABTRACE_ADMIN_TOKEN: z.string().optional(),
  UPLOAD_DIR: z.string().min(1).default("./storage/uploads"),
  OBJECT_STORAGE_ENDPOINT: z.preprocess((value) => value === "" ? undefined : value, z.string().trim().url().optional()),
  OBJECT_STORAGE_BUCKET: z.preprocess((value) => value === "" ? undefined : value, z.string().trim().min(3).max(63).optional()),
  OBJECT_STORAGE_REGION: z.string().min(1).max(64).default("auto"),
  OBJECT_STORAGE_ACCESS_KEY_ID: z.preprocess((value) => value === "" ? undefined : value, z.string().min(1).optional()),
  OBJECT_STORAGE_SECRET_ACCESS_KEY: z.preprocess((value) => value === "" ? undefined : value, z.string().min(1).optional()),
  DATABASE_URL: z.string().url().optional(),
  DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(50).default(5),
  DATABASE_POOL_IDLE_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(300_000).default(30_000),
  DATABASE_POOL_CONNECTION_TIMEOUT_MS: z.coerce.number().int().min(250).max(30_000).default(5_000),
  DATABASE_POOL_STATEMENT_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(120_000).default(15_000),
  LABTRACE_WORKSPACE_NAME: z.string().min(1).max(160).default("LABTRACE Research Workspace"),
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(0),
  LABTRACE_ALLOW_BOOTSTRAP_TOKEN: z.stringbool().default(false)
}).superRefine((values, context) => {
  const storageValues = [
    values.OBJECT_STORAGE_ENDPOINT,
    values.OBJECT_STORAGE_BUCKET,
    values.OBJECT_STORAGE_ACCESS_KEY_ID,
    values.OBJECT_STORAGE_SECRET_ACCESS_KEY
  ];
  const configuredCount = storageValues.filter(Boolean).length;
  if (configuredCount > 0 && configuredCount !== storageValues.length) {
    context.addIssue({
      code: "custom",
      path: ["OBJECT_STORAGE_ENDPOINT"],
      message: "Configure endpoint, bucket, access key and secret key together."
    });
  }
  if (values.NODE_ENV === "production" &&
      values.OBJECT_STORAGE_ENDPOINT &&
      !values.OBJECT_STORAGE_ENDPOINT.startsWith("https://")) {
    context.addIssue({
      code: "custom",
      path: ["OBJECT_STORAGE_ENDPOINT"],
      message: "Private object storage must use HTTPS in production."
    });
  }
});
const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  console.error("Invalid environment configuration:", parsed.error.flatten().fieldErrors);
  process.exit(1);
}
export const env = parsed.data;
export function hasMossCredentials(): boolean {
  return Boolean(env.MOSS_PROJECT_ID?.trim() && env.MOSS_PROJECT_KEY?.trim());
}
