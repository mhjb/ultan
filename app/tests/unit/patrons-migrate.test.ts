import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { googleNameFill, googlePictureUrl, nextCardNumber } from "../../src/domain/patrons.ts";
import { reconcile } from "../../src/domain/reconcile.ts";
import type { KohaExport, LoadedLibrary } from "../../src/domain/reconcile.ts";
import { applyMigrationFiles } from "../../src/db/migrate.ts";
import { openSqlite } from "../../src/db/sqlite.ts";
import { dumpDatabase, ftsPresent, restoreDatabase } from "../../src/jobs/backup.ts";
import { hitsFromMarcXml } from "../../src/services/sru.ts";
import { fetchGooglePicture } from "../../src/services/patron-photo.ts";
import { transformDirectory } from "../../scripts/migrate.ts";

describe("PAT-5 card numbers", () => {
  it("continues the sequence for the configured prefix", () => {
    expect(nextCardNumber(["C0001", "C0009", "X3"], "C")).toBe("C0010");
    expect(nextCardNumber([], "C")).toBe("C0001");
  });
});

describe("ACCT-2 Google name and picture", () => {
  it("fills a blank name and leaves a staff-entered name", () => {
    expect(googleNameFill(
      { surname: "", first_name: "" },
      { givenName: "Ada", familyName: "Example", name: "Ada Example" },
    )).toEqual({ surname: "Example", first_name: "Ada" });
    expect(googleNameFill(
      { surname: "Kept", first_name: "Name" },
      { givenName: "Ada", familyName: "Example", name: "Ada Example" },
    )).toEqual({ surname: "Kept", first_name: "Name" });
    expect(googleNameFill(
      { surname: "", first_name: "" },
      { givenName: "", familyName: "", name: "Ada" },
    )).toEqual({ surname: "Ada", first_name: "" });
  });

  it("accepts a Google image host and refuses any other address", () => {
    expect(googlePictureUrl("https://lh3.googleusercontent.com/a/example")).toBe("https://lh3.googleusercontent.com/a/example");
    expect(googlePictureUrl("http://lh3.googleusercontent.com/a/example")).toBeNull();
    expect(googlePictureUrl("https://example.org.nz/a/example")).toBeNull();
    expect(googlePictureUrl("https://lh3.googleusercontent.com.example.org.nz/a")).toBeNull();
  });

  it("stores a small image and ignores a redirect away from Google", async () => {
    const bytes = Uint8Array.of(1, 2, 3, 4);
    const photo = await fetchGooglePicture("https://lh3.googleusercontent.com/a/example", async () =>
      new Response(bytes, { headers: { "content-type": "image/png" } }),
    );
    expect(photo?.contentType).toBe("image/png");
    expect(photo?.bytes).toEqual(bytes);
    let calls = 0;
    const refused = await fetchGooglePicture("https://lh3.googleusercontent.com/a/example", async () => {
      calls += 1;
      return new Response(null, { status: 302, headers: { location: "https://example.org.nz/secret" } });
    });
    expect(refused).toBeNull();
    expect(calls).toBe(1);
  });
});

function library(overrides: Partial<LoadedLibrary> = {}): LoadedLibrary {
  return {
    patrons: [{ koha_borrowernumber: 5, card_number: "C0005" }],
    items: [{ koha_itemnumber: 8, barcode: "2026-0001" }],
    loans: [{ koha_issue_id: "1", koha_itemnumber: 8, koha_borrowernumber: 5, due_at: "2026-12-01", returned_at: null }],
    holds: [{ koha_reserve_id: "3", koha_biblionumber: 10, priority: 1, open: true }],
    records: [{ koha_biblionumber: 10, title: "Example title", author: "A. Example", authorityIds: ["4"] }],
    authorities: [{ koha_authid: 4 }, { koha_authid: 9 }],
    statistics: [{ at: "2024-05-01" }],
    ...overrides,
  };
}

function source(): KohaExport {
  return {
    borrowers: [{ borrowernumber: 5, cardnumber: "C0005" }],
    items: [{ itemnumber: 8, barcode: "2026-0001" }],
    issues: [{ issue_id: 1, itemnumber: 8, borrowernumber: 5, date_due: "2026-12-01" }],
    oldIssues: [],
    reserves: [{ reserve_id: 3, biblionumber: 10, priority: 1 }],
    oldReserves: [],
    statistics: [{ datetime: "2024-05-01" }],
    records: [{ biblionumber: 10, title: "Example title", author: "A. Example", authorityIds: ["4"] }],
    authorities: [{ authid: 4 }, { authid: 9 }],
  };
}

describe("KOHA reconcile", () => {
  it("passes a matching load and reports an unlinked authority", () => {
    const report = reconcile(source(), library());
    expect(report.ok).toBe(true);
    expect(report.reports.find((row) => row.check === "authorities")?.ids).toEqual(["9"]);
  });

  it("stops on a duplicate barcode", () => {
    const koha = source();
    koha.items.push({ itemnumber: 9, barcode: "2026-0001" });
    const report = reconcile(koha, library());
    expect(report.ok).toBe(false);
    expect(report.problems.find((row) => row.check === "barcodes")?.ids).toContain("2026-0001");
  });

  it("migrate.ts writes patrons, loans and holds from an external directory", () => {
    const input = mkdtempSync(join(tmpdir(), "koha-in-"));
    const output = mkdtempSync(join(tmpdir(), "koha-out-"));
    const files: Record<string, unknown[]> = {
      "borrowers.jsonl": [{ borrowernumber: 5, cardnumber: "C0005", surname: "Example", firstname: "Ada", categorycode: "STUDENT", email: "Ada@example.org.nz" }],
      "items.jsonl": [{ itemnumber: 8, biblionumber: 10, barcode: "2026-0001", homebranch: "NORTH", holdingbranch: "NORTH", itemcallnumber: "BS1", itype: "BOOK" }],
      "issues.jsonl": [{ issue_id: 1, itemnumber: 8, borrowernumber: 5, issuedate: "2026-11-01", date_due: "2026-12-01" }],
      "old_issues.jsonl": [],
      "reserves.jsonl": [{ reserve_id: 3, biblionumber: 10, borrowernumber: 5, reservedate: "2026-11-10", priority: 1 }],
      "old_reserves.jsonl": [],
      "statistics.jsonl": [{ datetime: "2024-05-01" }],
      "auth_header.jsonl": [{ authid: 4 }],
      "records.jsonl": [{ biblionumber: 10, title: "Example title", author: "A. Example", authorityIds: ["4"] }],
    };
    for (const [name, rows] of Object.entries(files)) {
      writeFileSync(join(input, name), rows.map((row) => JSON.stringify(row)).join("\n"));
    }
    transformDirectory(input, output);
    const saved = JSON.parse(readFileSync(join(output, "patrons.jsonl"), "utf8"));
    expect(saved.card_number).toBe("C0005");
    expect(saved.email).toBe("ada@example.org.nz");
  });
});

describe("REP-4 backup", () => {
  it("restores rows onto a database that already has the search index", async () => {
    const db = openSqlite();
    await applyMigrationFiles(db, fileURLToPath(new URL("../../migrations", import.meta.url)));
    await db.run("insert into patrons (card_number, category, email, status) values ('C0008', 'COMMUNITY', 'ada@example.org.nz', 'active')");
    const payload = await dumpDatabase(db);
    await db.run("delete from patrons");
    await restoreDatabase(db, payload);
    const patron = await db.get<{ email: string }>("select email from patrons where card_number = 'C0008'");
    expect(patron?.email).toBe("ada@example.org.nz");
    expect(await ftsPresent(db)).toBe(true);
  });
});

describe("COPY-1 Library of Congress", () => {
  it("reads a MARCXML hit out of an SRU response", () => {
    const xml = `<?xml version="1.0"?>
      <searchRetrieveResponse>
        <records>
          <record><recordData>
            <record xmlns="http://www.loc.gov/MARC21/slim">
              <leader>00000nam a2200000 i 4500</leader>
              <datafield tag="100" ind1="1" ind2=" "><subfield code="a">Example, A.</subfield></datafield>
              <datafield tag="245" ind1="1" ind2="0"><subfield code="a">Example title /</subfield></datafield>
            </record>
          </recordData></record>
        </records>
      </searchRetrieveResponse>`;
    const hits = hitsFromMarcXml(xml);
    expect(hits[0]?.title).toBe("Example title");
    expect(hits[0]?.author).toContain("Example");
  });
});
