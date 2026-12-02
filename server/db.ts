import { DatabaseSync } from "node:sqlite";
import { seed } from "./seed.ts";

export type Db = DatabaseSync;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, name TEXT NOT NULL, role TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS products (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, price INTEGER NOT NULL, fee REAL NOT NULL,
  settlementDays INTEGER NOT NULL, maxTransactions INTEGER NOT NULL, support TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS payments (
  id INTEGER PRIMARY KEY, customer TEXT NOT NULL, product TEXT NOT NULL, amount INTEGER NOT NULL,
  method TEXT NOT NULL, gateway TEXT NOT NULL, status TEXT NOT NULL, failureCode TEXT,
  flagged INTEGER NOT NULL DEFAULT 0, createdAt TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT, paymentId INTEGER NOT NULL, ts TEXT NOT NULL, message TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS charges (
  idempotencyKey TEXT PRIMARY KEY, paymentId INTEGER NOT NULL, gateway TEXT NOT NULL, ts TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS refunds (
  id INTEGER PRIMARY KEY AUTOINCREMENT, idempotencyKey TEXT UNIQUE NOT NULL, paymentId INTEGER NOT NULL,
  amount INTEGER NOT NULL, status TEXT NOT NULL, ts TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS card_links (
  id INTEGER PRIMARY KEY AUTOINCREMENT, idempotencyKey TEXT UNIQUE NOT NULL, paymentId INTEGER NOT NULL,
  status TEXT NOT NULL, ts TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT, idempotencyKey TEXT UNIQUE NOT NULL, kind TEXT NOT NULL,
  period TEXT NOT NULL, rows TEXT NOT NULL, total INTEGER NOT NULL, exported INTEGER NOT NULL DEFAULT 0, ts TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS gateways (name TEXT PRIMARY KEY, up INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS runs (id TEXT PRIMARY KEY, userId TEXT NOT NULL, createdAt TEXT NOT NULL, doc TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT NOT NULL, runId TEXT, stepId TEXT, userId TEXT NOT NULL,
  event TEXT NOT NULL, detail TEXT NOT NULL, prevHash TEXT NOT NULL, hash TEXT NOT NULL);
`;

export function openDb(path: string): Db {
  const db = new DatabaseSync(path);
  db.exec(SCHEMA);
  const { n } = db.prepare("SELECT COUNT(*) n FROM users").get() as { n: number };
  if (n === 0) seed(db);
  return db;
}

export function resetDb(db: Db): void {
  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
    .all() as { name: string }[];
  for (const { name } of tables) db.exec(`DROP TABLE "${name}"`);
  db.exec(SCHEMA);
  seed(db);
}

export function transaction<T>(db: Db, fn: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const out = fn();
    db.exec("COMMIT");
    return out;
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}
