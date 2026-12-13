import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { Database } from "../../src/db/database.ts";
import { applyMigrationFiles } from "../../src/db/migrate.ts";
import { insertItem, insertRecord } from "../../src/db/queries.ts";
import { openSqlite } from "../../src/db/sqlite.ts";
import { marcFromQuickForm } from "../../src/domain/marc.ts";
import { checkinBarcode, checkoutBarcode, placeHold } from "../../src/services/circulation.ts";

const migrations = fileURLToPath(new URL("../../migrations", import.meta.url));
const now = new Date("2026-11-11T00:00:00.000Z");
const later = (days: number) => new Date(now.getTime() + days * 86_400_000);

async function library(): Promise<Database> {
  const db = openSqlite();
  await applyMigrationFiles(db, migrations);
  const recordId = await insertRecord(db, marcFromQuickForm({
    title: "Example title", author: "A. Example", isbn: "", edition: "", publisher: "", pubYear: "2017",
    extent: "", series: "", note: "", summary: "", subjects: [], lcClass: "BS2095", lcCutter: ".H86", dewey: "",
  }), { now: now.toISOString(), actor: "test", source: "staff edit" });
  for (const barcode of ["2026-0001", "2026-0002"]) {
    await insertItem(db, {
      recordId, homeBranch: "NORTH", currentBranch: "NORTH", barcode, callNumber: "BS2095 .H86 2017",
      itemType: "BOOK", now: now.toISOString(), actor: "test",
    });
  }
  await db.run(
    `insert into patrons (card_number, surname, first_name, category, email, expiry, status) values
     ('C0001', 'Example', 'Ada', 'STUDENT', 'ada@example.org.nz', '2027-01-01', 'active'),
     ('C0002', 'Example', 'Ben', 'STUDENT', 'ben@example.org.nz', '2027-01-01', 'active')`,
  );
  return db;
}

const holdStatus = async (db: Database, id: number) =>
  (await db.get<{ status: string }>("select status from holds where id = ?", [id]))?.status;

describe("CIRC-6 checkout fills the borrower's own hold", () => {
  it("CIRC-6 a borrower who reserves, borrows and returns a book is no longer holding it", async () => {
    const db = await library();
    const placed = await placeHold(db, { recordId: 1, patronId: 1, pickupBranch: "NORTH", actor: "ada", now });
    expect(placed.ok).toBe(true);
    const out = await checkoutBarcode(db, { patronId: 1, barcode: "2026-0001", channel: "desk", actor: "staff", now: later(1) });
    expect(out.ok).toBe(true);
    expect(await holdStatus(db, 1)).toBe("filled");
    const back = await checkinBarcode(db, { barcode: "2026-0001", branch: "NORTH", actor: "staff", now: later(2), channel: "desk" });
    expect(back).toMatchObject({ ok: true, message: "Checked in." });
    expect(back.ok && back.holdFor).toBeUndefined();
    expect(await holdStatus(db, 1)).toBe("filled");
  });

  it("CIRC-6 checking out a copy waiting on the hold shelf fills that hold and the next borrower still gets it", async () => {
    const db = await library();
    await placeHold(db, { recordId: 1, patronId: 1, pickupBranch: "NORTH", actor: "ada", now });
    const shelved = await checkinBarcode(db, { barcode: "2026-0001", branch: "NORTH", actor: "staff", now: later(2), channel: "desk" });
    expect(shelved.ok && shelved.holdFor).toBe("Ada Example");
    const out = await checkoutBarcode(db, { patronId: 1, barcode: "2026-0001", channel: "desk", actor: "staff", now: later(3) });
    expect(out.ok).toBe(true);
    expect(await holdStatus(db, 1)).toBe("filled");
    await placeHold(db, { recordId: 1, patronId: 2, pickupBranch: "NORTH", actor: "ben", now: later(3) });
    // Returning it now sets it aside for the next borrower in the queue.
    const back = await checkinBarcode(db, { barcode: "2026-0001", branch: "NORTH", actor: "staff", now: later(4), channel: "desk" });
    expect(back.ok && back.holdFor).toBe("Ben Example");
  });
});

describe("CIRC-4 check-in never shelves a copy for the borrower returning it", () => {
  it("CIRC-4 skips the returning borrower's own queued hold", async () => {
    const db = await library();
    await db.run(
      "insert into loans (item_id, patron_id, checked_out_at, due_at, channel) values (1, 1, ?, ?, 'desk')",
      [now.toISOString(), later(14).toISOString()],
    );
    await db.run(
      "insert into holds (record_id, patron_id, pickup_branch, placed_at, status, priority) values (1, 1, 'NORTH', ?, 'queued', 0)",
      [later(1).toISOString()],
    );
    const back = await checkinBarcode(db, { barcode: "2026-0001", branch: "NORTH", actor: "staff", now: later(2), channel: "desk" });
    expect(back).toMatchObject({ ok: true, message: "Checked in." });
    expect(await holdStatus(db, 1)).toBe("queued");
  });
});

describe("CIRC-6 migration 0009 closes holds the borrower already borrowed", () => {
  it("CIRC-6 fills stale holds and keeps ones placed after the loan or by someone else", async () => {
    const db = await library();
    await db.run(
      "insert into loans (item_id, patron_id, checked_out_at, due_at, returned_at, channel) values (1, 1, ?, ?, ?, 'desk')",
      [later(1).toISOString(), later(15).toISOString(), later(2).toISOString()],
    );
    await db.run(
      `insert into holds (record_id, patron_id, pickup_branch, placed_at, status, priority, item_id, waiting_since) values
       (1, 1, 'NORTH', ?, 'waiting', 0, 1, ?),
       (1, 2, 'NORTH', ?, 'queued', 0, null, null),
       (1, 1, 'NORTH', ?, 'queued', 0, null, null)`,
      [now.toISOString(), later(2).toISOString(), now.toISOString(), later(3).toISOString()],
    );
    await db.exec(readFileSync(new URL("../../migrations/0009_fill_holds_on_checkout.sql", import.meta.url), "utf8"));
    expect(await holdStatus(db, 1)).toBe("filled");
    await placeHold(db, { recordId: 1, patronId: 2, pickupBranch: "NORTH", actor: "ben", now: later(3) });
    expect(await holdStatus(db, 3)).toBe("queued");
  });
});
