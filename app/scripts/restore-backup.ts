/** REP-10: turn a backup file from Google Drive into a local SQLite copy of the library, to look at or move from. */
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { applyMigrationFiles } from "../src/db/migrate.ts";
import { openSqlite } from "../src/db/sqlite.ts";
import { restorePacked } from "../src/jobs/backup.ts";

const [file, out] = process.argv.slice(2);
if (!file || !out) {
  console.error("Usage: npx tsx scripts/restore-backup.ts <backup-….json.gz> <new-file.sqlite>");
  process.exit(1);
}
if (existsSync(out)) {
  console.error(`${out} already exists. Choose a new file name.`);
  process.exit(1);
}
const db = openSqlite(out);
await applyMigrationFiles(db, fileURLToPath(new URL("../migrations", import.meta.url)));
const manifest = await restorePacked(db, readFileSync(file));
console.log(`Restored the backup of ${manifest.at}: ${Object.entries(manifest.rows).filter(([, n]) => n > 0).map(([table, n]) => `${table} ${n}`).join(", ")}`);
