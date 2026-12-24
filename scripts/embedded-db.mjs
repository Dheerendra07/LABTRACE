// A real PostgreSQL (compiled to WebAssembly) for laptops without Docker or a
// database server. Used by `npm run local` and `npm test`; never in production.
import { createServer } from "node:net";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";

const freePort = () => new Promise((resolve, reject) => {
  const probe = createServer();
  probe.once("error", reject);
  probe.listen(0, "127.0.0.1", () => { const { port } = probe.address(); probe.close(() => resolve(port)); });
});

/** Leave `folder` out for a throwaway in-memory database. */
export async function startEmbeddedDatabase(folder) {
  const db = await PGlite.create({ ...(folder ? { dataDir: folder } : {}), extensions: { vector } });
  const port = await freePort();
  const server = new PGLiteSocketServer({ db, port, host: "127.0.0.1", maxConnections: 20 });
  await server.start();
  return {
    url: `postgresql://postgres:postgres@127.0.0.1:${port}/postgres?sslmode=disable`,
    stop: async () => { await server.stop(); await db.close(); }
  };
}
