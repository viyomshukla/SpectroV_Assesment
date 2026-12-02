import { DB_PATH } from "./config.ts";
import { openDb, resetDb } from "./db.ts";

resetDb(openDb(DB_PATH));
console.log("Demo data reset; run history and audit log cleared. Restart the server if it is running.");
