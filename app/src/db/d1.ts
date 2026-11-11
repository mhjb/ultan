import type { Database, SqlParam, Statement } from "./database.ts";

export type D1Like = {
  prepare(query: string): {
    bind(...values: unknown[]): {
      all<T>(): Promise<{ results: T[] }>;
      first<T>(): Promise<T | null>;
      run(): Promise<unknown>;
    };
  };
  batch(statements: unknown[]): Promise<unknown>;
  exec(query: string): Promise<unknown>;
};

export function openD1(d1: D1Like): Database {
  return {
    async all<T>(sql: string, params: SqlParam[] = []) {
      const result = await d1.prepare(sql).bind(...params).all<T>();
      return result.results;
    },
    async get<T>(sql: string, params: SqlParam[] = []) {
      const row = await d1.prepare(sql).bind(...params).first<T>();
      return row ?? undefined;
    },
    async run(sql: string, params: SqlParam[] = []) {
      const result = (await d1.prepare(sql).bind(...params).run()) as {
        meta?: { last_row_id?: number; changes?: number };
      };
      return { lastId: result.meta?.last_row_id ?? 0, changes: result.meta?.changes ?? 0 };
    },
    async batch(statements: Statement[]) {
      await d1.batch(statements.map((statement) => d1.prepare(statement.sql).bind(...(statement.params ?? []))));
    },
    async exec(sql: string) {
      await d1.exec(sql);
    },
  };
}
