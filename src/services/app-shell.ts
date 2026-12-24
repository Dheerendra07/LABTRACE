import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { sha256 } from "../lib/text";

const folder = resolve(process.cwd(), "public");
const WORKER = "sw.js";

/** Every file the app is made of, and one fingerprint for the whole set. */
function describeShell(): { version: string; files: string[] } {
  const names = readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && !entry.name.startsWith("."))
    .map((entry) => join(entry.parentPath, entry.name).slice(folder.length + 1).replace(/\\/g, "/"))
    .sort();
  const version = sha256(names.map((name) => `${name}:${sha256(readFileSync(join(folder, name)))}`).join("\n")).slice(0, 16);
  return { version, files: names.filter((name) => name !== WORKER).map((name) => `/console/${name === "index.html" ? "" : name}`) };
}

export const shell = describeShell();

/** The worker that opens the app from the device. Its text changes with every release, which is how browsers notice one. */
export const workerScript = `const VERSION = "${shell.version}";\nconst FILES = ${JSON.stringify(shell.files)};\n${readFileSync(join(folder, WORKER), "utf8")}`;
