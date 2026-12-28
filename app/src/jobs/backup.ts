import type { Database, SqlParam } from "../db/database.ts";
import { ftsStatements } from "../db/queries.ts";
import { extractRecord, type MarcRecord } from "../domain/marc.ts";
import { addDays, calendarDate } from "../domain/clock.ts";
import type { ObjectBucket } from "../storage.ts";

const SKIP = new Set(["records_fts", "d1_migrations", "sqlite_sequence"]);

type TableDump = Record<string, Record<string, SqlParam>[]>;

function tableName(name: string): string {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) || SKIP.has(name)) {
    throw new Error(`Refusing to copy table ${name}`);
  }
  return name;
}

/** Not worth keeping: signed-in sessions and sign-in links, and page-view counts that crawlers fill. */
const EPHEMERAL = new Set(["sessions", "login_tokens", "usage_days"]);
const PAGE = 500;
const KEEP_DAYS = 30;
export const LAST_BACKUP_KEY = "cache:last_backup";

export type BackupManifest = { at: string; files: string[]; rows: Record<string, number> };

/**
 * REP-9: copy every table to storage as small JSON files, so the whole database is never in memory at once.
 * The manifest is written last; a folder without one is an unfinished backup.
 */
export async function saveBackup(db: Database, bucket: ObjectBucket, folder: string, now: Date): Promise<BackupManifest> {
  const tables = await db.all<{ name: string }>("select name from sqlite_master where type = 'table' order by name");
  const manifest: BackupManifest = { at: now.toISOString(), files: [], rows: {} };
  for (const { name } of tables) {
    if (SKIP.has(name) || EPHEMERAL.has(name) || name.startsWith("records_fts") || name.startsWith("_") || name.startsWith("sqlite")) continue;
    const table = tableName(name);
    manifest.rows[table] = 0;
    let after = -1;
    for (let part = 1; ; part += 1) {
      const rows = await db.all<Record<string, SqlParam>>(`select rowid as backup_rowid, * from ${table} where rowid > ? order by rowid limit ${PAGE}`, [after]);
      if (rows.length === 0) break;
      after = Number(rows[rows.length - 1]!.backup_rowid);
      for (const row of rows) delete row.backup_rowid;
      const file = `${folder}/${table}-${String(part).padStart(4, "0")}.json`;
      await bucket.put(file, JSON.stringify({ [table]: rows }), { httpMetadata: { contentType: "application/json" } });
      manifest.files.push(file);
      manifest.rows[table] += rows.length;
      if (rows.length < PAGE) break;
    }
  }
  await bucket.put(`${folder}/manifest.json`, JSON.stringify(manifest), { httpMetadata: { contentType: "application/json" } });
  await db.run("insert into settings (key, value) values (?, ?) on conflict(key) do update set value = excluded.value", [LAST_BACKUP_KEY, manifest.at]);
  return manifest;
}

async function readManifest(bucket: ObjectBucket, folder: string): Promise<BackupManifest | null> {
  const object = await bucket.get(`${folder}/manifest.json`);
  return object ? (JSON.parse(new TextDecoder().decode(await object.arrayBuffer())) as BackupManifest) : null;
}

/** REP-9: tonight's backup, then clear out the ones past thirty days (looking back a week in case nights were missed). */
export async function nightlyBackup(db: Database, bucket: ObjectBucket, now: Date, timeZone: string): Promise<BackupManifest> {
  const today = calendarDate(now, timeZone);
  const manifest = await saveBackup(db, bucket, `nightly/${today}`, now);
  for (let age = KEEP_DAYS; age < KEEP_DAYS + 7; age += 1) {
    const folder = `nightly/${addDays(today, -age)}`;
    const old = await readManifest(bucket, folder);
    if (!old) continue;
    for (const file of old.files) await bucket.delete(file);
    await bucket.delete(`${folder}/manifest.json`);
  }
  return manifest;
}

/** REP-9: put a saved backup into a database that already has its tables, replacing what is there. */
export async function restoreBackup(db: Database, bucket: ObjectBucket, folder: string): Promise<void> {
  const manifest = await readManifest(bucket, folder);
  if (!manifest) throw new Error(`${folder} has no finished backup`);
  await db.exec("PRAGMA foreign_keys = OFF");
  try {
    for (const table of Object.keys(manifest.rows)) await db.run(`delete from ${tableName(table)}`);
    await db.run("insert into records_fts (records_fts) values ('delete-all')");
    for (const file of manifest.files) {
      const object = await bucket.get(file);
      if (!object) throw new Error(`${file} is missing from the backup`);
      const [[name, rows]] = Object.entries(JSON.parse(new TextDecoder().decode(await object.arrayBuffer())) as TableDump) as [[string, TableDump[string]]];
      const table = tableName(name);
      await db.batch(rows.flatMap((row) => {
        const columns = Object.keys(row);
        const insert = { sql: `insert into ${table} (${columns.join(", ")}) values (${columns.map(() => "?").join(", ")})`, params: columns.map((column) => row[column] ?? null) };
        // The search index isn't in the backup, so it is rebuilt as each record goes in.
        return table === "records" ? [insert, ...ftsStatements(Number(row.id), extractRecord(JSON.parse(String(row.marc)) as MarcRecord), false)] : [insert];
      }));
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
