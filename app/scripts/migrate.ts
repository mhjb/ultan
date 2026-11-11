import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

type Row = Record<string, unknown>;

function readJsonl(directory: string, name: string): Row[] {
  const path = join(directory, name);
  try {
    return readFileSync(path, "utf8")
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Row);
  } catch {
    return [];
  }
}

function writeJsonl(directory: string, name: string, rows: Row[]) {
  writeFileSync(join(directory, name), rows.map((row) => JSON.stringify(row)).join("\n") + (rows.length ? "\n" : ""));
}

function text(row: Row, key: string): string {
  const value = row[key];
  return value == null ? "" : String(value);
}

export function transformDirectory(input: string, output: string): void {
  mkdirSync(output, { recursive: true });
  const borrowers = readJsonl(input, "borrowers.jsonl");
  writeJsonl(output, "patrons.jsonl", borrowers.map((row) => ({
    koha_borrowernumber: Number(row.borrowernumber),
    card_number: text(row, "cardnumber"),
    surname: text(row, "surname"),
    first_name: text(row, "firstname"),
    preferred_name: text(row, "othernames"),
    category: text(row, "categorycode"),
    email: text(row, "email").toLowerCase(),
    phone: text(row, "phone") || text(row, "mobile"),
    expiry: text(row, "dateexpiry"),
    staff_note: text(row, "borrowernotes"),
    restriction_note: text(row, "debarredcomment"),
    restricted_until: text(row, "debarred"),
  })));
  writeJsonl(output, "items.jsonl", readJsonl(input, "items.jsonl").map((row) => ({
    koha_itemnumber: Number(row.itemnumber),
    koha_biblionumber: Number(row.biblionumber),
    barcode: text(row, "barcode"),
    home_branch: text(row, "homebranch"),
    current_branch: text(row, "holdingbranch"),
    call_number: text(row, "itemcallnumber"),
    item_type: text(row, "itype"),
  })));
  const issues = readJsonl(input, "issues.jsonl").map((row) => ({
    koha_issue_id: String(row.issue_id),
    koha_itemnumber: Number(row.itemnumber),
    koha_borrowernumber: row.borrowernumber == null ? null : Number(row.borrowernumber),
    due_at: text(row, "date_due"),
    returned_at: null,
  }));
  const oldIssues = readJsonl(input, "old_issues.jsonl").map((row) => ({
    koha_issue_id: String(row.issue_id),
    koha_itemnumber: Number(row.itemnumber),
    koha_borrowernumber: row.borrowernumber == null ? null : Number(row.borrowernumber),
    due_at: text(row, "date_due"),
    returned_at: text(row, "returndate") || text(row, "issuedate"),
  }));
  writeJsonl(output, "loans.jsonl", [...issues, ...oldIssues]);
  const reserves = readJsonl(input, "reserves.jsonl").map((row) => ({
    koha_reserve_id: String(row.reserve_id),
    biblionumber: Number(row.biblionumber),
    priority: Number(row.priority),
    open: true,
  }));
  const oldReserves = readJsonl(input, "old_reserves.jsonl").map((row) => ({
    koha_reserve_id: String(row.reserve_id),
    biblionumber: Number(row.biblionumber ?? 0),
    priority: Number(row.priority ?? 0),
    open: false,
  }));
  writeJsonl(output, "holds.jsonl", [...reserves, ...oldReserves]);
  writeJsonl(output, "statistics.jsonl", readJsonl(input, "statistics.jsonl").map((row) => ({ at: text(row, "datetime") })));
  writeJsonl(output, "authorities.jsonl", readJsonl(input, "auth_header.jsonl").map((row) => ({ koha_authid: Number(row.authid) })));
  writeJsonl(output, "records.jsonl", readJsonl(input, "records.jsonl").map((row) => ({
    koha_biblionumber: Number(row.biblionumber),
    title: text(row, "title"),
    author: text(row, "author"),
    authorityIds: Array.isArray(row.authorityIds) ? row.authorityIds.map(String) : [],
  })));
}

const inputFlag = process.argv.indexOf("--in");
const outputFlag = process.argv.indexOf("--out");
if (inputFlag > 0 && outputFlag > 0 && process.argv[1]?.endsWith("migrate.ts")) {
  const input = process.argv[inputFlag + 1];
  const output = process.argv[outputFlag + 1];
  if (!input || !output) throw new Error("migrate.ts needs --in and --out directories");
  transformDirectory(input, output);
}
