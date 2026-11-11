import Database from "better-sqlite3";
import type { Database as LibDb, SqlParam, Statement } from "./database.ts";

type Row = Record<string, unknown>;

export function openSqlite(filename = ":memory:"): LibDb {
  const sqlite = new Database(filename);
  sqlite.pragma("foreign_keys = ON");
  return {
    async all<T>(sql: string, params: SqlParam[] = []) {
      return sqlite.prepare(sql).all(...params) as T[];
    },
    async get<T>(sql: string, params: SqlParam[] = []) {
      return sqlite.prepare(sql).get(...params) as T | undefined;
    },
    async run(sql: string, params: SqlParam[] = []) {
      const result = sqlite.prepare(sql).run(...params);
      return { lastId: Number(result.lastInsertRowid), changes: result.changes };
    },
    async batch(statements: Statement[]) {
      // Node has interactive transactions. D1 does not, so callers use batch()
      // and only this adapter turns one batch into a single sqlite transaction.
      const apply = sqlite.transaction((group: Statement[]) => {
        for (const statement of group) {
          sqlite.prepare(statement.sql).run(...(statement.params ?? []));
        }
      });
      apply(statements);
    },
    async exec(sql: string) {
      sqlite.exec(sql);
    },
  };
}

export type { Row };
