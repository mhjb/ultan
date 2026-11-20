import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import {
  circLoad,
  formatCircLoadPlan,
  type CircCategory,
  type CircHold,
  type CircLoan,
  type CircPatron,
} from "../src/domain/koha-circ-load.ts";
import { chunkStatements, renderSqlScript } from "../src/domain/koha-load.ts";

const patronSchema = z.object({
  koha_borrowernumber: z.number().int(),
  card_number: z.string(),
  surname: z.string(),
  first_name: z.string(),
  preferred_name: z.string(),
  category: z.string(),
  email: z.string(),
  phone: z.string(),
  expiry: z.string(),
  staff_note: z.string(),
  restriction_note: z.string(),
  restricted_until: z.string(),
});

const loanSchema = z.object({
  koha_issue_id: z.string(),
  koha_itemnumber: z.number().int(),
  koha_borrowernumber: z.number().int().nullable(),
  checked_out_at: z.string().default(""),
  due_at: z.string(),
  renewals: z.number().int().default(0),
  returned_at: z.string().nullable(),
});

const holdSchema = z.object({
  koha_reserve_id: z.string(),
  koha_biblionumber: z.number().int().optional(),
  biblionumber: z.number().int().optional(),
  koha_borrowernumber: z.number().int().nullable().optional(),
  koha_itemnumber: z.number().int().nullable().optional(),
  pickup_branch: z.string().optional(),
  placed_at: z.string().default(""),
  waiting_since: z.string().optional(),
  expires_at: z.string().optional(),
  priority: z.number().int(),
  status: z.enum(["queued", "waiting", "cancelled"]).optional(),
  open: z.boolean().optional(),
});

const categorySchema = z.object({
  categorycode: z.string(),
  description: z.string(),
});

const recordIdSchema = z.object({
  koha_biblionumber: z.number().int(),
});

const itemIdSchema = z.object({
  koha_itemnumber: z.number().int().nullable(),
});

function readJsonl(directory: string, name: string): unknown[] {
  const path = join(directory, name);
  if (!existsSync(path)) return [];
  const lines = readFileSync(path, "utf8").split("\n");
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
    if (!parsed.success) throw new Error(`${name} ${ident(row, key) || `row-${index + 1}`} is not a circulation row`);
    return parsed.data;
  });
}

type ParsedHold = {
  koha_reserve_id: string;
  koha_biblionumber?: number;
  biblionumber?: number;
  koha_borrowernumber?: number | null;
  koha_itemnumber?: number | null;
  pickup_branch?: string;
  placed_at?: string;
  waiting_since?: string;
  expires_at?: string;
  priority: number;
  status?: CircHold["status"];
  open?: boolean;
};

function holdBiblionumber(row: ParsedHold): number {
  return row.koha_biblionumber ?? row.biblionumber ?? 0;
}

function holdStatus(row: ParsedHold): CircHold["status"] {
  if (row.status) return row.status;
  return row.open === false ? "cancelled" : "queued";
}

export function readCirculation(directory: string): {
  patrons: CircPatron[];
  loans: CircLoan[];
  holds: CircHold[];
  categories: CircCategory[];
  knownItemnumbers: Set<number>;
  knownBiblionumbers: Set<number>;
} {
  const patrons = parseRows("patrons.jsonl", readJsonl(directory, "patrons.jsonl"), patronSchema, "koha_borrowernumber");
  const loans: CircLoan[] = parseRows("loans.jsonl", readJsonl(directory, "loans.jsonl"), loanSchema, "koha_issue_id").map((row) => ({
    koha_issue_id: row.koha_issue_id,
    koha_itemnumber: row.koha_itemnumber,
    koha_borrowernumber: row.koha_borrowernumber,
    checked_out_at: row.checked_out_at ?? "",
    due_at: row.due_at,
    renewals: row.renewals ?? 0,
    returned_at: row.returned_at,
  }));
  const holdsRaw = parseRows("holds.jsonl", readJsonl(directory, "holds.jsonl"), holdSchema, "koha_reserve_id") as ParsedHold[];
  const holds: CircHold[] = holdsRaw.map((row) => ({
    koha_reserve_id: row.koha_reserve_id,
    koha_biblionumber: holdBiblionumber(row),
    koha_borrowernumber: row.koha_borrowernumber ?? null,
    koha_itemnumber: row.koha_itemnumber ?? null,
    pickup_branch: row.pickup_branch ?? "",
    placed_at: row.placed_at ?? "",
    waiting_since: row.waiting_since ?? "",
    expires_at: row.expires_at ?? "",
    priority: row.priority,
    status: holdStatus(row),
  }));
  const categories = parseRows("categories.jsonl", readJsonl(directory, "categories.jsonl"), categorySchema, "categorycode");

  const itemRows = parseRows("items.jsonl", readJsonl(directory, "items.jsonl"), itemIdSchema, "koha_itemnumber");
  const recordRows = parseRows("records.jsonl", readJsonl(directory, "records.jsonl"), recordIdSchema, "koha_biblionumber");
  const knownItemnumbers = new Set(itemRows.map((row) => row.koha_itemnumber).filter((id): id is number => id != null));
  const knownBiblionumbers = new Set(recordRows.map((row) => row.koha_biblionumber));

  return { patrons, loans, holds, categories, knownItemnumbers, knownBiblionumbers };
}

const COUNT_SQL = `select
  (select count(*) from records) as records,
  (select count(*) from items) as items,
  (select count(*) from patrons) as patrons,
  (select count(*) from loans) as loans,
  (select count(*) from holds) as holds`;

type Counts = {
  records: number;
  items: number;
  patrons: number;
  loans: number;
  holds: number;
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
    if (
      typeof record.records === "number" &&
      typeof record.patrons === "number" &&
      typeof record.loans === "number"
    ) {
      return {
        records: record.records,
        items: Number(record.items),
        patrons: record.patrons,
        loans: record.loans,
        holds: Number(record.holds),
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

function queryIdSet(database: string, sql: string): Set<number> {
  const stdout = wrangler(["d1", "execute", database, "--remote", "--json", "--command", sql]);
  const start = stdout.search(/[[{]/);
  const payload = start >= 0 ? JSON.parse(stdout.slice(start)) as unknown : null;
  const ids = new Set<number>();
  const queue: unknown[] = payload ? [payload] : [];
  while (queue.length > 0) {
    const current = queue.shift();
    if (!current || typeof current !== "object") continue;
    if (Array.isArray(current)) {
      queue.push(...current);
      continue;
    }
    const record = current as Record<string, unknown>;
    const value = record.koha_itemnumber ?? record.koha_biblionumber ?? record.id;
    if (typeof value === "number") ids.add(value);
    queue.push(...Object.values(record));
  }
  return ids;
}

function formatCounts(counts: Counts): string {
  return [
    `records ${counts.records}`,
    `items ${counts.items}`,
    `patrons ${counts.patrons}`,
    `loans ${counts.loans}`,
    `holds ${counts.holds}`,
    "ok",
    "",
  ].join("\n");
}

function knownIdsFromFiles(itemnumbers: Set<number>, biblionumbers: Set<number>, database: string | undefined) {
  if (itemnumbers.size > 0 || biblionumbers.size > 0) {
    return { itemnumbers, biblionumbers };
  }
  if (!database) return { itemnumbers: new Set<number>(), biblionumbers: new Set<number>() };
  return {
    itemnumbers: queryIdSet(database, "select koha_itemnumber from items where koha_itemnumber is not null"),
    biblionumbers: queryIdSet(database, "select koha_biblionumber from records where koha_biblionumber is not null"),
  };
}

const inputFlag = process.argv.indexOf("--in");
const databaseFlag = process.argv.indexOf("--database");
if (inputFlag > 0 && process.argv[1]?.endsWith("load-circ.ts")) {
  const input = process.argv[inputFlag + 1];
  const database = databaseFlag > 0 ? process.argv[databaseFlag + 1] : undefined;
  const dryRun = process.argv.includes("--dry-run");
  if (!input) throw new Error("load-circ.ts needs --in");
  const circulation = readCirculation(input);
  const ids = knownIdsFromFiles(circulation.knownItemnumbers, circulation.knownBiblionumbers, database);
  const plan = circLoad({
    patrons: circulation.patrons,
    loans: circulation.loans,
    holds: circulation.holds,
    categories: circulation.categories,
    knownItemnumbers: ids.itemnumbers,
    knownBiblionumbers: ids.biblionumbers,
    now: new Date().toISOString(),
  });
  if (plan.problems.length > 0 || !database || dryRun) {
    process.stdout.write(formatCircLoadPlan(plan));
    if (plan.problems.length > 0) process.exitCode = 1;
  } else {
    const chunks = chunkStatements(plan.statements, 500);
    const progressPath = join(input, "load-circ-progress.json");
    let done = 0;
    try {
      const saved = JSON.parse(readFileSync(progressPath, "utf8")) as { statements?: number; done?: number };
      if (saved.statements === plan.statements.length && typeof saved.done === "number") done = saved.done;
    } catch {
      done = 0;
    }
    const directory = join(tmpdir(), "library-load-circ");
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
    if (after.records !== before.records || after.items !== before.items) {
      process.stdout.write(formatCounts(after).replace("ok", "failed"));
      throw new Error("Catalogue rows changed");
    }
    process.stdout.write(formatCounts(after));
  }
}