import { themeFromSettings, type Theme } from "../domain/theme.ts";
import { templateDefinition, type TemplateKind } from "../domain/email-templates.ts";
import { lcSortKey } from "../domain/call-number.ts";
import type { MarcRecord } from "../domain/marc.ts";
import { authorityLinks, extractRecord, normaliseHeading } from "../domain/marc.ts";
import { normaliseForSearch } from "../domain/text.ts";
import type { Database, SqlParam, Statement } from "./database.ts";

export async function setting(db: Database, key: string): Promise<string | null> {
  const row = await db.get<{ value: string }>("select value from settings where key = ?", [key]);
  return row?.value ?? null;
}

export async function identity(db: Database): Promise<{ name: string; shortName: string; zone: string }> {
  return {
    name: (await setting(db, "library_name")) ?? "Library",
    shortName: (await setting(db, "library_short_name")) ?? "Library",
    zone: (await setting(db, "timezone")) ?? "Pacific/Auckland",
  };
}

/** BRAND-6: Appearance settings, read in one query. */
export async function theme(db: Database): Promise<Theme> {
  const rows = await db.all<{ key: string; value: string }>(
    "select key, value from settings where key in ('theme_colour', 'theme_heading_font', 'theme_body_font', 'theme_header_image')",
  );
  return themeFromSettings(Object.fromEntries(rows.map((row) => [row.key, row.value])));
}

function ftsParams(recordId: number, extracted: ReturnType<typeof extractRecord>): SqlParam[] {
  return [
    recordId,
    normaliseForSearch(extracted.title),
    normaliseForSearch(extracted.isbns.join(" ")),
    normaliseForSearch(extracted.author),
    normaliseForSearch(extracted.subjects.join(" ")),
    normaliseForSearch(extracted.series),
    normaliseForSearch(extracted.callNumber),
    normaliseForSearch(extracted.notes),
  ];
}

const FTS_INSERT = `insert into records_fts (rowid, title, identifiers, author, subject, series, call_number, notes)
  values (?, ?, ?, ?, ?, ?, ?, ?)`;

export function ftsStatements(recordId: number, extracted: ReturnType<typeof extractRecord>, replace: boolean): Statement[] {
  const insert = { sql: FTS_INSERT, params: ftsParams(recordId, extracted) };
  if (!replace) return [insert];
  return [
    { sql: "insert into records_fts (records_fts, rowid) values ('delete', ?)", params: [recordId] },
    insert,
  ];
}

export async function insertRecord(
  db: Database,
  marc: MarcRecord,
  options: { kohaBiblionumber?: number | null; now: string; actor: string; source: string },
): Promise<number> {
  const extracted = extractRecord(marc);
  const result = await db.run(
    `insert into records
      (marc, title, title_sort, author, author_sort, publisher, pub_year, edition, isbns, lccn, lc_class, dewey, subjects, series, notes, search_text, koha_biblionumber, created_at, updated_at)
     values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    recordParams(marc, extracted, options.kohaBiblionumber ?? null, options.now, options.now),
  );
  await db.batch([
    ...ftsStatements(result.lastId, extracted, false),
    revisionStatement("records", String(result.lastId), "create", options.source, options.actor, options.now, "", JSON.stringify(marc)),
  ]);
  await linkAuthorities(db, result.lastId, marc);
  return result.lastId;
}

export async function updateRecord(
  db: Database,
  id: number,
  marc: MarcRecord,
  options: { now: string; actor: string; source: string },
): Promise<void> {
  const existing = await db.get<{ marc: string; koha_biblionumber: number | null; created_at: string }>(
    "select marc, koha_biblionumber, created_at from records where id = ?",
    [id],
  );
  if (!existing) return;
  const extracted = extractRecord(marc);
  const params = recordParams(marc, extracted, existing.koha_biblionumber, existing.created_at, options.now);
  await db.run(
    `update records set
      marc = ?, title = ?, title_sort = ?, author = ?, author_sort = ?, publisher = ?, pub_year = ?, edition = ?,
      isbns = ?, lccn = ?, lc_class = ?, dewey = ?, subjects = ?, series = ?, notes = ?, search_text = ?,
      koha_biblionumber = ?, created_at = ?, updated_at = ?
     where id = ?`,
    [...params, id],
  );
  await db.batch([
    ...ftsStatements(id, extracted, true),
    revisionStatement("records", String(id), "edit", options.source, options.actor, options.now, existing.marc, JSON.stringify(marc)),
  ]);
  await linkAuthorities(db, id, marc);
}

function recordParams(
  marc: MarcRecord,
  extracted: ReturnType<typeof extractRecord>,
  kohaBiblionumber: number | null,
  createdAt: string,
  updatedAt: string,
): SqlParam[] {
  return [
    JSON.stringify(marc),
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
    normaliseForSearch([extracted.title, extracted.author, extracted.subjects.join(" "), extracted.notes, extracted.callNumber].join(" ")),
    kohaBiblionumber,
    createdAt,
    updatedAt,
  ];
}

export async function linkAuthorities(db: Database, recordId: number, marc: MarcRecord): Promise<void> {
  await db.run("delete from record_authorities where record_id = ?", [recordId]);
  for (const link of authorityLinks(marc)) {
    const authority = await db.get<{ id: number }>("select id from authorities where koha_authid = ? or id = ?", [
      Number(link.authorityId) || -1,
      Number(link.authorityId) || -1,
    ]);
    if (!authority) continue;
    await db.run(
      "insert into record_authorities (record_id, authority_id, tag, field_index) values (?, ?, ?, ?)",
      [recordId, authority.id, link.tag, link.fieldIndex],
    );
  }
}

export function revisionStatement(
  entityType: string,
  entityId: string,
  action: string,
  source: string,
  actor: string,
  at: string,
  before: string,
  after: string,
  note = "",
  batchId: string | null = null,
): Statement {
  return {
    sql: `insert into revisions (entity_type, entity_id, action, source, actor, at, note, before, after, batch_id)
          values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    params: [entityType, entityId, action, source, actor, at, note, before, after, batchId],
  };
}

export async function insertItem(
  db: Database,
  input: {
    recordId: number;
    homeBranch: string;
    currentBranch: string;
    barcode: string;
    callNumber: string;
    itemType: string;
    collection?: string;
    location?: string;
    enumchron?: string;
    copyNumber?: string;
    notForLoan?: number;
    publicNote?: string;
    staffNote?: string;
    now: string;
    actor: string;
  },
): Promise<number> {
  const result = await db.run(
    `insert into items
      (record_id, home_branch, current_branch, barcode, call_number, call_number_sort, item_type, collection, location, enumchron, copy_number, not_for_loan, public_note, staff_note, date_acquired)
     values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      input.recordId,
      input.homeBranch,
      input.currentBranch,
      input.barcode,
      input.callNumber,
      lcSortKey(input.callNumber),
      input.itemType,
      input.collection ?? "",
      input.location ?? "",
      input.enumchron ?? "",
      input.copyNumber ?? "",
      input.notForLoan ?? 0,
      input.publicNote ?? "",
      input.staffNote ?? "",
      input.now.slice(0, 10),
    ],
  );
  await db.batch([
    revisionStatement("items", String(result.lastId), "create", "staff edit", input.actor, input.now, "", input.barcode),
  ]);
  return result.lastId;
}

export function normaliseAuthorityHeading(heading: string): string {
  return normaliseHeading(heading);
}

/** NOTE-8: a stored email template, or its built-in default when staff have not edited it. */
export async function loadTemplate(db: Database, kind: TemplateKind): Promise<{ subject: string; body: string; edited: boolean }> {
  const row = await db.get<{ subject: string; body: string }>("select subject, body from notice_templates where kind = ?", [kind]);
  if (row) return { ...row, edited: true };
  const fallback = templateDefinition(kind)!;
  return { subject: fallback.subject, body: fallback.body, edited: false };
}
