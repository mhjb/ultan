import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { createApp } from "../../src/app.tsx";
import { sha256 } from "../../src/auth/tokens.ts";
import { applyMigrationFiles } from "../../src/db/migrate.ts";
import { insertItem, insertRecord } from "../../src/db/queries.ts";
import { openSqlite } from "../../src/db/sqlite.ts";
import { marcFromQuickForm } from "../../src/domain/marc.ts";
import { checkinBarcode, checkoutBarcode, placeHold } from "../../src/services/circulation.ts";

const migrations = fileURLToPath(new URL("../../migrations", import.meta.url));
const start = new Date("2026-11-11T00:00:00.000Z");
const day = (days: number) => new Date(start.getTime() + days * 86_400_000);
const [ADA, BEN] = [1, 2];

async function library(copies = 1) {
  const db = openSqlite();
  await applyMigrationFiles(db, migrations);
  const recordId = await insertRecord(db, marcFromQuickForm({
    title: "Example title", author: "A. Example", isbn: "", edition: "", publisher: "", pubYear: "2017",
    extent: "", series: "", note: "", summary: "", subjects: [], lcClass: "BS2095", lcCutter: ".H86", dewey: "",
  }), { now: start.toISOString(), actor: "test", source: "staff edit" });
  for (let n = 1; n <= copies; n += 1) {
    await insertItem(db, { recordId, homeBranch: "NORTH", currentBranch: "NORTH", barcode: `2026-000${n}`, callNumber: "BS2095", itemType: "BOOK", now: start.toISOString(), actor: "test" });
  }
  await db.run(
    `insert into patrons (card_number, surname, first_name, category, email, expiry, status) values
     ('C0001', 'Example', 'Ada', 'STUDENT', 'ada@example.org.nz', '2027-01-01', 'active'),
     ('C0002', 'Example', 'Ben', 'STUDENT', 'ben@example.org.nz', '2027-01-01', 'active')`,
  );
  await db.run("update loan_rules set renewals = 1");
  const hold = (patronId: number, at: Date) => placeHold(db, { recordId, patronId, pickupBranch: "NORTH", actor: "test", now: at });
  const lend = (patronId: number, at: Date, more: { barcode?: string; staffOverride?: boolean; channel?: "desk" | "phone" } = {}) =>
    checkoutBarcode(db, { patronId, barcode: "2026-0001", channel: "desk", actor: "staff", now: at, ...more });
  const giveBack = (at: Date) => checkinBarcode(db, { barcode: "2026-0001", branch: "NORTH", actor: "staff", now: at, channel: "desk" });
  const open = () => db.all<{ patron_id: number; renewals: number }>("select patron_id, renewals from loans where returned_at is null");
  const holds = () => db.all<{ patron_id: number; status: string; item_id: number | null }>("select patron_id, status, item_id from holds order by id");
  return { db, hold, lend, giveBack, open, holds };
}

describe("CIRC-3 holds decide who can take a copy", () => {
  it("lends the copy set aside for the first person waiting while others queue behind them", async () => {
    const { hold, lend, giveBack, holds } = await library();
    await hold(ADA, start);
    await hold(BEN, day(1));
    await giveBack(day(2));
    expect(await lend(BEN, day(3))).toMatchObject({ ok: false, code: "RESERVED", needsConfirm: true });
    expect(await lend(ADA, day(3))).toMatchObject({ ok: true });
    expect(await holds()).toMatchObject([{ patron_id: ADA, status: "filled" }, { patron_id: BEN, status: "queued" }]);
  });

  it("lends to the first in the queue straight from the shelf, and asks before someone else jumps it", async () => {
    const { hold, lend } = await library();
    await hold(ADA, start);
    await hold(BEN, day(1));
    expect(await lend(BEN, day(2))).toMatchObject({ ok: false, code: "RESERVED" });
    expect(await lend(ADA, day(2))).toMatchObject({ ok: true });
  });

  it("puts the person waiting back in the queue when their copy is lent anyway", async () => {
    const { hold, lend, giveBack, holds } = await library();
    await hold(ADA, start);
    await giveBack(day(1));
    expect(await lend(BEN, day(2), { staffOverride: true })).toMatchObject({ ok: true });
    expect(await holds()).toMatchObject([{ patron_id: ADA, status: "queued", item_id: null }]);
    expect(await giveBack(day(3))).toMatchObject({ ok: true, holdFor: "Ada Example" });
  });
});

describe("CIRC-3 lending a copy that is still on loan", () => {
  it("asks first, then ends the earlier loan and starts the new one", async () => {
    const { db, lend, open } = await library();
    await lend(ADA, start);
    expect(await lend(BEN, day(1))).toMatchObject({ ok: false, code: "ISSUED_TO_ANOTHER", needsConfirm: true });
    expect(await lend(BEN, day(1), { staffOverride: true })).toMatchObject({ ok: true });
    expect(await open()).toEqual([{ patron_id: BEN, renewals: 0 }]);
    expect(await db.get("select returned_at from loans where patron_id = ?", [ADA])).toEqual({ returned_at: day(1).toISOString() });
  });
});

describe("CIRC-5 scanning a borrower's own copy again", () => {
  it("changes nothing on the same day, then renews up to the limit unless staff allow more", async () => {
    const { db, lend, open } = await library();
    const first = await lend(ADA, start);
    expect(await lend(ADA, start)).toEqual(first);
    expect(await open()).toEqual([{ patron_id: ADA, renewals: 0 }]);
    expect(await lend(ADA, day(3))).toMatchObject({ ok: true });
    expect(await open()).toEqual([{ patron_id: ADA, renewals: 1 }]);
    expect(await lend(ADA, day(5))).toMatchObject({ ok: false, code: "NO_MORE_RENEWALS", needsConfirm: true });
    expect(await lend(ADA, day(5), { staffOverride: true })).toMatchObject({ ok: true });
    expect(await db.get("select count(*) as n from loans")).toEqual({ n: 1 });
  });

  it("renews a borrower who is at the loan limit, but not when someone else is waiting", async () => {
    const { db, hold, lend } = await library();
    await db.run("update loan_rules set max_loans = 1");
    await lend(ADA, start);
    await hold(BEN, day(1));
    expect(await lend(ADA, day(2))).toMatchObject({ ok: false, code: "RESERVED" });
    await db.run("update holds set status = 'cancelled'");
    expect(await lend(ADA, day(2))).toMatchObject({ ok: true });
  });
});

describe("CIRC-3 Lend anyway at the desk", () => {
  it("offers it only for a warning staff can override, and never carries it over to the next book", async () => {
    const { db, lend } = await library(2);
    await lend(ADA, start);
    await db.run("insert into sessions (id_hash, email, patron_id, staff_role, csrf_token, expires_at, created_at) values (?, 'staff@example.org.nz', null, 'staff', 'csrf-test', '2027-01-01T00:00:00.000Z', ?)", [await sha256("staff"), start.toISOString()]);
    const app = createApp(db, { now: () => day(1) });
    const scan = async (barcode: string, htmx: boolean, override = "") => {
      const response = await app.request("http://example.org.nz/staff/checkout", {
        method: "POST",
        headers: { cookie: "session=staff", "content-type": "application/x-www-form-urlencoded", ...(htmx ? { "hx-request": "true" } : {}) },
        body: new URLSearchParams({ csrf: "csrf-test", patron_id: String(BEN), barcode, override }).toString(),
      });
      return response.text();
    };
    expect(await scan("2026-0001", true)).toContain("Lend anyway");
    const page = await scan("2026-0001", false);
    expect(page.match(/name="override"/g)).toHaveLength(1);
    expect(page.match(/Lend anyway/g)).toHaveLength(1);
    expect(await scan("no-such-copy", false)).not.toContain("Lend anyway");
    expect(await scan("2026-0001", true, "1")).toContain("due");
  });
});
