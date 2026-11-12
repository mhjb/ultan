import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { formatMarcImport, kohaMarcImport } from "../../src/domain/koha-import.ts";
import { marcXmlCollection, tagOf } from "../../src/domain/marc.ts";
import { transformDirectory } from "../../scripts/migrate.ts";

const collection = `<?xml version="1.0" encoding="UTF-8"?>
<collection xmlns="http://www.loc.gov/MARC21/slim">
  <record>
    <leader>00000nam a2200000 i 4500</leader>
    <controlfield tag="001">10</controlfield>
    <datafield tag="100" ind1="1" ind2=" ">
      <subfield code="a">Example, A.</subfield>
      <subfield code="9">4</subfield>
    </datafield>
    <datafield tag="245" ind1="1" ind2="0">
      <subfield code="a">Example title &amp; more/</subfield>
    </datafield>
    <datafield tag="440" ind1=" " ind2="0">
      <subfield code="a">Example series</subfield>
      <subfield code="9">4</subfield>
    </datafield>
    <datafield tag="952" ind1=" " ind2=" ">
      <subfield code="0">0</subfield>
      <subfield code="1">0</subfield>
      <subfield code="4">0</subfield>
      <subfield code="7">1</subfield>
      <subfield code="8">MAIN</subfield>
      <subfield code="9">8</subfield>
      <subfield code="a">NORTH</subfield>
      <subfield code="b">NORTH</subfield>
      <subfield code="d">2020-01-15</subfield>
      <subfield code="h">v.1</subfield>
      <subfield code="l">3</subfield>
      <subfield code="o">BS1 .E9</subfield>
      <subfield code="p">2026-0001</subfield>
      <subfield code="y">BOOK</subfield>
    </datafield>
    <datafield tag="999" ind1=" " ind2=" ">
      <subfield code="c">10</subfield>
    </datafield>
  </record>
  <record>
    <leader>00000nz  a2200000n  4500</leader>
    <controlfield tag="001">4</controlfield>
    <datafield tag="100" ind1="1" ind2=" ">
      <subfield code="a">Example, A.</subfield>
    </datafield>
    <datafield tag="942" ind1=" " ind2=" ">
      <subfield code="a">PERSO_NAME</subfield>
    </datafield>
  </record>
</collection>`;

describe("KOHA-1 MARCXML import", () => {
  it("reads a collection into a record, a copy, and an authority", () => {
    const imported = kohaMarcImport(marcXmlCollection(collection));
    expect(imported.records).toHaveLength(1);
    expect(imported.records[0]?.kohaBiblionumber).toBe(10);
    expect(imported.records[0]?.extracted.title).toBe("Example title & more");
    expect(imported.records[0]?.authorityIds).toEqual(["4", "4"]);
    expect(imported.records[0]?.marc.fields.some((field) => tagOf(field) === "001")).toBe(true);
    expect(imported.items[0]).toMatchObject({
      kohaItemnumber: 8,
      kohaBiblionumber: 10,
      barcode: "2026-0001",
      homeBranch: "NORTH",
      currentBranch: "NORTH",
      callNumber: "BS1 .E9",
      itemType: "BOOK",
      collection: "MAIN",
      enumchron: "v.1",
      notForLoan: 1,
      dateAcquired: "2020-01-15",
      totalLoans: 3,
    });
    expect(imported.authorities[0]).toMatchObject({
      kohaAuthid: 4,
      type: "PERSO_NAME",
      heading: "Example, A.",
    });
    expect(imported.report.problems).toEqual([]);
    expect(imported.report.orphanAuthorities).toBe(0);
    expect(formatMarcImport(imported.report)).not.toContain("Example");
    expect(formatMarcImport(imported.report)).toContain("records 1\nitems 1\nauthorities 1\n");
  });

  it("reports a copy with no barcode and keeps the Koha authority type from the heading when 942 is absent", () => {
    const xml = `<collection>
      <record>
        <leader>00000nam a2200000 i 4500</leader>
        <datafield tag="245" ind1="0" ind2="0"><subfield code="a">Example title</subfield></datafield>
        <datafield tag="952" ind1=" " ind2=" ">
          <subfield code="9">8</subfield>
          <subfield code="p"></subfield>
          <subfield code="y">BOOK</subfield>
        </datafield>
        <datafield tag="952" ind1=" " ind2=" ">
          <subfield code="p">2026-0001</subfield>
          <subfield code="y">BOOK</subfield>
        </datafield>
        <datafield tag="952" ind1=" " ind2=" ">
          <subfield code="p">2026-0001</subfield>
          <subfield code="y">BOOK</subfield>
        </datafield>
      </record>
      <record>
        <leader>00000nz  a2200000n  4500</leader>
        <controlfield tag="001">4</controlfield>
        <datafield tag="150" ind1=" " ind2=" "><subfield code="a">Example subject</subfield></datafield>
      </record>
    </collection>`;
    const imported = kohaMarcImport(marcXmlCollection(xml));
    expect(imported.records[0]?.kohaBiblionumber).toBeNull();
    expect(imported.items).toHaveLength(3);
    expect(imported.authorities[0]?.type).toBe("TOPIC_TERM");
    const checks = imported.report.problems.map((problem) => problem.check);
    expect(checks).toContain("biblionumber-missing");
    expect(checks).toContain("barcode-missing");
    expect(imported.report.problems.find((problem) => problem.check === "barcode-missing")?.ids).toEqual(["8"]);
    expect(imported.report.problems.find((problem) => problem.check === "barcode-duplicate")?.ids).toEqual(["2026-0001"]);
    expect(formatMarcImport(imported.report)).toContain("failed");
    expect(formatMarcImport(imported.report)).not.toContain("Example title");
  });

  it("writes the collection from a directory and still transforms patron JSON Lines", () => {
    const input = mkdtempSync(join(tmpdir(), "koha-xml-"));
    const output = mkdtempSync(join(tmpdir(), "koha-out-"));
    writeFileSync(join(input, "catalogue.xml"), collection);
    writeFileSync(join(input, "borrowers.jsonl"), `${JSON.stringify({
      borrowernumber: 5,
      cardnumber: "C0005",
      surname: "Example",
      firstname: "Ada",
      categorycode: "STUDENT",
      email: "Ada@example.org.nz",
    })}\n`);
    const report = transformDirectory(input, output);
    expect(report?.records).toBe(1);
    expect(report?.items).toBe(1);
    const record = JSON.parse(readFileSync(join(output, "records.jsonl"), "utf8").trim()) as { koha_biblionumber: number; marc: { fields: Record<string, string>[] } };
    expect(record.koha_biblionumber).toBe(10);
    expect(record.marc.fields.some((field) => field["001"] === "10")).toBe(true);
    const item = JSON.parse(readFileSync(join(output, "items.jsonl"), "utf8").trim()) as { barcode: string; not_for_loan: number };
    expect(item.barcode).toBe("2026-0001");
    expect(item.not_for_loan).toBe(1);
    const patron = JSON.parse(readFileSync(join(output, "patrons.jsonl"), "utf8").trim()) as { card_number: string; email: string };
    expect(patron.card_number).toBe("C0005");
    expect(patron.email).toBe("ada@example.org.nz");
  });
});
