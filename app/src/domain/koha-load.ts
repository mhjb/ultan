/**
 * KOHA-3: load transformed catalogue rows. Patrons, loans, and holds are not touched.
 * Each statement stays under D1's limit. A second run inserts nothing new.
 */

import type { SqlParam, Statement } from "../db/database.ts";
import type { ImportedAuthority, ImportedItem } from "./koha-import.ts";
import { authorityLinks, extractRecord, normaliseHeading, type MarcRecord } from "./marc.ts";
import { normaliseForSearch } from "./text.ts";

export type LoadRecord = {
  kohaBiblionumber: number;
  marc: MarcRecord;
};

export type LoadProblem = { check: string; ids: string[] };

export type LoadPlan = {
  records: number;
  items: number;
  authorities: number;
  links: number;
  branches: number;
  itemTypes: number;
  problems: LoadProblem[];
  statements: Statement[];
};

const STATEMENT_LIMIT = 100_000;
const SOURCE = "Koha migration";
const ACTOR = "migration";

/** REF is the seeded code. REFERENCE is the Koha item type for the same rule. */
export function itemTypeNotForLoan(code: string): number {
  return code === "REF" || code === "REFERENCE" ? 1 : 0;
}

export function sqlLiteral(value: SqlParam): string {
  if (value == null) return "NULL";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("A SQL number must be finite");
    return String(value);
  }
  return `'${value.replaceAll("'", "''")}'`;
}

export function renderSql(statement: Statement): string {
  let index = 0;
  const sql = statement.sql.replaceAll("?", () => {
    const value = statement.params?.[index] ?? null;
    index += 1;
    return sqlLiteral(value);
  });
  if (index !== (statement.params?.length ?? 0)) throw new Error("A SQL statement has the wrong number of parameters");
  return sql;
}

export function renderSqlScript(statements: Statement[]): string {
  return statements.map((statement) => `${renderSql(statement)};`).join("\n");
}

export function chunkStatements(statements: Statement[], size: number): Statement[][] {
  if (size < 1) throw new Error("A batch must contain at least one statement");
  const chunks: Statement[][] = [];
  for (let index = 0; index < statements.length; index += size) chunks.push(statements.slice(index, index + size));
  return chunks;
}

function sortIds(ids: string[]): string[] {
  return [...new Set(ids)].sort((left, right) => left.localeCompare(right, "en", { numeric: true }));
}

function problem(problems: LoadProblem[], check: string, ids: string[]): void {
  if (ids.length > 0) problems.push({ check, ids: sortIds(ids) });
}

function searchText(extracted: ReturnType<typeof extractRecord>): string {
  return normaliseForSearch([extracted.title, extracted.author, extracted.subjects.join(" "), extracted.notes, extracted.callNumber].join(" "));
}

function ftsValues(extracted: ReturnType<typeof extractRecord>): string[] {
  return [
    extracted.title,
    extracted.isbns.join(" "),
    extracted.author,
    extracted.subjects.join(" "),
    extracted.series,
    extracted.callNumber,
    extracted.notes,
  ].map((value) => normaliseForSearch(value));
}

export function catalogueLoad(input: {
  records: LoadRecord[];
  items: ImportedItem[];
  authorities: ImportedAuthority[];
  now: string;
}): LoadPlan {
  const problems: LoadProblem[] = [];
  const records = [...input.records].sort((left, right) => left.kohaBiblionumber - right.kohaBiblionumber);
  const authorities = input.authorities.filter((row): row is ImportedAuthority & { kohaAuthid: number } => row.kohaAuthid != null);
  authorities.sort((left, right) => left.kohaAuthid - right.kohaAuthid);
  const items = [...input.items].sort((left, right) => left.barcode.localeCompare(right.barcode, "en", { numeric: true }));
  const biblionumbers = new Set(records.map((row) => String(row.kohaBiblionumber)));
  const authids = new Set(authorities.map((row) => String(row.kohaAuthid)));

  problem(problems, "authid-missing", input.authorities.filter((row) => row.kohaAuthid == null).map((_, index) => `authority-${index + 1}`));
  problem(problems, "barcode-missing", items.filter((item) => !item.barcode).map((item) => (item.kohaItemnumber == null ? "no-itemnumber" : String(item.kohaItemnumber))));
  const barcodeCounts = new Map<string, number>();
  for (const item of items) {
    if (item.barcode) barcodeCounts.set(item.barcode, (barcodeCounts.get(item.barcode) ?? 0) + 1);
  }
  problem(problems, "barcode-duplicate", [...barcodeCounts.entries()].filter((entry) => entry[1] > 1).map((entry) => entry[0]));
  problem(
    problems,
    "item-without-record",
    items.filter((item) => item.barcode && (item.kohaBiblionumber == null || !biblionumbers.has(String(item.kohaBiblionumber)))).map((item) => item.barcode),
  );

  const statements: Statement[] = [];
  const branches = sortIds(items.flatMap((item) => [item.homeBranch.trim(), item.currentBranch.trim()]).filter(Boolean));
  for (const code of branches) {
    statements.push({
      sql: `insert into branches (code, name) select ?, ? where not exists (select 1 from branches where code = ?)`,
      params: [code, code, code],
    });
  }
  const itemTypes = sortIds(items.map((item) => item.itemType.trim()).filter(Boolean));
  for (const code of itemTypes) {
    statements.push({
      sql: `insert into lookups (kind, code, label, not_for_loan) select 'item_type', ?, ?, ? where not exists (select 1 from lookups where kind = 'item_type' and code = ?)`,
      params: [code, code, itemTypeNotForLoan(code), code],
    });
  }

  for (const authority of authorities) {
    const headingNorm = authority.headingNorm || normaliseHeading(authority.heading);
    statements.push({
      sql: `insert into authorities (type, heading, heading_norm, marc, koha_authid)
        select ?, ?, ?, ?, ? where not exists (select 1 from authorities where koha_authid = ?)`,
      params: [authority.type, authority.heading, headingNorm, JSON.stringify(authority.marc), authority.kohaAuthid, authority.kohaAuthid],
    });
    statements.push({
      sql: `insert into revisions (entity_type, entity_id, action, source, actor, at, note, before, after)
        select 'authorities', a.id, 'create', ?, ?, ?, '', '', a.marc
        from authorities a
        where a.koha_authid = ?
          and not exists (select 1 from revisions v where v.entity_type = 'authorities' and v.entity_id = cast(a.id as text) and v.source = ?)`,
      params: [SOURCE, ACTOR, input.now, authority.kohaAuthid, SOURCE],
    });
  }

  let links = 0;
  const unresolved: string[] = [];
  for (const record of records) {
    const extracted = extractRecord(record.marc);
    const marc = JSON.stringify(record.marc);
    statements.push({
      sql: `insert into records (
          marc, title, title_sort, author, author_sort, publisher, pub_year, edition, isbns, lccn, lc_class, dewey,
          subjects, series, notes, search_text, koha_biblionumber, created_at, updated_at
        )
        select ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
        where not exists (select 1 from records where koha_biblionumber = ?)`,
      params: [
        marc,
        extracted.title,
        extracted.titleSort,
        extracted.author,
        extracted.authorSort,
        extracted.publisher,
        extracted.pubYear,
        extracted.edition,
        JSON.stringify(extracted.isbns),
        extracted.lccn,
        extracted.lcClass,
        extracted.dewey,
        JSON.stringify(extracted.subjects),
        extracted.series,
        extracted.notes,
        searchText(extracted),
        record.kohaBiblionumber,
        input.now,
        input.now,
        record.kohaBiblionumber,
      ],
    });
    statements.push({
      sql: `insert into records_fts (rowid, title, identifiers, author, subject, series, call_number, notes)
        select r.id, ?, ?, ?, ?, ?, ?, ?
        from records r
        where r.koha_biblionumber = ?
          and not exists (select 1 from records_fts f where f.rowid = r.id)`,
      params: [...ftsValues(extracted), record.kohaBiblionumber],
    });
    statements.push({
      sql: `insert into revisions (entity_type, entity_id, action, source, actor, at, note, before, after)
        select 'records', r.id, 'create', ?, ?, ?, '', '', r.marc
        from records r
        where r.koha_biblionumber = ?
          and not exists (select 1 from revisions v where v.entity_type = 'records' and v.entity_id = cast(r.id as text) and v.source = ?)`,
      params: [SOURCE, ACTOR, input.now, record.kohaBiblionumber, SOURCE],
    });
    for (const link of authorityLinks(record.marc)) {
      links += 1;
      if (!authids.has(link.authorityId)) unresolved.push(link.authorityId);
      statements.push({
        sql: `insert into record_authorities (record_id, authority_id, tag, field_index)
          select r.id, a.id, ?, ?
          from records r join authorities a on a.koha_authid = ?
          where r.koha_biblionumber = ?
            and not exists (
              select 1 from record_authorities x
              where x.record_id = r.id and x.tag = ? and x.field_index = ?
            )`,
        params: [link.tag, link.fieldIndex, Number(link.authorityId), record.kohaBiblionumber, link.tag, link.fieldIndex],
      });
    }
  }

  problem(problems, "unresolved-links", unresolved);

  const seenBarcodes = new Set<string>();
  let loadedItems = 0;
  for (const item of items) {
    if (!item.barcode || seenBarcodes.has(item.barcode) || item.kohaBiblionumber == null || !biblionumbers.has(String(item.kohaBiblionumber))) continue;
    seenBarcodes.add(item.barcode);
    loadedItems += 1;
    const acquired = item.dateAcquired.trim() || null;
    statements.push({
      sql: `insert into items (
          record_id, home_branch, current_branch, barcode, call_number, call_number_sort, item_type, collection, location,
          enumchron, copy_number, not_for_loan, lost, withdrawn, damaged, public_note, staff_note, date_acquired, total_loans, koha_itemnumber, labelled_at
        )
        -- LBL-4: copies from Koha already carry labels.
        select r.id, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, coalesce(?, '2000-01-01')
        from records r
        where r.koha_biblionumber = ?
          and not exists (select 1 from items i where i.barcode = ?)`,
      params: [
        item.homeBranch,
        item.currentBranch,
        item.barcode,
        item.callNumber,
        item.callNumberSort,
        item.itemType,
        item.collection,
        item.location,
        item.enumchron,
        item.copyNumber,
        item.notForLoan,
        item.lost,
        item.withdrawn,
        item.damaged,
        item.publicNote,
        item.staffNote,
        acquired,
        item.totalLoans,
        item.kohaItemnumber,
        acquired,
        item.kohaBiblionumber,
        item.barcode,
      ],
    });
    statements.push({
      sql: `insert into revisions (entity_type, entity_id, action, source, actor, at, note, before, after)
        select 'items', i.id, 'create', ?, ?, ?, '', '', i.barcode
        from items i
        where i.barcode = ?
          and not exists (select 1 from revisions v where v.entity_type = 'items' and v.entity_id = cast(i.id as text) and v.source = ?)`,
      params: [SOURCE, ACTOR, input.now, item.barcode, SOURCE],
    });
  }

  const tooLong = statements.flatMap((statement, index) => (renderSql(statement).length > STATEMENT_LIMIT ? [`statement-${index + 1}`] : []));
  problem(problems, "statement-too-long", tooLong);

  return {
    records: records.length,
    items: loadedItems,
    authorities: authorities.length,
    links,
    branches: branches.length,
    itemTypes: itemTypes.length,
    problems,
    statements,
  };
}

/** Counts only. The statement text can carry headings, so it stays out of this report. */
export function formatLoadPlan(plan: LoadPlan): string {
  const lines = [
    `records ${plan.records}`,
    `items ${plan.items}`,
    `authorities ${plan.authorities}`,
    `links ${plan.links}`,
    `branches ${plan.branches}`,
    `item-types ${plan.itemTypes}`,
  ];
  for (const row of plan.problems) lines.push(`problem ${row.check} ${row.ids.join(" ")}`.trimEnd());
  lines.push(plan.problems.length === 0 ? "ok" : "failed");
  return `${lines.join("\n")}\n`;
}
