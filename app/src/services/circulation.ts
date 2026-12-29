import { calendarDate } from "../domain/clock.ts";
import {
  decideCheckout,
  decideRenewal,
  isReference,
  itemStatus,
  lookupLoanRule,
  type ItemFlags,
  type LoanRule,
  type PatronFlags,
} from "../domain/circulation.ts";
import { referenceOverrideOk } from "../domain/finish.ts";
import { canPlaceHold, heldForSomeoneElse, nextQueuedHold, queuePosition, type HoldRow, type HoldStatus, type StaffHoldItem } from "../domain/holds.ts";
import type { Database, Statement } from "../db/database.ts";
import { identity } from "../db/queries.ts";

type ItemRow = {
  id: number;
  record_id: number;
  barcode: string;
  not_for_loan: number;
  lost: number;
  withdrawn: number;
  damaged: number;
  item_type: string;
  home_branch: string;
  current_branch: string;
  call_number: string;
  location: string;
  collection: string;
  enumchron: string;
  public_note: string;
};

type PatronRow = {
  id: number;
  card_number: string;
  surname: string;
  first_name: string;
  preferred_name: string;
  category: string;
  email: string;
  phone: string;
  expiry: string | null;
  restriction_note: string;
  restricted_until: string | null;
  status: string;
  phone_circ_enabled: number;
  phone_circ_until: string | null;
};

type RuleRow = LoanRule & { category: string; itemType: string; branch: string | null };

const ITEM_SQL = "select * from items where barcode = ? collate nocase";

export async function loadRules(db: Database): Promise<RuleRow[]> {
  const rows = await db.all<{
    patron_category: string;
    item_type: string;
    branch: string | null;
    loan_days: number;
    renewals: number;
    renewal_days: number;
    max_loans: number | null;
    holds_allowed: number | null;
  }>("select * from loan_rules");
  return rows.map((row) => ({
    category: row.patron_category,
    itemType: row.item_type,
    branch: row.branch,
    loanDays: row.loan_days,
    renewals: row.renewals,
    renewalDays: row.renewal_days,
    maxLoans: row.max_loans,
    holdsAllowed: row.holds_allowed,
  }));
}

async function itemTypeNotForLoan(db: Database, code: string): Promise<boolean> {
  const row = await db.get<{ not_for_loan: number }>(
    "select not_for_loan from lookups where kind = 'item_type' and code = ?",
    [code],
  );
  return (row?.not_for_loan ?? 0) !== 0;
}

function flags(item: ItemRow, typeNotForLoan: boolean): ItemFlags {
  return {
    barcode: item.barcode,
    notForLoan: item.not_for_loan,
    itemTypeNotForLoan: typeNotForLoan,
    lost: item.lost !== 0,
    withdrawn: item.withdrawn !== 0,
    damaged: item.damaged !== 0,
  };
}

function patronFlags(patron: PatronRow): PatronFlags {
  return {
    id: patron.id,
    expiry: patron.expiry,
    restrictionNote: patron.restriction_note,
    restrictedUntil: patron.restricted_until,
    status: patron.status,
  };
}

export async function checkoutBarcode(
  db: Database,
  input: {
    patronId: number;
    barcode: string;
    channel: "desk" | "phone";
    actor: string;
    now: Date;
    staffOverride?: boolean;
    overrideDueAt?: string | null;
    overrideReason?: string | null;
    returnBranch?: string | null;
  },
): Promise<{ ok: true; dueAt: string; holdFilled?: number } | { ok: false; code: string; message: string; needsConfirm?: boolean }> {
  const { zone } = await identity(db);
  const patron = await db.get<PatronRow>("select * from patrons where id = ?", [input.patronId]);
  if (!patron) return { ok: false, code: "UNKNOWN_BARCODE", message: "Borrower not found." };
  if (input.channel === "phone") {
    const today = calendarDate(input.now, zone);
    const allowed = patron.phone_circ_enabled === 1 && (!patron.phone_circ_until || patron.phone_circ_until >= today);
    if (!allowed) return { ok: false, code: "NOT_FOR_LOAN", message: "Phone check-out is not switched on for this borrower." };
  }
  const item = await db.get<ItemRow>(ITEM_SQL, [input.barcode.trim()]);
  const typeNotForLoan = item ? await itemTypeNotForLoan(db, item.item_type) : false;
  const openLoan = item
    ? await db.get<{ id: number; patron_id: number; due_at: string; renewals: number; checked_out_at: string }>(
        "select id, patron_id, due_at, renewals, checked_out_at from loans where item_id = ? and returned_at is null",
        [item.id],
      )
    : undefined;
  const queue = item ? await recordHoldQueue(db, item.record_id) : [];
  // CIRC-13: the borrower's own hold that this checkout fills: the copy waiting for them, else their queued hold on the record.
  const ownHold = item
    ? await db.get<{ id: number }>(
        `select id from holds where patron_id = ? and record_id = ?
           and ((status = 'waiting' and item_id = ?) or status = 'queued')
         order by case status when 'waiting' then 0 else 1 end, placed_at limit 1`,
        [patron.id, item.record_id, item.id],
      )
    : undefined;
  const overdue = await db.get<{ n: number }>(
    "select count(*) as n from loans where patron_id = ? and returned_at is null and due_at < ?",
    [patron.id, input.now.toISOString()],
  );
  const openCount = await db.get<{ n: number }>(
    "select count(*) as n from loans where patron_id = ? and returned_at is null",
    [patron.id],
  );
  const rules = await loadRules(db);
  const rule = item ? lookupLoanRule(rules, patron.category, item.item_type, item.home_branch) : null;
  const closed = new Set((await db.all<{ date: string }>("select date from closed_days")).map((row) => row.date));
  if (item && isReference(flags(item, typeNotForLoan)) && input.staffOverride) {
    const override = referenceOverrideOk({
      reference: true,
      dueAt: input.overrideDueAt ?? "",
      reason: input.overrideReason ?? "",
    });
    if (!override.ok) return { ok: false, code: "NOT_FOR_LOAN", message: override.message };
  }
  const decision = decideCheckout({
    item: item ? flags(item, typeNotForLoan) : null,
    patron: patronFlags(patron),
    openLoan: openLoan ? { patronId: openLoan.patron_id, dueAt: openLoan.due_at, renewals: openLoan.renewals, checkedOutAt: openLoan.checked_out_at } : null,
    heldForOther: item != null && heldForSomeoneElse(queue, { patronId: patron.id, itemId: item.id }),
    overdueCount: overdue?.n ?? 0,
    openLoanCount: openCount?.n ?? 0,
    rule,
    closedDays: closed,
    now: input.now,
    timeZone: zone,
    channel: input.channel,
    staffOverride: input.staffOverride ?? false,
    overrideDueAt: input.overrideDueAt ?? null,
  });
  if (decision.outcome === "confirm") {
    return { ok: false, code: decision.code, message: decision.message, needsConfirm: true };
  }
  if (decision.outcome === "block") return { ok: false, code: decision.code, message: decision.message };
  if (!item) return { ok: false, code: "UNKNOWN_BARCODE", message: "That barcode is not in the catalogue." };

  if (decision.outcome === "already") return { ok: true, dueAt: decision.dueAt };
  const source = input.channel === "phone" ? "patron phone" : "staff";
  if (decision.outcome === "renew") {
    await db.batch([
      { sql: "update loans set due_at = ?, renewals = ? where id = ?", params: [decision.dueAt, decision.renewals, openLoan!.id] },
      audit(input.now, source, input.actor, "renew", item.id, patron.id, { dueAt: decision.dueAt, override: input.staffOverride ?? false }),
    ]);
    return { ok: true, dueAt: decision.dueAt };
  }

  const statements: Statement[] = [];
  if (openLoan) {
    // CIRC-3: staff chose to lend a copy that was never checked in, so the earlier borrower's loan ends here.
    statements.push(
      { sql: "update loans set returned_at = ? where id = ?", params: [input.now.toISOString(), openLoan.id] },
      audit(input.now, source, input.actor, "checkin", item.id, openLoan.patron_id, { lentTo: patron.id }),
    );
  }
  // Someone else's copy lent off the hold shelf: they go back to their place in the queue.
  statements.push({
    sql: "update holds set status = 'queued', item_id = null, waiting_since = null, expires_at = null where item_id = ? and status = 'waiting' and patron_id != ?",
    params: [item.id, patron.id],
  });
  statements.push({
    sql: `insert into loans (item_id, patron_id, checked_out_at, due_at, renewals, channel)
          values (?, ?, ?, ?, 0, ?)`,
    params: [item.id, patron.id, input.now.toISOString(), decision.dueAt, input.channel],
  });
  statements.push({
    sql: "update items set total_loans = total_loans + 1, current_branch = ? where id = ?",
    params: [input.returnBranch || item.current_branch, item.id],
  });
  if (ownHold) {
    statements.push({ sql: "update holds set status = 'filled', item_id = ? where id = ?", params: [item.id, ownHold.id] });
  }
  statements.push(audit(input.now, source, input.actor, "checkout", item.id, patron.id, {
    dueAt: decision.dueAt,
    channel: input.channel,
    override: input.staffOverride ?? false,
    reason: input.overrideReason ?? "",
    ...(ownHold ? { holdFilled: ownHold.id } : {}),
  }));
  await db.batch(statements);
  return { ok: true, dueAt: decision.dueAt, ...(ownHold ? { holdFilled: ownHold.id } : {}) };
}

export async function checkinBarcode(
  db: Database,
  input: { barcode: string; branch: string; actor: string; now: Date; channel: "desk" | "phone" },
): Promise<{ ok: true; holdFor?: string; message: string; barcode: string; borrower?: string } | { ok: false; message: string }> {
  const item = await db.get<ItemRow>(ITEM_SQL, [input.barcode.trim()]);
  if (!item) return { ok: false, message: "That barcode is not in the catalogue." };
  const loaned = await db.get<{ borrower: string | null }>(
    `select trim(coalesce(nullif(p.preferred_name, ''), p.first_name, '') || ' ' || coalesce(p.surname, '')) as borrower
     from loans l left join patrons p on p.id = l.patron_id
     where l.item_id = ? and l.returned_at is null`,
    [item.id],
  );
  const borrower = loaned?.borrower || undefined;
  // CIRC-4: the copy never goes to the hold shelf for the borrower who is returning it.
  const hold = await db.get<{ id: number; patron_id: number; first_name: string; surname: string }>(
    `select h.id, h.patron_id, p.first_name, p.surname
     from holds h join patrons p on p.id = h.patron_id
     where h.record_id = ? and h.status = 'queued'
       and h.patron_id is not (select patron_id from loans where item_id = ? and returned_at is null)
     order by h.placed_at, h.priority, h.id limit 1`,
    [item.record_id, item.id],
  );
  const statements: Statement[] = [
    {
      sql: "update loans set returned_at = ? where item_id = ? and returned_at is null",
      params: [input.now.toISOString(), item.id],
    },
    {
      sql: "update items set current_branch = ?, date_last_seen = ? where id = ?",
      params: [input.branch, input.now.toISOString(), item.id],
    },
    audit(input.now, input.channel === "phone" ? "patron phone" : "staff", input.actor, "checkin", item.id, null, {
      branch: input.branch,
    }),
  ];
  if (hold) {
    const expires = new Date(input.now.getTime() + 7 * 86_400_000);
    statements.push({
      sql: "update holds set status = 'waiting', item_id = ?, waiting_since = ?, expires_at = ? where id = ?",
      params: [item.id, input.now.toISOString(), expires.toISOString(), hold.id],
    });
  }
  await db.batch(statements);
  if (hold) {
    return { ok: true, holdFor: `${hold.first_name} ${hold.surname}`.trim(), message: "Leave this on the holds shelf.", barcode: item.barcode, borrower };
  }
  return { ok: true, message: "Checked in.", barcode: item.barcode, borrower };
}

export type OutLoan = { barcode: string; title: string; borrower: string; dueDate: string; overdue: boolean };

/** CIRC-12: every open loan, overdue first, so staff can return items with one click. */
export async function openLoansForCheckin(
  db: Database,
  now: Date,
  limit = 500,
): Promise<{ rows: OutLoan[]; total: number }> {
  const { zone } = await identity(db);
  const nowIso = now.toISOString();
  const rows = await db.all<{ barcode: string; title: string; borrower: string | null; due_at: string }>(
    `select i.barcode, r.title,
            trim(coalesce(nullif(p.preferred_name, ''), p.first_name, '') || ' ' || coalesce(p.surname, '')) as borrower,
            l.due_at
     from loans l
     join items i on i.id = l.item_id
     join records r on r.id = i.record_id
     left join patrons p on p.id = l.patron_id
     where l.returned_at is null
     order by (l.due_at < ?) desc, l.due_at, r.title
     limit ?`,
    [nowIso, limit],
  );
  const count = await db.get<{ n: number }>("select count(*) as n from loans where returned_at is null");
  return {
    total: count?.n ?? rows.length,
    rows: rows.map((row) => ({
      barcode: row.barcode,
      title: row.title,
      borrower: row.borrower ?? "",
      dueDate: calendarDate(new Date(row.due_at), zone),
      overdue: row.due_at < nowIso,
    })),
  };
}

export async function renewLoan(
  db: Database,
  input: { loanId: number; actor: string; now: Date; patronId?: number },
): Promise<{ ok: true; dueAt: string } | { ok: false; code: string; message: string }> {
  const loan = await db.get<{
    id: number;
    item_id: number;
    patron_id: number;
    due_at: string;
    renewals: number;
    record_id: number;
    item_type: string;
    home_branch: string;
    category: string;
  }>(
    `select l.id, l.item_id, l.patron_id, l.due_at, l.renewals, i.record_id, i.item_type, i.home_branch, p.category
     from loans l
     join items i on i.id = l.item_id
     join patrons p on p.id = l.patron_id
     where l.id = ? and l.returned_at is null`,
    [input.loanId],
  );
  if (!loan) return { ok: false, code: "NO_MORE_RENEWALS", message: "That loan is already closed." };
  if (input.patronId != null && input.patronId !== loan.patron_id) {
    return { ok: false, code: "RESERVED", message: "That loan belongs to someone else." };
  }
  const otherHold = await db.get<{ id: number }>(
    "select id from holds where record_id = ? and status in ('queued', 'waiting') and patron_id != ?",
    [loan.record_id, loan.patron_id],
  );
  const rules = await loadRules(db);
  const rule = lookupLoanRule(rules, loan.category, loan.item_type, loan.home_branch);
  if (!rule) return { ok: false, code: "NO_MORE_RENEWALS", message: "No loan rule matches." };
  const { zone } = await identity(db);
  const closed = new Set((await db.all<{ date: string }>("select date from closed_days")).map((row) => row.date));
  const decision = decideRenewal({
    openLoan: { renewals: loan.renewals },
    rule,
    heldForOther: Boolean(otherHold),
    closedDays: closed,
    now: input.now,
    timeZone: zone,
  });
  if (decision.outcome === "block") return { ok: false, code: decision.code, message: decision.message };
  await db.batch([
    {
      sql: "update loans set due_at = ?, renewals = ? where id = ?",
      params: [decision.dueAt, decision.renewals, loan.id],
    },
    audit(input.now, input.patronId != null ? "patron" : "staff", input.actor, "renew", loan.item_id, loan.patron_id, {
      dueAt: decision.dueAt,
    }),
  ]);
  return { ok: true, dueAt: decision.dueAt };
}

export async function placeHold(
  db: Database,
  input: { recordId: number; patronId: number; pickupBranch: string; actor: string; now: Date },
): Promise<{ ok: true; position: number } | { ok: false; message: string }> {
  const copies = await db.all<{ not_for_loan: number; item_type: string; withdrawn: number; lost: number }>(
    "select not_for_loan, item_type, withdrawn, lost from items where record_id = ?",
    [input.recordId],
  );
  const enriched = [];
  for (const copy of copies) {
    enriched.push({
      notForLoan: copy.not_for_loan,
      itemTypeNotForLoan: await itemTypeNotForLoan(db, copy.item_type),
      withdrawn: copy.withdrawn !== 0,
      lost: copy.lost !== 0,
    });
  }
  const patron = await db.get<{ category: string }>("select category from patrons where id = ?", [input.patronId]);
  const rules = await loadRules(db);
  const rule = lookupLoanRule(rules, patron?.category ?? "*", copies[0]?.item_type ?? "*", input.pickupBranch);
  const existing = await db.get<{ n: number }>(
    "select count(*) as n from holds where patron_id = ? and status in ('queued', 'waiting')",
    [input.patronId],
  );
  const mine = await db.get<{ n: number }>(
    "select count(*) as n from holds where patron_id = ? and record_id = ? and status in ('queued', 'waiting')",
    [input.patronId, input.recordId],
  );
  const allowed = canPlaceHold({
    copies: enriched,
    existingHoldCount: existing?.n ?? 0,
    holdsAllowed: rule?.holdsAllowed ?? null,
    alreadyHolding: (mine?.n ?? 0) > 0,
  });
  if (!allowed.ok) return allowed;
  const inserted = await db.run(
    `insert into holds (record_id, patron_id, pickup_branch, placed_at, status, priority)
     values (?, ?, ?, ?, 'queued', 0)`,
    [input.recordId, input.patronId, input.pickupBranch, input.now.toISOString()],
  );
  await db.batch([
    audit(input.now, "patron", input.actor, "hold", null, input.patronId, { recordId: input.recordId }),
  ]);
  const holds = await db.all<HoldRow>(
    `select id, record_id as recordId, patron_id as patronId, status, placed_at as placedAt, priority
     from holds where record_id = ?`,
    [input.recordId],
  );
  return { ok: true, position: queuePosition(holds, inserted.lastId) ?? 1 };
}

export async function recordHoldQueue(db: Database, recordId: number): Promise<HoldRow[]> {
  return db.all<HoldRow>(
    `select id, record_id as recordId, patron_id as patronId, item_id as itemId, status, placed_at as placedAt, priority
     from holds where record_id = ?`,
    [recordId],
  );
}

export async function cancelHold(
  db: Database,
  input: { holdId: number; patronId: number; actor: string; now: Date },
): Promise<boolean> {
  const hold = await db.get<{ id: number }>(
    "select id from holds where id = ? and patron_id = ? and status in ('queued', 'waiting')",
    [input.holdId, input.patronId],
  );
  if (!hold) return false;
  await db.batch([
    { sql: "update holds set status = 'cancelled' where id = ?", params: [hold.id] },
    audit(input.now, "patron", input.actor, "hold-cancel", null, input.patronId, { holdId: hold.id }),
  ]);
  return true;
}

export async function staffCancelHold(
  db: Database,
  input: { holdId: number; actor: string; now: Date },
): Promise<boolean> {
  const hold = await db.get<{ id: number; patron_id: number; record_id: number }>(
    "select id, patron_id, record_id from holds where id = ? and status in ('queued', 'waiting')",
    [input.holdId],
  );
  if (!hold) return false;
  await db.batch([
    { sql: "update holds set status = 'cancelled' where id = ?", params: [hold.id] },
    audit(input.now, "staff", input.actor, "hold-cancel", null, hold.patron_id, {
      holdId: hold.id,
      recordId: hold.record_id,
    }),
  ]);
  return true;
}

export async function staffHoldsReport(
  db: Database,
  options?: { branch?: string },
): Promise<StaffHoldItem[]> {
  const branchFilter = options?.branch ? " and h.pickup_branch = ?" : "";
  const params = options?.branch ? [options.branch] : [];

  const rawHolds = await db.all<{
    hold_id: number;
    record_id: number;
    item_id: number | null;
    patron_id: number;
    pickup_branch: string;
    placed_at: string;
    status: HoldStatus;
    waiting_since: string | null;
    expires_at: string | null;
    priority: number;
    title: string;
    author: string;
    patron_card: string;
    patron_first_name: string;
    patron_surname: string;
    patron_phone: string;
    patron_email: string;
  }>(
    `select
       h.id as hold_id,
       h.record_id,
       h.item_id,
       h.patron_id,
       h.pickup_branch,
       h.placed_at,
       h.status,
       h.waiting_since,
       h.expires_at,
       h.priority,
       r.title,
       r.author,
       p.card_number as patron_card,
       p.first_name as patron_first_name,
       p.surname as patron_surname,
       p.phone as patron_phone,
       p.email as patron_email
     from holds h
     join records r on r.id = h.record_id
     join patrons p on p.id = h.patron_id
     where h.status in ('queued', 'waiting')${branchFilter}
     order by h.placed_at`,
    params,
  );

  if (rawHolds.length === 0) return [];

  const recordIds = Array.from(new Set(rawHolds.map((h) => h.record_id)));

  const recordItems = await db.all<{
    id: number;
    record_id: number;
    barcode: string;
    call_number: string;
    location: string;
    collection: string;
    home_branch: string;
    current_branch: string;
    not_for_loan: number;
    lost: number;
    withdrawn: number;
  }>(
    `select id, record_id, barcode, call_number, location, collection, home_branch, current_branch, not_for_loan, lost, withdrawn
     from items where record_id in (${recordIds.map(() => "?").join(",")})`,
    recordIds,
  );

  const allItemIds = recordItems.map((i) => i.id);

  const openLoans =
    allItemIds.length > 0
      ? await db.all<{ item_id: number; due_at: string }>(
          `select item_id, due_at from loans where item_id in (${allItemIds.map(() => "?").join(",")}) and returned_at is null`,
          allItemIds,
        )
      : [];

  const openLoanMap = new Map<number, string>();
  for (const loan of openLoans) {
    openLoanMap.set(loan.item_id, loan.due_at);
  }

  const waitingHolds =
    allItemIds.length > 0
      ? await db.all<{ id: number; item_id: number }>(
          `select id, item_id from holds where item_id in (${allItemIds.map(() => "?").join(",")}) and status = 'waiting'`,
          allItemIds,
        )
      : [];

  const waitingItemMap = new Map<number, number>();
  for (const wh of waitingHolds) {
    waitingItemMap.set(wh.item_id, wh.id);
  }

  const itemsByRecord = new Map<number, typeof recordItems>();
  for (const item of recordItems) {
    const list = itemsByRecord.get(item.record_id) ?? [];
    list.push(item);
    itemsByRecord.set(item.record_id, list);
  }

  const queuedByRecord = new Map<number, typeof rawHolds>();
  for (const h of rawHolds) {
    if (h.status === "queued") {
      const list = queuedByRecord.get(h.record_id) ?? [];
      list.push(h);
      queuedByRecord.set(h.record_id, list);
    }
  }

  const assignedAvailableItems = new Set<number>();
  const results: StaffHoldItem[] = [];

  for (const h of rawHolds) {
    const patronName =
      `${h.patron_surname}, ${h.patron_first_name}`.replace(/^,\s*|,\s*$/g, "").trim() || h.patron_card;
    const recItems = itemsByRecord.get(h.record_id) ?? [];

    if (h.status === "waiting") {
      const item = recItems.find((i) => i.id === h.item_id);
      results.push({
        holdId: h.hold_id,
        recordId: h.record_id,
        patronId: h.patron_id,
        patronCard: h.patron_card,
        patronName,
        patronPhone: h.patron_phone || undefined,
        patronEmail: h.patron_email || undefined,
        title: h.title,
        author: h.author,
        status: h.status,
        pickupBranch: h.pickup_branch,
        placedAt: h.placed_at,
        waitingSince: h.waiting_since,
        expiresAt: h.expires_at,
        priority: h.priority,
        itemId: h.item_id,
        barcode: item?.barcode,
        callNumber: item?.call_number,
        location: item?.location,
        collection: item?.collection,
        availableOnShelf: true,
      });
      continue;
    }

    const queuedList = queuedByRecord.get(h.record_id) ?? [];
    queuedList.sort(
      (a, b) => a.placed_at.localeCompare(b.placed_at) || a.priority - b.priority || a.hold_id - b.hold_id,
    );
    const pos = queuedList.findIndex((q) => q.hold_id === h.hold_id) + 1;

    const borrowableItems = recItems.filter(
      (i) => i.not_for_loan === 0 && i.lost === 0 && i.withdrawn === 0,
    );

    const availableItem = borrowableItems.find(
      (i) => !openLoanMap.has(i.id) && !waitingItemMap.has(i.id) && !assignedAvailableItems.has(i.id),
    );

    let earliestDue: string | null = null;
    if (!availableItem) {
      const dues = borrowableItems
        .map((i) => openLoanMap.get(i.id))
        .filter((d): d is string => d != null)
        .sort();
      if (dues.length > 0) {
        earliestDue = dues[0];
      }
    } else {
      assignedAvailableItems.add(availableItem.id);
    }

    const callNumber = availableItem?.call_number || recItems[0]?.call_number || "";
    const barcode = availableItem?.barcode || "";
    const location = availableItem?.location || recItems[0]?.location || "";
    const collection = availableItem?.collection || recItems[0]?.collection || "";

    results.push({
      holdId: h.hold_id,
      recordId: h.record_id,
      patronId: h.patron_id,
      patronCard: h.patron_card,
      patronName,
      patronPhone: h.patron_phone || undefined,
      patronEmail: h.patron_email || undefined,
      title: h.title,
      author: h.author,
      status: h.status,
      pickupBranch: h.pickup_branch,
      placedAt: h.placed_at,
      priority: h.priority,
      itemId: availableItem?.id ?? null,
      barcode,
      callNumber,
      location,
      collection,
      queuePosition: pos > 0 ? pos : null,
      totalInQueue: queuedList.length,
      earliestDue,
      availableOnShelf: Boolean(availableItem),
    });
  }

  return results;
}

export async function setItemLost(
  db: Database,
  input: { barcode: string; lost: boolean; actor: string; now: Date },
): Promise<{ ok: true } | { ok: false; message: string }> {
  const item = await db.get<{ id: number }>("select id from items where barcode = ? collate nocase", [input.barcode]);
  if (!item) return { ok: false, message: "That barcode is not in the catalogue." };
  const statements: Statement[] = [
    { sql: "update items set lost = ? where id = ?", params: [input.lost ? 1 : 0, item.id] },
  ];
  if (input.lost) {
    statements.push({
      sql: "update loans set returned_at = ? where item_id = ? and returned_at is null",
      params: [input.now.toISOString(), item.id],
    });
  }
  statements.push(audit(input.now, "staff", input.actor, input.lost ? "lost" : "found", item.id, null, {}));
  await db.batch(statements);
  return { ok: true };
}

export { isReference, itemStatus, nextQueuedHold };

function audit(
  now: Date,
  actorType: string,
  actorId: string,
  action: string,
  itemId: number | null,
  patronId: number | null,
  details: Record<string, unknown>,
): Statement {
  return {
    sql: `insert into audit_log (at, actor_type, actor_id, action, item_id, patron_id, details)
          values (?, ?, ?, ?, ?, ?, ?)`,
    params: [now.toISOString(), actorType, actorId, action, itemId, patronId, JSON.stringify(details)],
  };
}
