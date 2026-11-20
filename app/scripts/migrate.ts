import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { formatMarcImport, kohaMarcImport, type ImportedAuthority, type ImportedItem, type ImportedRecord, type MarcImportReport } from "../src/domain/koha-import.ts";
import { marcXmlCollection } from "../src/domain/marc.ts";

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

function numberOrNull(row: Row, key: string): number | null {
  const value = row[key];
  if (value == null || value === "") return null;
  return Number(value);
}

function holdRow(row: Row, open: boolean) {
  const biblionumber = Number(row.biblionumber);
  if (!biblionumber) return null;
  const found = text(row, "found");
  const status = !open ? "cancelled" : found === "W" || found === "T" ? "waiting" : "queued";
  const placedAt = text(row, "reservedate")
    || text(row, "waitingdate")
    || (!open ? text(row, "cancellationdate") : "");
  return {
    koha_reserve_id: String(row.reserve_id),
    koha_biblionumber: biblionumber,
    koha_borrowernumber: numberOrNull(row, "borrowernumber"),
    koha_itemnumber: numberOrNull(row, "itemnumber"),
    pickup_branch: text(row, "branchcode"),
    placed_at: placedAt,
    waiting_since: text(row, "waitingdate"),
    expires_at: text(row, "expirationdate"),
    priority: Number(row.priority ?? 0),
    status,
    open,
  };
}

function loanRow(row: Row, returnedAt: string | null) {
  const itemnumber = Number(row.itemnumber);
  if (!itemnumber) return null;
  return {
    koha_issue_id: String(row.issue_id),
    koha_itemnumber: itemnumber,
    koha_borrowernumber: numberOrNull(row, "borrowernumber"),
    checked_out_at: text(row, "issuedate"),
    due_at: text(row, "date_due"),
    renewals: Number(row.renewals_count ?? 0),
    returned_at: returnedAt,
  };
}

function recordRow(row: ImportedRecord) {
  const extracted = row.extracted;
  return {
    koha_biblionumber: row.kohaBiblionumber,
    title: extracted.title,
    title_sort: extracted.titleSort,
    author: extracted.author,
    author_sort: extracted.authorSort,
    publisher: extracted.publisher,
    pub_year: extracted.pubYear,
    edition: extracted.edition,
    isbns: extracted.isbns,
    lccn: extracted.lccn,
    lc_class: extracted.lcClass,
    dewey: extracted.dewey,
    subjects: extracted.subjects,
    series: extracted.series,
    notes: extracted.notes,
    authorityIds: row.authorityIds,
    marc: row.marc,
  };
}

function itemRow(item: ImportedItem) {
  return {
    koha_itemnumber: item.kohaItemnumber,
    koha_biblionumber: item.kohaBiblionumber,
    barcode: item.barcode,
    home_branch: item.homeBranch,
    current_branch: item.currentBranch,
    call_number: item.callNumber,
    call_number_sort: item.callNumberSort,
    item_type: item.itemType,
    collection: item.collection,
    location: item.location,
    enumchron: item.enumchron,
    copy_number: item.copyNumber,
    not_for_loan: item.notForLoan,
    lost: item.lost,
    withdrawn: item.withdrawn,
    damaged: item.damaged,
    public_note: item.publicNote,
    staff_note: item.staffNote,
    date_acquired: item.dateAcquired,
    total_loans: item.totalLoans,
  };
}

function authorityRow(authority: ImportedAuthority) {
  return {
    koha_authid: authority.kohaAuthid,
    type: authority.type,
    heading: authority.heading,
    heading_norm: authority.headingNorm,
    marc: authority.marc,
  };
}

export function transformDirectory(input: string, output: string): MarcImportReport | null {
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
  const xmlNames = readdirSync(input).filter((name) => name.endsWith(".xml")).sort();
  const imported = xmlNames.length === 0
    ? null
    : kohaMarcImport(xmlNames.flatMap((name) => marcXmlCollection(readFileSync(join(input, name), "utf8"))));
  writeJsonl(output, "items.jsonl", imported
    ? imported.items.map(itemRow)
    : readJsonl(input, "items.jsonl").map((row) => ({
      koha_itemnumber: Number(row.itemnumber),
      koha_biblionumber: Number(row.biblionumber),
      barcode: text(row, "barcode"),
      home_branch: text(row, "homebranch"),
      current_branch: text(row, "holdingbranch"),
      call_number: text(row, "itemcallnumber"),
      item_type: text(row, "itype"),
    })));
  writeJsonl(output, "loans.jsonl", [
    ...readJsonl(input, "issues.jsonl").map((row) => loanRow(row, null)),
    ...readJsonl(input, "old_issues.jsonl").map((row) => loanRow(row, text(row, "returndate") || null)),
  ].filter((row): row is NonNullable<ReturnType<typeof loanRow>> => row != null));
  writeJsonl(output, "holds.jsonl", [
    ...readJsonl(input, "reserves.jsonl").map((row) => holdRow(row, true)),
    ...readJsonl(input, "old_reserves.jsonl").map((row) => holdRow(row, false)),
  ].filter((row): row is NonNullable<ReturnType<typeof holdRow>> => row != null));
  writeJsonl(output, "categories.jsonl", readJsonl(input, "categories.jsonl").map((row) => ({
    categorycode: text(row, "categorycode"),
    description: text(row, "description"),
  })));
  writeJsonl(output, "statistics.jsonl", readJsonl(input, "statistics.jsonl").map((row) => ({ at: text(row, "datetime") })));
  writeJsonl(output, "authorities.jsonl", imported
    ? imported.authorities.map(authorityRow)
    : readJsonl(input, "auth_header.jsonl").map((row) => ({ koha_authid: Number(row.authid) })));
  writeJsonl(output, "records.jsonl", imported
    ? imported.records.map(recordRow)
    : readJsonl(input, "records.jsonl").map((row) => ({
      koha_biblionumber: Number(row.biblionumber),
      title: text(row, "title"),
      author: text(row, "author"),
      authorityIds: Array.isArray(row.authorityIds) ? row.authorityIds.map(String) : [],
    })));
  return imported?.report ?? null;
}

const inputFlag = process.argv.indexOf("--in");
const outputFlag = process.argv.indexOf("--out");
if (inputFlag > 0 && outputFlag > 0 && process.argv[1]?.endsWith("migrate.ts")) {
  const input = process.argv[inputFlag + 1];
  const output = process.argv[outputFlag + 1];
  if (!input || !output) throw new Error("migrate.ts needs --in and --out directories");
  const report = transformDirectory(input, output);
  if (report) process.stdout.write(formatMarcImport(report));
}
