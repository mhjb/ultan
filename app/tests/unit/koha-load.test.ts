import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { applyMigrationFiles } from "../../src/db/migrate.ts";
import { openSqlite } from "../../src/db/sqlite.ts";
import { catalogueLoad, chunkStatements, formatLoadPlan, itemTypeNotForLoan, renderSql } from "../../src/domain/koha-load.ts";
import type { MarcRecord } from "../../src/domain/marc.ts";
import { readCatalogue } from "../../scripts/load.ts";

const marc: MarcRecord = {
  leader: "00000nam a2200000 i 4500",
  fields: [
    { "100": { ind1: "1", ind2: " ", subfields: [{ a: "Example, A." }, { "9": "4" }] } },
    { "245": { ind1: "1", ind2: "0", subfields: [{ a: "Example title" }] } },
    { "440": { ind1: " ", ind2: "0", subfields: [{ a: "Example series" }, { "9": "4" }] } },
    { "999": { ind1: " ", ind2: " ", subfields: [{ c: "10" }] } },
  ],
};

const authorityMarc: MarcRecord = {
  leader: "00000nz  a2200000n  4500",
  fields: [
    { "001": "4" },
    { "100": { ind1: "1", ind2: " ", subfields: [{ a: "Example, A." }] } },
  ],
};

function plan() {
  return catalogueLoad({
    now: "2026-11-12T00:00:00.000Z",
    records: [{ kohaBiblionumber: 10, marc }],
    authorities: [{ kohaAuthid: 4, type: "PERSO_NAME", heading: "Example, A.", headingNorm: "example a", marc: authorityMarc }],
    items: [{
      kohaItemnumber: 8,
      kohaBiblionumber: 10,
      barcode: "2026-0001",
      homeBranch: "NORTH",
      currentBranch: "NORTH",
      callNumber: "BS1 .E9",
      callNumberSort: "BS 0001",
      itemType: "REFERENCE",
      collection: "MAIN",
      location: "",
      enumchron: "v.1",
      copyNumber: "",
      notForLoan: 0,
      lost: 0,
      withdrawn: 0,
      damaged: 0,
      publicNote: "",
      staffNote: "",
      dateAcquired: "2020-01-15",
      totalLoans: 3,
    }],
  });
}

describe("KOHA-3 catalogue load", () => {
  it("keeps the biblionumber, barcode, and authid, and does not touch patrons", async () => {
    const db = openSqlite();
    await applyMigrationFiles(db, fileURLToPath(new URL("../../migrations", import.meta.url)));
    await db.run("insert into patrons (card_number, category, email) values ('C0005', 'COMMUNITY', 'ada@example.org.nz')");
    const first = plan();
    expect(formatLoadPlan(first)).not.toContain("Example");
    expect(first.problems).toEqual([]);
    await db.batch(first.statements);
    await db.batch(plan().statements);
    const record = await db.get<{ koha_biblionumber: number; title: string }>("select koha_biblionumber, title from records");
    const item = await db.get<{ barcode: string; koha_itemnumber: number; not_for_loan: number; total_loans: number }>(
      "select barcode, koha_itemnumber, not_for_loan, total_loans from items",
    );
    const authority = await db.get<{ koha_authid: number }>("select koha_authid from authorities");
    const links = await db.get<{ count: number }>("select count(*) as count from record_authorities");
    const found = await db.get<{ rowid: number }>("select rowid from records_fts where records_fts match 'example'");
    const reference = await db.get<{ not_for_loan: number }>("select not_for_loan from lookups where kind = 'item_type' and code = 'REFERENCE'");
    const branch = await db.get<{ code: string }>("select code from branches where code = 'NORTH'");
    const patrons = await db.get<{ count: number }>("select count(*) as count from patrons");
    const revisions = await db.get<{ count: number }>("select count(*) as count from revisions where source = 'Koha migration'");
    expect(record).toEqual({ koha_biblionumber: 10, title: "Example title" });
    expect(item).toMatchObject({ barcode: "2026-0001", koha_itemnumber: 8, not_for_loan: 0, total_loans: 3 });
    expect(authority?.koha_authid).toBe(4);
    expect(links?.count).toBe(2);
    expect(found?.rowid).toBeTypeOf("number");
    expect(reference?.not_for_loan).toBe(1);
    expect(branch?.code).toBe("NORTH");
    expect(patrons?.count).toBe(1);
    expect(revisions?.count).toBe(3);
    expect(itemTypeNotForLoan("BOOK")).toBe(0);
  });

  it("quotes text and keeps a semicolon inside the value", () => {
    expect(renderSql({ sql: "select ?", params: ["a'; drop table records; --"] })).toBe("select 'a''; drop table records; --'");
    expect(chunkStatements([1, 2, 3].map((id) => ({ sql: "select ?", params: [id] })), 2)).toHaveLength(2);
  });

  it("reads the catalogue files and ignores a patron file in the same directory", () => {
    const directory = mkdtempSync(join(tmpdir(), "load-"));
    writeFileSync(join(directory, "records.jsonl"), `${JSON.stringify({
      koha_biblionumber: 10,
      title: "Example title",
      marc,
    })}\n`);
    writeFileSync(join(directory, "items.jsonl"), `${JSON.stringify({
      koha_itemnumber: 8,
      koha_biblionumber: 10,
      barcode: "2026-0001",
      home_branch: "NORTH",
      current_branch: "NORTH",
      call_number: "BS1",
      call_number_sort: "BS",
      item_type: "BOOK",
      collection: "",
      location: "",
      enumchron: "",
      copy_number: "",
      not_for_loan: 0,
      lost: 0,
      withdrawn: 0,
      damaged: 0,
      public_note: "",
      staff_note: "",
      date_acquired: "",
      total_loans: 0,
    })}\n`);
    writeFileSync(join(directory, "authorities.jsonl"), `${JSON.stringify({
      koha_authid: 4,
      type: "PERSO_NAME",
      heading: "Example, A.",
      heading_norm: "example a",
      marc: authorityMarc,
    })}\n`);
    writeFileSync(join(directory, "patrons.jsonl"), `${JSON.stringify({ card_number: "C9999", email: "ada@example.org.nz" })}\n`);
    const catalogue = readCatalogue(directory);
    expect(catalogue.records).toHaveLength(1);
    expect(catalogue.items[0]?.barcode).toBe("2026-0001");
    expect(JSON.stringify(catalogue)).not.toContain("C9999");
  });
});
