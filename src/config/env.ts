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
  DATABASE_URL: z.string().url().optional(),
  DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(50).default(5),
  DATABASE_POOL_IDLE_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(300_000).default(30_000),
  DATABASE_POOL_CONNECTION_TIMEOUT_MS: z.coerce.number().int().min(250).max(30_000).default(5_000),
  DATABASE_POOL_STATEMENT_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(120_000).default(15_000),
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(0),
  LABTRACE_ALLOW_BOOTSTRAP_TOKEN: z.stringbool().default(false),
  /** Anyone can create an account and gets a private workspace of their own. */
  LABTRACE_OPEN_SIGNUP: z.stringbool().default(true),
  /** Looks papers up by DOI at Crossref and DataCite, and re-checks them weekly for retractions. */
  LABTRACE_PAPER_CHECKS: z.stringbool().default(true),
  /** Optional. Sent to Crossref with each request, which then allows more of them. */
  LABTRACE_CONTACT_EMAIL: z.string().email().optional(),
  /** Stored originals per workspace. Keep modest on a small database plan. */
  LABTRACE_WORKSPACE_STORAGE_MB: z.coerce.number().int().min(1).max(100_000).default(60)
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
