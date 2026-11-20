import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { catalogueLoad, chunkStatements, formatLoadPlan, renderSqlScript } from "../src/domain/koha-load.ts";
import type { ImportedAuthority, ImportedItem } from "../src/domain/koha-import.ts";
import type { MarcRecord } from "../src/domain/marc.ts";

const marcValue = z.union([
  z.string(),
  z.object({
    ind1: z.string(),
    ind2: z.string(),
    subfields: z.array(z.record(z.string())),
  }),
]);

const recordSchema = z.object({
  koha_biblionumber: z.number().int(),
  marc: z.object({
    leader: z.string(),
    fields: z.array(z.record(z.string(), marcValue)),
  }),
});

const itemSchema = z.object({
  koha_itemnumber: z.number().int().nullable(),
  koha_biblionumber: z.number().int().nullable(),
  barcode: z.string(),
  home_branch: z.string(),
  current_branch: z.string(),
  call_number: z.string(),
  call_number_sort: z.string(),
  item_type: z.string(),
  collection: z.string(),
  location: z.string(),
  enumchron: z.string(),
  copy_number: z.string(),
  not_for_loan: z.number().int(),
  lost: z.number().int(),
  withdrawn: z.number().int(),
  damaged: z.number().int(),
  public_note: z.string(),
  staff_note: z.string(),
  date_acquired: z.string(),
  total_loans: z.number().int(),
});

const authoritySchema = z.object({
  koha_authid: z.number().int().nullable(),
  type: z.string(),
  heading: z.string(),
  heading_norm: z.string(),
  marc: z.object({
    leader: z.string(),
    fields: z.array(z.record(z.string(), marcValue)),
  }),
});

function readJsonl(directory: string, name: string): unknown[] {
  const lines = readFileSync(join(directory, name), "utf8").split("\n");
  const rows: unknown[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]?.trim() ?? "";
    if (!line) continue;
    try {
      rows.push(JSON.parse(line) as unknown);
    } catch {
      throw new Error(`${name} line ${index + 1} is not JSON`);
    }
  }
  return rows;
}

function ident(row: unknown, key: string): string {
  if (!row || typeof row !== "object" || !(key in row)) return "";
  const value = (row as Record<string, unknown>)[key];
  return typeof value === "number" || typeof value === "string" ? String(value) : "";
}

function parseRows<T>(name: string, rows: unknown[], schema: z.ZodType<T>, key: string): T[] {
  return rows.map((row, index) => {
    const parsed = schema.safeParse(row);
    if (!parsed.success) throw new Error(`${name} ${ident(row, key) || `row-${index + 1}`} is not a catalogue row`);
    return parsed.data;
  });
}

export function readCatalogue(directory: string): {
  records: { kohaBiblionumber: number; marc: MarcRecord }[];
  items: ImportedItem[];
  authorities: ImportedAuthority[];
} {
  const records = parseRows("records.jsonl", readJsonl(directory, "records.jsonl"), recordSchema, "koha_biblionumber");
  const items = parseRows("items.jsonl", readJsonl(directory, "items.jsonl"), itemSchema, "barcode");
  const authorities = parseRows("authorities.jsonl", readJsonl(directory, "authorities.jsonl"), authoritySchema, "koha_authid");
  return {
    records: records.map((row) => ({ kohaBiblionumber: row.koha_biblionumber, marc: row.marc as MarcRecord })),
    items: items.map((row) => ({
      kohaItemnumber: row.koha_itemnumber,
      kohaBiblionumber: row.koha_biblionumber,
      barcode: row.barcode,
      homeBranch: row.home_branch,
      currentBranch: row.current_branch,
      callNumber: row.call_number,
      callNumberSort: row.call_number_sort,
      itemType: row.item_type,
      collection: row.collection,
      location: row.location,
      enumchron: row.enumchron,
      copyNumber: row.copy_number,
      notForLoan: row.not_for_loan,
      lost: row.lost,
      withdrawn: row.withdrawn,
      damaged: row.damaged,
      publicNote: row.public_note,
      staffNote: row.staff_note,
      dateAcquired: row.date_acquired,
      totalLoans: row.total_loans,
    })),
    authorities: authorities.map((row) => ({
      kohaAuthid: row.koha_authid,
      type: row.type,
      heading: row.heading,
      headingNorm: row.heading_norm,
      marc: row.marc as MarcRecord,
    })),
  };
}

const COUNT_SQL = `select
  (select count(*) from records) as records,
  (select count(*) from items) as items,
  (select count(*) from authorities) as authorities,
  (select count(*) from record_authorities) as links,
  (select count(*) from records_fts) as search_rows,
  (select count(*) from patrons) as patrons`;

type Counts = {
  records: number;
  items: number;
  authorities: number;
  links: number;
  search_rows: number;
  patrons: number;
};

function findCounts(payload: unknown): Counts | null {
  const queue: unknown[] = [payload];
  while (queue.length > 0) {
    const current = queue.shift();
    if (!current || typeof current !== "object") continue;
    if (Array.isArray(current)) {
      queue.push(...current);
      continue;
    }
    const record = current as Record<string, unknown>;
    if (typeof record.records === "number" && typeof record.items === "number" && typeof record.patrons === "number") {
      return {
        records: record.records,
        items: record.items,
        authorities: Number(record.authorities),
        links: Number(record.links),
        search_rows: Number(record.search_rows),
        patrons: record.patrons,
      };
    }
    queue.push(...Object.values(record));
  }
  return null;
}

function wrangler(args: string[]): string {
  const appDir = fileURLToPath(new URL("..", import.meta.url));
  const result = spawnSync(join(appDir, "node_modules", ".bin", "wrangler"), args, {
    cwd: appDir,
    encoding: "utf8",
    maxBuffer: 20 * 1024 * 1024,
  });
  if (result.status !== 0) {
    const text = `${result.stderr ?? ""}\n${result.stdout ?? ""}`;
    const detail = text.split("\n").map((line) => line.trim()).filter((line) => line && line.length < 240 && !line.startsWith("insert ") && !line.startsWith("select ")).slice(0, 8).join(" ");
    throw new Error(detail.slice(0, 500) || "wrangler failed");
  }
  return result.stdout;
}

function queryCounts(database: string): Counts {
  const stdout = wrangler(["d1", "execute", database, "--remote", "--json", "--command", COUNT_SQL]);
  const start = stdout.search(/[[{]/);
  const counts = start >= 0 ? findCounts(JSON.parse(stdout.slice(start)) as unknown) : null;
  if (!counts) throw new Error("The count query returned no rows");
  return counts;
}

function formatCounts(counts: Counts): string {
  return [
    `records ${counts.records}`,
    `items ${counts.items}`,
    `authorities ${counts.authorities}`,
    `links ${counts.links}`,
    `search-rows ${counts.search_rows}`,
    `patrons ${counts.patrons}`,
    counts.search_rows === counts.records ? "ok" : "failed",
    "",
  ].join("\n");
}

const inputFlag = process.argv.indexOf("--in");
const databaseFlag = process.argv.indexOf("--database");
if (inputFlag > 0 && process.argv[1]?.endsWith("load.ts")) {
  const input = process.argv[inputFlag + 1];
  const database = databaseFlag > 0 ? process.argv[databaseFlag + 1] : undefined;
  if (!input) throw new Error("load.ts needs --in");
  const plan = catalogueLoad({ ...readCatalogue(input), now: new Date().toISOString() });
  if (plan.problems.length > 0 || !database || process.argv.includes("--dry-run")) {
    process.stdout.write(formatLoadPlan(plan));
    if (plan.problems.length > 0) process.exitCode = 1;
  } else {
    const chunks = chunkStatements(plan.statements, 500);
    const progressPath = join(input, "load-progress.json");
    let done = 0;
    try {
      const saved = JSON.parse(readFileSync(progressPath, "utf8")) as { statements?: number; done?: number };
      if (saved.statements === plan.statements.length && typeof saved.done === "number") done = saved.done;
    } catch {
      done = 0;
    }
    const directory = join(tmpdir(), "library-load");
    mkdirSync(directory, { recursive: true });
    const before = queryCounts(database);
    for (let index = done; index < chunks.length; index += 1) {
      const file = join(directory, `batch-${index}.sql`);
      writeFileSync(file, renderSqlScript(chunks[index] ?? []));
      try {
        wrangler(["d1", "execute", database, "--remote", "--yes", "--json", "--file", file]);
        rmSync(file, { force: true });
      } catch (error) {
        const message = error instanceof Error ? error.message : "load failed";
        throw new Error(`batch ${index + 1} of ${chunks.length}: ${message}`);
      }
      done = index + 1;
      writeFileSync(progressPath, JSON.stringify({ statements: plan.statements.length, done }));
      process.stdout.write(`batch ${done} ${chunks.length}\n`);
    }
    const after = queryCounts(database);
    if (after.patrons !== before.patrons) {
      process.stdout.write(formatCounts(after).replace("ok", "failed"));
      throw new Error("Patron rows changed");
    }
    process.stdout.write(formatCounts(after));
  }
}
