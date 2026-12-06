import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { applySchema } from "./schema.js";

export type AppDatabase = DatabaseSync;

export function openDatabase(dbPath: string): AppDatabase {
  if (dbPath !== ":memory:") {
    mkdirSync(dirname(dbPath), { recursive: true });
  }

  const db = new DatabaseSync(dbPath);
  if (dbPath !== ":memory:") {
    db.exec("PRAGMA journal_mode = WAL;");
    db.exec("PRAGMA busy_timeout = 5000;");
  }
  db.exec("PRAGMA foreign_keys = ON;");
  applySchema(db);
  return db;
}

const transactionDepth = new WeakMap<AppDatabase, number>();

export function runInTransaction<T>(db: AppDatabase, fn: () => T): T {
  const depth = transactionDepth.get(db) ?? 0;
  if (depth > 0) {
    const sp = `sp_${depth}`;
    db.exec(`SAVEPOINT ${sp};`);
    transactionDepth.set(db, depth + 1);
    try {
      const result = fn();
      db.exec(`RELEASE SAVEPOINT ${sp};`);
      return result;
    } catch (error) {
      db.exec(`ROLLBACK TO SAVEPOINT ${sp};`);
      db.exec(`RELEASE SAVEPOINT ${sp};`);
      throw error;
    } finally {
      transactionDepth.set(db, depth);
    }
  }

  db.exec("BEGIN IMMEDIATE;");
  transactionDepth.set(db, 1);
  try {
    const result = fn();
    db.exec("COMMIT;");
    return result;
  } catch (error) {
    db.exec("ROLLBACK;");
    throw error;
  } finally {
    transactionDepth.set(db, 0);
  }
}
