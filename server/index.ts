import { createServer } from "node:http";
import { createApp } from "./app.ts";
import { DB_PATH, DIST, PORT, STEP_DELAY_MS } from "./config.ts";
import { openDb } from "./db.ts";
import { Engine } from "./engine.ts";
import { planner } from "./planner/index.ts";

const server = createServer();

server.on("error", (e: NodeJS.ErrnoException) => {
  console.error(
    e.code === "EADDRINUSE"
      ? `Port ${PORT} is already in use. Another copy is probably running (npm run dev or npm start). Use that one, or stop it first.`
      : e,
  );
  process.exit(1);
});

// Claim the port first: starting the engine marks unfinished runs as interrupted,
// which must not happen while another copy is still running them.
server.listen(PORT, "127.0.0.1", () => {
  const db = openDb(DB_PATH);
  server.on("request", createApp(db, new Engine(db, planner, STEP_DELAY_MS), DIST));
  console.log(`WebIntentOS API on http://127.0.0.1:${PORT}`);
});
