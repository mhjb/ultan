/**
 * KOHA-3: load patrons, loans, and holds onto an already-imported catalogue.
 */
import type { Statement } from "../db/database.ts";
import { type LoadProblem } from "./koha-load.ts";

export type CircPatron = {
  koha_borrowernumber: number;
  card_number: string;
  surname: string;
  first_name: string;
  preferred_name: string;
  category: string;
  email: string;
  phone: string;
  expiry: string;
  staff_note: string;
  restriction_note: string;
  restricted_until: string;
};

export type CircLoan = {
  koha_issue_id: string;
  koha_itemnumber: number;
  koha_borrowernumber: number | null;
  checked_out_at: string;
  due_at: string;
  renewals: number;
  returned_at: string | null;
};

export type CircHold = {
  koha_reserve_id: string;
  koha_biblionumber: number;
  koha_borrowernumber: number | null;
  koha_itemnumber: number | null;
  pickup_branch: string;
  placed_at: string;
  waiting_since: string;
  expires_at: string;
  priority: number;
  status: "queued" | "waiting" | "cancelled";
};

export type CircCategory = {
  categorycode: string;
  description: string;
};

export type CircLoadPlan = {
  patrons: number;
  loans: number;
  holds: number;
  categories: number;
  problems: LoadProblem[];
  statements: Statement[];
};

const SOURCE = "Koha migration";
const ACTOR = "migration";

export function normalizeKohaDate(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return "";
  const iso = trimmed.includes("T") ? trimmed : trimmed.replace(" ", "T");
  if (iso.includes("T")) return iso.endsWith("Z") ? iso : `${iso}Z`;
  const date = trimmed.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return "";
  return `${date}T00:00:00.000Z`;
}

function sortIds(ids: string[]): string[] {
  return [...new Set(ids)].sort((left, right) => left.localeCompare(right, "en", { numeric: true }));
}

function problem(problems: LoadProblem[], check: string, ids: string[]): void {
  if (ids.length > 0) problems.push({ check, ids: sortIds(ids) });
}

export function circLoad(input: {
  patrons: CircPatron[];
  loans: CircLoan[];
  holds: CircHold[];
  categories?: CircCategory[];
  knownItemnumbers: Set<number>;
  knownBiblionumbers: Set<number>;
  now: string;
}): CircLoadPlan {
  const problems: LoadProblem[] = [];
  const needsCatalogueIds = input.loans.length > 0 || input.holds.length > 0;
  if (
    needsCatalogueIds &&
    input.knownItemnumbers.size === 0 &&
    input.knownBiblionumbers.size === 0
  ) {
    problem(problems, "catalogue-ids", ["items.jsonl", "records.jsonl", "or", "--database"]);
    return {
      patrons: input.patrons.length,
      loans: input.loans.length,
      holds: input.holds.length,
      categories: (input.categories ?? []).length,
      problems,
      statements: [],
    };
  }
  const patrons = [...input.patrons].sort((a, b) => a.koha_borrowernumber - b.koha_borrowernumber);
  const loans = [...input.loans].sort((a, b) => a.koha_issue_id.localeCompare(b.koha_issue_id, "en", { numeric: true }));
  const holds = [...input.holds].sort((a, b) => a.koha_reserve_id.localeCompare(b.koha_reserve_id, "en", { numeric: true }));
  const categories = [...(input.categories ?? [])].sort((a, b) => a.categorycode.localeCompare(b.categorycode));

  problem(
    problems,
    "card-missing",
    patrons.filter((row) => !row.card_number.trim()).map((row) => String(row.koha_borrowernumber)),
  );
  problem(
    problems,
    "card-duplicate",
    sortIds(patrons.map((row) => row.card_number).filter((card, index, all) => card && all.indexOf(card) !== index)),
  );
  problem(
    problems,
    "category-missing",
    patrons.filter((row) => !row.category.trim()).map((row) => String(row.koha_borrowernumber)),
  );

  const statements: Statement[] = [];

  for (const row of categories) {
    if (!row.categorycode.trim()) continue;
    statements.push({
      sql: `insert into lookups (kind, code, label, not_for_loan)
        select 'patron_category', ?, ?, 0
        where not exists (select 1 from lookups where kind = 'patron_category' and code = ?)`,
      params: [row.categorycode, row.description || row.categorycode, row.categorycode],
    });
  }

  for (const row of patrons) {
    if (!row.card_number.trim() || !row.category.trim()) continue;
    const expiry = normalizeKohaDate(row.expiry);
    const restrictedUntil = normalizeKohaDate(row.restricted_until);
    statements.push({
      sql: `insert into patrons (
          card_number, surname, first_name, preferred_name, category, email, phone, expiry,
          staff_note, restriction_note, restricted_until, status, koha_borrowernumber
        )
        select ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?
        where not exists (select 1 from patrons where koha_borrowernumber = ?)`,
      params: [
        row.card_number,
        row.surname,
        row.first_name,
        row.preferred_name,
        row.category,
        row.email,
        row.phone,
        expiry || null,
        row.staff_note,
        row.restriction_note,
        restrictedUntil || null,
        row.koha_borrowernumber,
        row.koha_borrowernumber,
      ],
    });
    statements.push({
      sql: `insert into revisions (entity_type, entity_id, action, source, actor, at, note, before, after)
        select 'patrons', cast(p.id as text), 'create', ?, ?, ?, '', '', p.card_number
        from patrons p
        where p.koha_borrowernumber = ?
          and not exists (
            select 1 from revisions v
            where v.entity_type = 'patrons' and v.entity_id = cast(p.id as text) and v.source = ?
          )`,
      params: [SOURCE, ACTOR, input.now, row.koha_borrowernumber, SOURCE],
    });
  }

  const missingItems = new Set<string>();
  const missingBibs = new Set<string>();
  const openLoanItems = new Set<number>();
  const loanItemIds: string[] = [];
  const loanDateIds: string[] = [];
  const holdRecordIds: string[] = [];
  const holdDateIds: string[] = [];

  for (const row of loans) {
    if (!row.koha_itemnumber) {
      loanItemIds.push(row.koha_issue_id);
      continue;
    }
    if (!input.knownItemnumbers.has(row.koha_itemnumber)) {
      missingItems.add(String(row.koha_itemnumber));
      continue;
    }
    const checkedOut = normalizeKohaDate(row.checked_out_at) || normalizeKohaDate(row.due_at);
    const dueAt = normalizeKohaDate(row.due_at);
    if (!checkedOut || !dueAt) {
      loanDateIds.push(row.koha_issue_id);
      continue;
    }
    const returnedAt = row.returned_at ? normalizeKohaDate(row.returned_at) : null;
    if (returnedAt === "" && row.returned_at) {
      loanDateIds.push(row.koha_issue_id);
      continue;
    }
    if (!returnedAt && openLoanItems.has(row.koha_itemnumber)) {
      problem(problems, "open-loan-duplicate", [String(row.koha_itemnumber)]);
      continue;
    }
    if (!returnedAt) openLoanItems.add(row.koha_itemnumber);

    statements.push({
      sql: `insert into loans (item_id, patron_id, checked_out_at, due_at, renewals, returned_at, channel, koha_issue_id)
        select
          (select id from items where koha_itemnumber = ? limit 1),
          case when ? is null then null else (select id from patrons where koha_borrowernumber = ? limit 1) end,
          ?, ?, ?, ?, 'migration', ?
        where exists (select 1 from items where koha_itemnumber = ?)
          and not exists (select 1 from loans where koha_issue_id = ?)
          and (
            ? is not null
            or not exists (
              select 1 from loans l
              where l.item_id = (select id from items where koha_itemnumber = ? limit 1)
                and l.returned_at is null
            )
          )`,
      params: [
        row.koha_itemnumber,
        row.koha_borrowernumber,
        row.koha_borrowernumber,
        checkedOut,
        dueAt,
        row.renewals,
        returnedAt,
        row.koha_issue_id,
        row.koha_itemnumber,
        row.koha_issue_id,
        returnedAt,
        row.koha_itemnumber,
      ],
    });
  }

  problem(problems, "loan-item", loanItemIds);
  problem(problems, "loan-date", loanDateIds);
  problem(problems, "item-missing", [...missingItems]);

  for (const row of holds) {
    if (!row.koha_biblionumber) {
      holdRecordIds.push(row.koha_reserve_id);
      continue;
    }
    if (!input.knownBiblionumbers.has(row.koha_biblionumber)) {
      missingBibs.add(String(row.koha_biblionumber));
      continue;
    }
    const placedAt = normalizeKohaDate(row.placed_at);
    if (!placedAt) {
      holdDateIds.push(row.koha_reserve_id);
      continue;
    }
    const waitingSince = normalizeKohaDate(row.waiting_since) || null;
    const expiresAt = normalizeKohaDate(row.expires_at) || null;
    const branch = row.pickup_branch.trim() || "MAIN";

    statements.push({
      sql: `insert into holds (
          record_id, item_id, patron_id, pickup_branch, placed_at, status, waiting_since, expires_at, priority, koha_reserve_id
        )
        select
          (select id from records where koha_biblionumber = ? limit 1),
          case
            when ? is null then null
            else (select id from items where koha_itemnumber = ? limit 1)
          end,
          case when ? is null then null else (select id from patrons where koha_borrowernumber = ? limit 1) end,
          ?, ?, ?, ?, ?, ?, ?
        where exists (select 1 from records where koha_biblionumber = ?)
          and not exists (select 1 from holds where koha_reserve_id = ?)`,
      params: [
        row.koha_biblionumber,
        row.koha_itemnumber,
        row.koha_itemnumber,
        row.koha_borrowernumber,
        row.koha_borrowernumber,
        branch,
        placedAt,
        row.status,
        waitingSince,
        expiresAt,
        row.priority,
        row.koha_reserve_id,
        row.koha_biblionumber,
        row.koha_reserve_id,
      ],
    });
  }

  problem(problems, "hold-record", holdRecordIds);
  problem(problems, "hold-date", holdDateIds);
  problem(problems, "record-missing", [...missingBibs]);

  return {
    patrons: patrons.length,
    loans: loans.length,
    holds: holds.length,
    categories: categories.length,
    problems,
    statements,
  };
}

export function formatCircLoadPlan(plan: CircLoadPlan): string {
  const lines = [
    `patrons ${plan.patrons}`,
    `loans ${plan.loans}`,
    `holds ${plan.holds}`,
    `categories ${plan.categories}`,
  ];
  for (const row of plan.problems) {
    const ids = row.ids.length > 12 ? `${row.ids.length} ${row.ids.slice(0, 10).join(" ")} …` : row.ids.join(" ");
    lines.push(`problem ${row.check} ${ids}`.trimEnd());
  }
  lines.push(plan.problems.length === 0 ? "ok" : "failed");
  return `${lines.join("\n")}\n`;
}