// `npm run local`: LABTRACE on this computer with one command. No Docker, no
// database server, no accounts. Data stays in .labtrace-data (git-ignored).
import { spawn } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { startEmbeddedDatabase } from "./embedded-db.mjs";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const data = join(root, process.env.LABTRACE_LOCAL_DATA || ".labtrace-data");
const port = process.env.PORT || "4000";

const lock = join(data, "running.pid");
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (error) { return error.code === "EPERM"; } };

await mkdir(data, { recursive: true });
// Two copies writing to the same database folder would damage it.
if (existsSync(lock) && alive(Number(readFileSync(lock, "utf8")))) {
  console.error(`LABTRACE is already running on this computer. Stop that copy first, or delete ${lock} if it isn't.`);
  process.exit(1);
}
writeFileSync(lock, String(process.pid));
process.on("exit", () => rmSync(lock, { force: true }));

console.log("Starting the database…");
const database = await startEmbeddedDatabase(join(data, "database"));

const server = spawn(process.execPath, ["--import", "tsx", "src/server.ts"], {
  cwd: root, stdio: "inherit", env: { ...process.env, PORT: port, DATABASE_URL: database.url }
});
console.log(`\n  Open http://localhost:${port}/console/\n  Your data is in ${data}\n  Press Ctrl+C to stop.\n`);

let stopping = false;
const stop = async (code = 0) => {
  if (stopping) return;
  stopping = true;
  server.kill();
  await database.stop().catch(() => {});
  process.exit(code);
};
server.on("exit", (code) => stop(code ?? 0));
process.on("SIGINT", () => stop());
process.on("SIGTERM", () => stop());
