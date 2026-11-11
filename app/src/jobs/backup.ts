import type { Database, SqlParam } from "../db/database.ts";

const SKIP = new Set(["records_fts", "d1_migrations", "sqlite_sequence"]);

type TableDump = Record<string, Record<string, SqlParam>[]>;

function tableName(name: string): string {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) || SKIP.has(name)) {
    throw new Error(`Refusing to copy table ${name}`);
  }
  return name;
}

export async function dumpDatabase(db: Database): Promise<string> {
  const tables = await db.all<{ name: string }>(
    "select name from sqlite_master where type = 'table' order by name",
  );
  const dump: TableDump = {};
  for (const table of tables) {
    if (SKIP.has(table.name) || table.name.startsWith("records_fts") || table.name.startsWith("_") || table.name.startsWith("sqlite")) continue;
    dump[table.name] = await db.all<Record<string, SqlParam>>(`select * from ${tableName(table.name)}`);
  }
  return JSON.stringify(dump);
}

export async function restoreDatabase(db: Database, payload: string): Promise<void> {
  const dump = JSON.parse(payload) as TableDump;
  await db.exec("PRAGMA foreign_keys = OFF");
  try {
    for (const [name, rows] of Object.entries(dump)) {
      const table = tableName(name);
      await db.run(`delete from ${table}`);
      for (const row of rows) {
        const columns = Object.keys(row);
        if (columns.length === 0) continue;
        const placeholders = columns.map(() => "?").join(", ");
        await db.run(
          `insert into ${table} (${columns.join(", ")}) values (${placeholders})`,
          columns.map((column) => row[column] ?? null),
        );
      }
    }
  } finally {
    await db.exec("PRAGMA foreign_keys = ON");
  }
}

export async function ftsPresent(db: Database): Promise<boolean> {
  const row = await db.get<{ n: number }>(
    "select count(*) as n from sqlite_master where name = 'records_fts'",
  );
  return (row?.n ?? 0) === 1;
}
