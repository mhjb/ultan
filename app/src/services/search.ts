import { itemStatus, type ItemFlags } from "../domain/circulation.ts";
import { yearFrom008, type MarcRecord } from "../domain/marc.ts";
import { correctSpelling, parseQuery } from "../domain/search-query.ts";
import { normaliseForSearch } from "../domain/text.ts";
import type { Database } from "../db/database.ts";

export type SearchHit = {
  id: number;
  title: string;
  author: string;
  pubYear: string;
  callNumber: string;
  itemType?: string;
  availability?: string;
  availabilityKind?: "good" | "warning" | "critical";
  /** ACCT-5: a borrower can place a hold (some copy is lendable and not lost or withdrawn). */
  holdable?: boolean;
};

export type Facet = { name: string; value: string; count: number };

type SearchFilters = {
  branch?: string;
  available?: boolean;
  itemType?: string;
  collection?: string;
  decade?: string;
  lcc?: string;
  sort?: string;
  author?: string;
  subject?: string;
  offset?: number;
  limit?: number;
  /** Set false to skip facet counts (they scan every matching item). */
  facets?: boolean;
  /** OPAC-12: match any of the words instead of all of them. */
  any?: boolean;
};

export type SearchResult = { hits: SearchHit[]; parsed: ReturnType<typeof parseQuery>; facets: Facet[]; total: number };

/** OPAC-12: how a search with no exact match was widened. `query` is set when the spelling was corrected. */
export type Widened = { kind: "spelling" | "any"; query?: string };

/** OPAC-12: a search that, finding nothing, tries close spellings and then any of the words. */
export async function forgivingSearch(db: Database, rawQuery: string, filters: SearchFilters): Promise<SearchResult & { widened?: Widened }> {
  const exact = await searchRecords(db, rawQuery, filters);
  if (exact.total > 0 || exact.parsed.kind !== "match") return exact;
  const query = correctSpelling(rawQuery, await vocabulary(db)) ?? undefined;
  if (query) {
    const respelled = await searchRecords(db, query, filters);
    if (respelled.total > 0) return { ...respelled, widened: { kind: "spelling", query } };
  }
  const some = await searchRecords(db, query ?? rawQuery, { ...filters, any: true });
  return some.total > 0 ? { ...some, widened: { kind: "any", query } } : exact;
}

/** Every word in titles, authors and subjects, with how many records use it. One pass over the records table. */
async function vocabulary(db: Database): Promise<Map<string, number>> {
  const rows = await db.all<{ words: string }>("select title || ' ' || author || ' ' || subjects as words from records");
  const counts = new Map<string, number>();
  for (const row of rows) {
    for (const word of new Set(normaliseForSearch(row.words).match(/\p{L}+/gu))) counts.set(word, (counts.get(word) ?? 0) + 1);
  }
  return counts;
}

export async function searchRecords(db: Database, rawQuery: string, filters: SearchFilters): Promise<SearchResult> {
  const parsed = parseQuery(rawQuery, { any: filters.any });
  const limit = filters.limit ?? 50;
  const offset = filters.offset ?? 0;
  if (parsed.kind === "isbn" || parsed.kind === "barcode") {
    const hit = parsed.kind === "isbn"
      ? await db.get<SearchHit>(
          `select r.id, r.title, r.author, r.pub_year as pubYear,
             coalesce(
               (select call_number from items where record_id = r.id and trim(call_number) != '' order by id limit 1),
               nullif(trim(r.lc_class), ''),
               ''
             ) as callNumber
           from records r
           where r.isbns like ? limit 1`,
          [`%${parsed.value}%`],
        )
      : await db.get<SearchHit>(
          `select r.id, r.title, r.author, r.pub_year as pubYear,
             coalesce(nullif(trim(i.call_number), ''), nullif(trim(r.lc_class), ''), '') as callNumber
           from items i join records r on r.id = i.record_id where i.barcode = ? collate nocase`,
          [parsed.value],
        );
    const hits = hit ? [await withAvailability(db, hit)] : [];
    return { hits, parsed, facets: [], total: hits.length };
  }
  const where: string[] = [];
  const params: (string | number | null)[] = [];
  let from = "records r";
  if (parsed.kind === "match") {
    from = "records_fts join records r on r.id = records_fts.rowid";
    where.push("records_fts match ?");
    params.push(parsed.match);
  }
  if (filters.branch) {
    where.push("exists (select 1 from items i where i.record_id = r.id and (i.current_branch = ? or i.home_branch = ?))");
    params.push(filters.branch, filters.branch);
  }
  if (filters.itemType) {
    where.push("exists (select 1 from items i where i.record_id = r.id and i.item_type = ?)");
    params.push(filters.itemType);
  }
  if (filters.collection) {
    where.push("exists (select 1 from items i where i.record_id = r.id and i.collection = ?)");
    params.push(filters.collection);
  }
  if (filters.decade && /^\d{3}$/.test(filters.decade)) {
    where.push("substr(r.pub_year, 1, 3) = ?");
    params.push(filters.decade);
  }
  if (filters.lcc && /^[A-Za-z]{1,3}$/.test(filters.lcc)) {
    where.push("exists (select 1 from items i where i.record_id = r.id and upper(i.call_number) like ?)");
    params.push(`${filters.lcc.toUpperCase()}%`);
  }
  if (filters.author) {
    where.push("r.author like ?");
    params.push(`%${filters.author}%`);
  }
  if (filters.subject) {
    where.push("r.subjects like ?");
    params.push(`%${filters.subject}%`);
  }
  if (filters.available) {
    where.push(`exists (
      select 1 from items i
      where i.record_id = r.id and i.not_for_loan = 0 and i.lost = 0 and i.withdrawn = 0
        and not exists (select 1 from loans l where l.item_id = i.id and l.returned_at is null)
    )`);
  }
  if (filters.sort === "newest" && parsed.kind === "browse") {
    // LBL-4, OPAC-10: Recently added (browsing newest first with no query) shows only titles with a labelled copy,
    // so a new book appears once its labels are on. A search still finds unlabelled copies.
    where.push("exists (select 1 from items i where i.record_id = r.id and i.labelled_at is not null)");
  }
  const rank = parsed.kind === "match" ? ", bm25(records_fts, 10.0, 8.0, 6.0, 4.0, 3.0, 3.0, 1.0) as rank" : "";
  const order =
    filters.sort === "title"
      ? "r.title_sort"
      : filters.sort === "author"
        ? "r.author_sort"
        : filters.sort === "newest"
          ? "(select max(i.date_acquired) from items i where i.record_id = r.id and i.labelled_at is not null) desc, r.id desc"
          : filters.sort === "call"
            ? "(select min(i.call_number_sort) from items i where i.record_id = r.id)"
            : parsed.kind === "match"
              ? "rank"
              : "r.title_sort";
  const whereSql = where.length ? `where ${where.join(" and ")}` : "";
  const totalRow = await db.get<{ n: number }>(`select count(*) as n from ${from} ${whereSql}`, params);
  // UX-12: prefer a non-empty item call number, else bib lc_class (050 letters).
  const sql = `select r.id, r.title, r.author, r.pub_year as pubYear,
      coalesce(
        (select call_number from items where record_id = r.id and trim(call_number) != '' order by id limit 1),
        nullif(trim(r.lc_class), ''),
        ''
      ) as callNumber
      ${rank}
    from ${from}
    ${whereSql}
    order by ${order}
    limit ? offset ?`;
  const rawHits = await db.all<SearchHit>(sql, [...params, limit, offset]);
  const hits = await Promise.all(rawHits.map((hit) => withAvailability(db, hit)));
  const facets = filters.facets === false || totalRow?.n === 0 ? [] : await facetsFor(db, from, where, params);
  return { hits, parsed, facets, total: totalRow?.n ?? hits.length };
}

async function withAvailability(db: Database, hit: SearchHit): Promise<SearchHit> {
  const items = await db.all<{
    id: number;
    current_branch: string;
    location: string;
    item_type: string;
    not_for_loan: number;
    lost: number;
    withdrawn: number;
    damaged: number;
  }>("select id, current_branch, location, item_type, not_for_loan, lost, withdrawn, damaged from items where record_id = ? order by id", [hit.id]);
  if (items.length === 0) {
    return { ...hit, availability: "No copies", availabilityKind: "warning" };
  }
  const types = [...new Set(items.map((item) => item.item_type))];
  const itemType = types.length === 1 ? types[0] : undefined;
  for (const item of items) {
    const loan = await db.get<{ due_at: string }>(
      "select due_at from loans where item_id = ? and returned_at is null",
      [item.id],
    );
    const waiting = await db.get<{ patron_id: number }>(
      "select patron_id from holds where item_id = ? and status = 'waiting'",
      [item.id],
    );
    const type = await db.get<{ not_for_loan: number }>(
      "select not_for_loan from lookups where kind = 'item_type' and code = ?",
      [item.item_type],
    );
    const status = itemStatus(
      {
        barcode: String(item.id),
        notForLoan: item.not_for_loan,
        itemTypeNotForLoan: (type?.not_for_loan ?? 0) !== 0,
        lost: item.lost !== 0,
        withdrawn: item.withdrawn !== 0,
        damaged: item.damaged !== 0,
      },
      loan ? { dueAt: loan.due_at } : null,
      waiting ? { patronId: waiting.patron_id } : null,
    );
    if (status.name === "available") {
      const branch = await db.get<{ name: string }>("select name from branches where code = ?", [item.current_branch]);
      const where = item.location || branch?.name || item.current_branch;
      return {
        ...hit,
        itemType,
        availability: where ? `Available · ${where}` : "Available",
        availabilityKind: "good" as const,
        holdable: true,
      };
    }
  }
  const first = items[0]!;
  const loan = await db.get<{ due_at: string }>(
    "select due_at from loans where item_id = ? and returned_at is null",
    [first.id],
  );
  const type = await db.get<{ not_for_loan: number }>(
    "select not_for_loan from lookups where kind = 'item_type' and code = ?",
    [first.item_type],
  );
  const status = itemStatus(
    {
      barcode: String(first.id),
      notForLoan: first.not_for_loan,
      itemTypeNotForLoan: (type?.not_for_loan ?? 0) !== 0,
      lost: first.lost !== 0,
      withdrawn: first.withdrawn !== 0,
      damaged: first.damaged !== 0,
    },
    loan ? { dueAt: loan.due_at } : null,
    null,
  );
  if (status.name === "not_for_loan") {
    return { ...hit, itemType, availability: "Reference only · use in the library", availabilityKind: "warning" };
  }
  if (status.name === "on_loan" && status.until) {
    return {
      ...hit,
      itemType,
      availability: `On loan · due ${status.until.slice(0, 10)} · Reserve`,
      availabilityKind: "critical",
      holdable: true,
    };
  }
  return {
    ...hit,
    itemType,
    availability: status.name === "lost" ? "Missing" : status.name.replaceAll("_", " "),
    availabilityKind: "critical",
    holdable: status.name !== "lost" && status.name !== "withdrawn",
  };
}

async function facetsFor(db: Database, from: string, where: string[], params: (string | number | null)[]): Promise<Facet[]> {
  const clause = where.length ? `where ${where.join(" and ")} and r.author != ''` : "where r.author != ''";
  const rows = await db.all<{ value: string; count: number }>(
    `select r.author as value, count(*) as count from ${from} ${clause} group by r.author order by count desc limit 12`,
    params,
  );
  const branchClause = where.length ? `where ${where.join(" and ")}` : "";
  const branches = await db.all<{ value: string; count: number }>(
    `select i.current_branch as value, count(distinct r.id) as count
     from ${from} join items i on i.record_id = r.id
     ${branchClause}
     group by i.current_branch order by count desc limit 8`,
    params,
  );
  const subjectClause = where.length ? `where ${where.join(" and ")}` : "";
  // OPAC-2: headings that differ only by capitals ("Christian Life", "Christian life") are one filter, named by the
  // commoner form: SQLite takes `value` from the row with the max. The subject filter already ignores capitals.
  const subjects = await db.all<{ value: string; count: number }>(
    `select value, max(n) as commonest, sum(n) as count from (
       select j.value as value, count(distinct r.id) as n
       from ${from}, json_each(r.subjects) j
       ${subjectClause}
       group by j.value
     ) group by lower(value) order by count desc limit 8`,
    params,
  );
  const types = await db.all<{ value: string; count: number }>(
    `select i.item_type as value, count(distinct r.id) as count
     from ${from} join items i on i.record_id = r.id
     ${branchClause}
     group by i.item_type order by count desc limit 8`,
    params,
  );
  const collections = await db.all<{ value: string; count: number }>(
    `select i.collection as value, count(distinct r.id) as count
     from ${from} join items i on i.record_id = r.id
     ${branchClause}${branchClause ? " and" : "where"} i.collection != ''
     group by i.collection order by count desc limit 8`,
    params,
  );
  const decades = await db.all<{ value: string; count: number }>(
    `select substr(r.pub_year, 1, 3) || '0s' as value, count(*) as count
     from ${from}
     ${branchClause}${branchClause ? " and" : "where"} length(r.pub_year) >= 4
     group by value order by value desc limit 8`,
    params,
  );
  return [
    ...rows.map((row) => ({ name: "author", value: row.value, count: row.count })),
    ...branches.map((row) => ({ name: "branch", value: row.value, count: row.count })),
    ...subjects.map((row) => ({ name: "subject", value: row.value, count: row.count })),
    ...types.map((row) => ({ name: "item_type", value: row.value, count: row.count })),
    ...collections.map((row) => ({ name: "collection", value: row.value, count: row.count })),
    ...decades.map((row) => ({ name: "decade", value: row.value, count: row.count })),
  ];
}

export type HoldingView = {
  id: number;
  barcode: string;
  callNumber: string;
  collection: string;
  location: string;
  enumchron: string;
  branch: string;
  status: string;
  dueAt: string | null;
};

export async function recordPage(db: Database, id: number) {
  const record = await db.get<{
    id: number;
    marc: string;
    title: string;
    author: string;
    publisher: string;
    pub_year: string;
    edition: string;
    isbns: string;
    subjects: string;
    series: string;
    notes: string;
    lc_class: string;
  }>("select * from records where id = ?", [id]);
  if (!record) return null;
  // OPAC-6: records indexed before the 008 year was read still show it.
  record.pub_year ||= yearFrom008(JSON.parse(record.marc) as MarcRecord);
  const items = await db.all<{
    id: number;
    barcode: string;
    call_number: string;
    collection: string;
    location: string;
    enumchron: string;
    current_branch: string;
    not_for_loan: number;
    lost: number;
    withdrawn: number;
    damaged: number;
    item_type: string;
  }>("select * from items where record_id = ? order by call_number_sort, id", [id]);
  const holdings: HoldingView[] = [];
  for (const item of items) {
    const loan = await db.get<{ due_at: string }>(
      "select due_at from loans where item_id = ? and returned_at is null",
      [item.id],
    );
    const waiting = await db.get<{ patron_id: number }>(
      "select patron_id from holds where item_id = ? and status = 'waiting'",
      [item.id],
    );
    const type = await db.get<{ not_for_loan: number }>(
      "select not_for_loan from lookups where kind = 'item_type' and code = ?",
      [item.item_type],
    );
    const flags: ItemFlags = {
      barcode: item.barcode,
      notForLoan: item.not_for_loan,
      itemTypeNotForLoan: (type?.not_for_loan ?? 0) !== 0,
      lost: item.lost !== 0,
      withdrawn: item.withdrawn !== 0,
      damaged: item.damaged !== 0,
    };
    const status = itemStatus(
      flags,
      loan ? { dueAt: loan.due_at } : null,
      waiting ? { patronId: waiting.patron_id } : null,
    );
    holdings.push({
      id: item.id,
      barcode: item.barcode,
      callNumber: item.call_number,
      collection: item.collection,
      location: item.location,
      enumchron: item.enumchron,
      branch: item.current_branch,
      status: status.name,
      dueAt: status.until ?? null,
    });
  }
  return { record, holdings };
}

/**
 * OPAC-10: titles whose labelled copies arrived most recently, for the home page. Same order as browsing newest
 * first, without the counts and availability lookups that the results list needs.
 */
export async function recentlyAdded(db: Database, limit = 8): Promise<SearchHit[]> {
  // Reads the newest copies through items_newest_labelled; several copies of one title count once.
  const rows = await db.all<SearchHit>(
    `select r.id, r.title, r.author, r.pub_year as pubYear,
            coalesce(
              (select call_number from items where record_id = r.id and trim(call_number) != '' order by id limit 1),
              nullif(trim(r.lc_class), ''),
              ''
            ) as callNumber
     from (
       select record_id, date_acquired from items
       where labelled_at is not null
       order by date_acquired desc, record_id desc limit ?
     ) newest
     join records r on r.id = newest.record_id
     order by newest.date_acquired desc, r.id desc`,
    [limit * 5],
  );
  const seen = new Set<number>();
  return rows.filter((row) => !seen.has(row.id) && seen.add(row.id)).slice(0, limit);
}

/**
 * OPAC-10: titles checked in most recently that are back on the shelf, newest first, one row per record.
 * Reads the newest returns through loans_returned_at, so a home page view stays cheap. No dates or borrowers.
 */
export async function recentlyReturned(db: Database, limit = 8): Promise<SearchHit[]> {
  const rows = await db.all<SearchHit & { returnedAt: string }>(
    `select r.id, r.title, r.author, r.pub_year as pubYear,
            coalesce(nullif(trim(i.call_number), ''), nullif(trim(r.lc_class), ''), '') as callNumber,
            l.returned_at as returnedAt
     from loans l
     join items i on i.id = l.item_id
     join records r on r.id = i.record_id
     where l.returned_at is not null
       and i.lost = 0 and i.withdrawn = 0
       and not exists (select 1 from loans o where o.item_id = i.id and o.returned_at is null)
     order by l.returned_at desc
     limit ?`,
    [limit * 5],
  );
  const seen = new Set<number>();
  const hits: SearchHit[] = [];
  for (const row of rows) {
    if (seen.has(row.id)) continue;
    seen.add(row.id);
    hits.push({ id: row.id, title: row.title, author: row.author, pubYear: row.pubYear, callNumber: row.callNumber });
    if (hits.length === limit) break;
  }
  return hits;
}
