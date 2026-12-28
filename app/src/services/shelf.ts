import type { Database, SqlParam } from "../db/database.ts";

export type ShelfBook = { id: number; title: string; callNumber: string };

/** A run of books in shelf order. `before` and `after` are the copies to carry on from, or null at the end of the shelf. */
export type ShelfRun = { books: ShelfBook[]; before: number | null; after: number | null };

export type Shelf = ShelfRun & { current: number };

/** Books in one run. Several copies or volumes of a title count once, so a few more copies than this are read. */
const RUN = 10;
const COPIES_READ = RUN * 3;

type Copy = { id: number; record_id: number; call_number_sort: string };

const ON_SHELF = "lost = 0 and withdrawn = 0 and call_number_sort != ''";

async function run(db: Database, from: { id: number; call_number_sort: string }, direction: "before" | "after", skip: number) {
  const [compare, order] = direction === "after" ? [">", "asc"] : ["<", "desc"];
  const copies = await db.all<Copy>(
    `select id, record_id, call_number_sort from items
     where ${ON_SHELF} and (call_number_sort, id) ${compare} (?, ?)
     order by call_number_sort ${order}, id ${order} limit ${COPIES_READ}`,
    [from.call_number_sort, from.id],
  );
  const seen = new Set([skip]);
  const kept: Copy[] = [];
  let last: Copy | undefined;
  let stopped = false;
  for (const copy of copies) {
    if (!seen.has(copy.record_id)) {
      if (kept.length === RUN) {
        stopped = true;
        break;
      }
      seen.add(copy.record_id);
      kept.push(copy);
    }
    last = copy;
  }
  const more = stopped || copies.length === COPIES_READ;
  return { copies: direction === "after" ? kept : kept.reverse(), next: more && last ? last.id : null };
}

async function books(db: Database, copies: Copy[]): Promise<ShelfBook[]> {
  if (copies.length === 0) return [];
  const rows = await db.all<ShelfBook & { copy: number }>(
    `select i.id as copy, r.id, r.title, i.call_number as callNumber
     from items i join records r on r.id = i.record_id
     where i.id in (${copies.map(() => "?").join(", ")})`,
    copies.map((copy): SqlParam => copy.id),
  );
  const byCopy = new Map(rows.map((row) => [row.copy, row]));
  return copies.flatMap((copy) => {
    const row = byCopy.get(copy.id);
    return row ? [{ id: row.id, title: row.title, callNumber: row.callNumber }] : [];
  });
}

/** OPAC-14: a record among its neighbours by call number, or null when no copy of it has a call number. */
export async function shelfAround(db: Database, recordId: number): Promise<Shelf | null> {
  // A lost or withdrawn copy still says where the book would stand.
  const here = await db.get<Copy>(
    `select id, record_id, call_number_sort from items where record_id = ? and call_number_sort != ''
     order by (lost != 0 or withdrawn != 0), call_number_sort, id limit 1`,
    [recordId],
  );
  if (!here) return null;
  const before = await run(db, here, "before", recordId);
  const after = await run(db, here, "after", recordId);
  if (before.copies.length + after.copies.length === 0) return null;
  // The same title can stand in two places near by; keep the first so no book shows twice.
  const seen = new Set<number>();
  const copies = [...before.copies, here, ...after.copies].filter((copy) => !seen.has(copy.record_id) && seen.add(copy.record_id));
  return { books: await books(db, copies), current: recordId, before: before.next, after: after.next };
}

/** OPAC-14: the next run of books along the shelf from a copy already shown. */
export async function shelfAlong(db: Database, recordId: number, direction: "before" | "after", copyId: number): Promise<ShelfRun> {
  const from = await db.get<{ id: number; call_number_sort: string }>("select id, call_number_sort from items where id = ?", [copyId]);
  if (!from) return { books: [], before: null, after: null };
  const found = await run(db, from, direction, recordId);
  return { books: await books(db, found.copies), before: null, after: null, [direction]: found.next };
}
