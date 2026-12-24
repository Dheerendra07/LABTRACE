// Runs the test suite in independent groups at the same time, each with its own
// throwaway database, so no group can see or slow down another's data.
//   npm test                 everything
//   npm test -- research     only groups whose name contains "research"
// With DATABASE_URL set (as in CI), that database is used and groups run in turn.
import { spawn } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const self = fileURLToPath(import.meta.url);
const vitest = join("node_modules", "vitest", "vitest.mjs");

const run = (args, env = {}, quiet = false) => new Promise((resolve) => {
  let output = "";
  const child = spawn(process.execPath, args, { env: { ...process.env, ...env }, stdio: quiet ? ["ignore", "pipe", "pipe"] : "inherit" });
  child.stdout?.on("data", (chunk) => { output += chunk; });
  child.stderr?.on("data", (chunk) => { output += chunk; });
  child.on("close", (code) => resolve({ code: code ?? 1, output }));
});

if (process.argv[2] === "--group") {
  const { startEmbeddedDatabase } = await import("./embedded-db.mjs");
  const db = await startEmbeddedDatabase();
  const env = { DATABASE_URL: db.url, LABTRACE_ADMIN_TOKEN: "test-only-operator-token-000000000000" };
  const migrated = await run(["--import", "tsx", "src/scripts/migrate.ts"], env);
  const { code } = migrated.code ? migrated : await run([vitest, "run", ...process.argv.slice(3)], env);
  await db.stop();
  process.exit(code);
}

const files = readdirSync("src", { recursive: true }).map((name) => join("src", String(name))).filter((name) => name.endsWith(".test.ts"));
const usesDatabase = (file) => readFileSync(file, "utf8").includes("startServer");
const groups = [{ name: "logic", args: files.filter((file) => !usesDatabase(file)), plain: true }];
for (const file of files.filter(usesDatabase)) {
  const name = file.replace(/^src[\\/]/, "").replace(".test.ts", "");
  // The biggest file is split by its top-level sections.
  const sections = [...readFileSync(file, "utf8").matchAll(/^(?:describe|withDatabase)\("([^"]+)"/gm)].map((match) => match[1]);
  if (sections.length > 1) for (const section of sections) groups.push({ name: `${name}: ${section}`, args: [file, "-t", `^${section}`] });
  else groups.push({ name, args: [file] });
}

const wanted = process.argv[2];
const chosen = groups.filter((group) => !wanted || group.name.includes(wanted));
if (!chosen.length) { console.error(`No group matches “${wanted}”. Groups: ${groups.map((group) => group.name).join(", ")}`); process.exit(1); }

const external = Boolean(process.env.DATABASE_URL);
const lanes = external ? 1 : Math.max(1, Math.min(4, Math.floor(availableParallelism() / 2)));
const queue = [...chosen];
let failed = 0;
await Promise.all(Array.from({ length: lanes }, async () => {
  for (let group = queue.shift(); group; group = queue.shift()) {
    const startedAt = Date.now();
    const { code, output } = await run(group.plain || external ? [vitest, "run", ...group.args] : [self, "--group", ...group.args], {}, true);
    if (code) failed += 1;
    const summary = output.match(/Tests\s+.*$/m)?.[0].trim() ?? "";
    console.log(`${code ? "FAIL" : "ok  "} ${group.name} (${((Date.now() - startedAt) / 1000).toFixed(1)}s) ${summary}${code ? `\n${output}` : ""}`);
  }
}));
process.exit(failed ? 1 : 0);
