import { describe, expect, it } from "vitest";
import { applyMigrationFiles } from "../../src/db/migrate.ts";
import { openSqlite } from "../../src/db/sqlite.ts";
import { catalogueLoad } from "../../src/domain/koha-load.ts";
import { circLoad, formatCircLoadPlan, normalizeKohaDate } from "../../src/domain/koha-circ-load.ts";
import type { MarcRecord } from "../../src/domain/marc.ts";
import { fileURLToPath } from "node:url";

const marc: MarcRecord = {
  leader: "00000nam a2200000 i 4500",
  fields: [{ "245": { ind1: "1", ind2: "0", subfields: [{ a: "Example title" }] } }],
};

async function seededCatalogue(db: Awaited<ReturnType<typeof openSqlite>>) {
  const plan = catalogueLoad({
    now: "2026-11-12T00:00:00.000Z",
    records: [{ kohaBiblionumber: 10, marc }],
    authorities: [],
    items: [{
      kohaItemnumber: 8,
      kohaBiblionumber: 10,
      barcode: "2026-0001",
      homeBranch: "NORTH",
      currentBranch: "NORTH",
      callNumber: "BS1",
      callNumberSort: "BS 0001",
      itemType: "BOOK",
      collection: "",
      location: "",
      enumchron: "",
      copyNumber: "",
      notForLoan: 0,
      lost: 0,
      withdrawn: 0,
      damaged: 0,
      publicNote: "",
      staffNote: "",
      dateAcquired: "",
      totalLoans: 0,
    }],
  });
  await db.batch(plan.statements);
}

describe("KOHA-3 circulation load", () => {
  it("loads patrons, an open loan, and a queued hold once", async () => {
    const db = openSqlite();
    await applyMigrationFiles(db, fileURLToPath(new URL("../../migrations", import.meta.url)));
    await seededCatalogue(db);
    const plan = circLoad({
      now: "2026-11-20T00:00:00.000Z",
      knownItemnumbers: new Set([8]),
      knownBiblionumbers: new Set([10]),
      categories: [{ categorycode: "STUDENT", description: "Student" }],
      patrons: [{
        koha_borrowernumber: 5,
        card_number: "C0005",
        surname: "Example",
        first_name: "Ada",
        preferred_name: "",
        category: "STUDENT",
        email: "ada@example.org.nz",
        phone: "",
        expiry: "2027-01-01",
        staff_note: "",
        restriction_note: "",
        restricted_until: "",
      }],
      loans: [{
        koha_issue_id: "1",
        koha_itemnumber: 8,
        koha_borrowernumber: 5,
        checked_out_at: "2026-11-01 10:00:00",
        due_at: "2026-12-01",
        renewals: 1,
        returned_at: null,
      }],
      holds: [{
        koha_reserve_id: "3",
        koha_biblionumber: 10,
        koha_borrowernumber: 5,
        koha_itemnumber: null,
        pickup_branch: "NORTH",
        placed_at: "2026-11-10",
        waiting_since: "",
        expires_at: "",
        priority: 1,
        status: "queued",
      }],
    });
    expect(formatCircLoadPlan(plan)).toContain("ok");
    expect(plan.problems).toEqual([]);
    await db.batch(plan.statements);
    await db.batch(plan.statements);
    const patron = await db.get<{ card_number: string; koha_borrowernumber: number }>(
      "select card_number, koha_borrowernumber from patrons where koha_borrowernumber = 5",
    );
    const loan = await db.get<{ koha_issue_id: string; returned_at: string | null }>(
      "select koha_issue_id, returned_at from loans where koha_issue_id = '1'",
    );
    const hold = await db.get<{ status: string; koha_reserve_id: string }>(
      "select status, koha_reserve_id from holds where koha_reserve_id = '3'",
    );
    const category = await db.get<{ code: string }>("select code from lookups where kind = 'patron_category' and code = 'STUDENT'");
    expect(patron).toEqual({ card_number: "C0005", koha_borrowernumber: 5 });
    expect(loan?.koha_issue_id).toBe("1");
    expect(loan?.returned_at).toBeNull();
    expect(hold).toEqual({ status: "queued", koha_reserve_id: "3" });
    expect(category?.code).toBe("STUDENT");
    expect(normalizeKohaDate("2026-11-01 10:00:00")).toBe("2026-11-01T10:00:00Z");
  });

  it("asks for catalogue ids instead of listing every loan", () => {
    const plan = circLoad({
      now: "2026-11-20T00:00:00.000Z",
      knownItemnumbers: new Set(),
      knownBiblionumbers: new Set(),
      patrons: [],
      loans: [{
        koha_issue_id: "1",
        koha_itemnumber: 8,
        koha_borrowernumber: 5,
        checked_out_at: "2026-11-01",
        due_at: "2026-12-01",
        renewals: 0,
        returned_at: null,
      }],
      holds: [],
    });
    expect(plan.problems).toEqual([{ check: "catalogue-ids", ids: ["--database", "items.jsonl", "or", "records.jsonl"] }]);
    expect(plan.statements).toEqual([]);
  });

  it("reports a missing item and duplicate open loans", () => {
    const missing = circLoad({
      now: "2026-11-20T00:00:00.000Z",
      knownItemnumbers: new Set(),
      knownBiblionumbers: new Set([10]),
      patrons: [],
      loans: [{
        koha_issue_id: "1",
        koha_itemnumber: 8,
        koha_borrowernumber: 5,
        checked_out_at: "2026-11-01",
        due_at: "2026-12-01",
        renewals: 0,
        returned_at: null,
      }],
      holds: [],
    });
    expect(missing.problems.find((row) => row.check === "item-missing")?.ids).toEqual(["8"]);

    const duplicate = circLoad({
      now: "2026-11-20T00:00:00.000Z",
      knownItemnumbers: new Set([8]),
      knownBiblionumbers: new Set(),
      patrons: [],
      loans: [
        {
          koha_issue_id: "1",
          koha_itemnumber: 8,
          koha_borrowernumber: 5,
          checked_out_at: "2026-11-01",
          due_at: "2026-12-01",
          renewals: 0,
          returned_at: null,
        },
        {
          koha_issue_id: "2",
          koha_itemnumber: 8,
          koha_borrowernumber: 6,
          checked_out_at: "2026-11-02",
          due_at: "2026-12-02",
          renewals: 0,
          returned_at: null,
        },
      ],
      holds: [],
    });
    expect(duplicate.problems.find((row) => row.check === "open-loan-duplicate")?.ids).toEqual(["8"]);
  });
});