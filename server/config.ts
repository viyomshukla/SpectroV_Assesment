import { mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
mkdirSync(path.join(root, "data"), { recursive: true });

export const DB_PATH = path.join(root, "data", "webintentos.db");
export const DIST = path.join(root, "dist");
export const PORT = Number(process.env.PORT ?? 8787);
export const STEP_DELAY_MS = Number(process.env.STEP_DELAY_MS ?? 700);
