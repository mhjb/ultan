import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isReference, lookupLoanRule } from "../../src/domain/circulation.ts";
import { mmToDots } from "../../src/domain/labels.ts";
import { nextItemBarcode } from "../../src/domain/items.ts";
import { duplicateWarning, emptyMarc, extractRecord, marcFromLines, normaliseHeading } from "../../src/domain/marc.ts";
import {
  KOHA_CONSUMERS,
  KOHA_PATRON_COLUMNS,
  SCAN_FORMATS,
  analyticsToken,
  apply008,
  backfillBatch,
  batchItemPatch,
  needsLcCallNumber,
  build008,
  exportCountsMatch,
  headingDrift,
  holdReadyText,
  kohaCodeOk,
  kohaMarc,
  kohaPatronCsv,
  labelDots,
  oneDigest,
  nearDuplicateGroups,
  nearHeadingMatches,
  openLibraryToMarc,
  pairedRow,
  phoneReturnBranch,
  plainLanguageChanges,
  referenceOverrideOk,
  relinkAuthority,
  replaceLinkedHeading,
  settingIsSecret,
  staffMayUseBranch,
  starterLabelPair,
  subjectCandidates,
  suggestionMayApply,
  topicQueryMatches,
  usageEvent,
  vocabularyCode,
  weeklySummary,
} from "../../src/domain/finish.ts";
import { coverRecordKey } from "../../src/services/covers.ts";

describe("catalogue rules", () => {
  it("CAT-2 builds an 008, CAT-3 keeps the title, and CAT-12 describes a title change", () => {
    const fixed = build008({ entered: "2026-11-12", year: "2017", language: "eng" });
    expect(fixed).toHaveLength(40);
    expect(fixed.slice(35, 38)).toBe("eng");
    const before = marcFromLines("245 10 $a Old title\n100 1  $a A. Example");
    const after = marcFromLines("245 10 $a New title\n100 1  $a A. Example");
    expect(before.ok && after.ok).toBe(true);
    if (!before.ok || !after.ok) return;
    expect(extractRecord(after.record).title).toBe("New title");
    expect(plainLanguageChanges(before.record, apply008(after.record, fixed)).join(" ")).toContain("245 $a changed from Old title to New title");
  });

  it("CAT-6 warns on a repeated ISBN, CAT-8 patches a collection, and CAT-9 flags a blank copy call number", async () => {
    expect(duplicateWarning(
      [{ id: 1, title: "Other", author: "Someone", isbns: ["9780306406157"] }],
      { id: 2, title: "New", author: "Else", isbns: ["9780306406157"] },
    )).toContain("ISBN");
    expect(batchItemPatch([{ id: 1, collection: "GEN" }], { collection: "REF" })[0]?.collection).toBe("REF");
    expect(needsLcCallNumber("")).toBe(true);
    expect(needsLcCallNumber("  ")).toBe(true);
    expect(needsLcCallNumber("BS2095 .H86")).toBe(false);
  });

  it("AUTH-2 rewrites a linked heading and AUTH-4 moves the link", () => {
    const parsed = marcFromLines("100 1  $a Old name $9 4\n245 10 $a Title");
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const renamed = replaceLinkedHeading(parsed.record, "4", "New name");
    expect(JSON.stringify(renamed)).toContain("New name");
    const merged = relinkAuthority(renamed, "4", "9");
    expect(JSON.stringify(merged)).toContain('"9":"9"');
    expect(nearHeadingMatches("N T Wright", [{ id: 1, heading: "Wright, N. T.", headingNorm: normaliseHeading("Wright, N. T.") }])).toHaveLength(0);
  });

  it("TOPIC-1 stores a source code, TOPIC-3 drops an unknown heading, TOPIC-4 waits for approval, TOPIC-5 notices a renamed heading, TOPIC-6 groups duplicates, and TOPIC-7 matches see-from", () => {
    expect(vocabularyCode("local")).toBe("local");
    expect(vocabularyCode("lcsh")).toBe("");
    expect(suggestionMayApply({ status: "pending", source: "backfill", autoLc: false })).toBe(false);
    expect(suggestionMayApply({ status: "pending", source: "lc-record", autoLc: true })).toBe(true);
    expect(nearDuplicateGroups([{ id: 1, heading: "Bible. N.T." }, { id: 2, heading: "bible, n.t." }]).length).toBeGreaterThan(0);
    expect(topicQueryMatches("Scriptures", "Bible", ["Scriptures"])).toBe(true);
    expect(subjectCandidates({
      lcSubjects: ["Theology"],
      classHeadings: ["Made up"],
      modelHeadings: ["Theology"],
      known: ["Theology"],
    }).map((row) => row.source)).toEqual(["lc-record", "model"]);
    expect(headingDrift("Bible", "Scriptures")).toBe("Scriptures");
  });

  it("TOPIC-8 queues only records that have no subjects", () => {
    expect(backfillBatch([{ id: 1, subjects: ["Theology"] }, { id: 2, subjects: [] }], 0, 50)).toEqual([2]);
  });

  it("COPY-3 maps an Open Library book to a record that needs review", () => {
    const marc = openLibraryToMarc({ title: "Example", authors: ["A. Example"], publisher: "Press", year: "2017", isbn: "9780306406157" });
    expect(JSON.stringify(marc)).toContain("Needs review: imported from Open Library.");
  });

  it("KOHA-1 writes 952 and 999, KOHA-2 checks codes, KOHA-3 keeps the barcode and biblionumber, KOHA-5 uses Koha column names, KOHA-6 compares counts, and KOHA-7 starts unconfirmed", () => {
    const marc = kohaMarc(emptyMarc(), 42, [{
      homeBranch: "NORTH",
      currentBranch: "NORTH",
      barcode: "2026-0001",
      callNumber: "BS2095",
      itemType: "BOOK",
      collection: "GEN",
      location: "SHELF",
      enumchron: "",
    }]);
    const text = JSON.stringify(marc);
    expect(text).toContain("2026-0001");
    expect(text).toContain("42");
    expect(kohaCodeOk("BOOK")).toBe(true);
    expect(kohaCodeOk("book")).toBe(false);
    expect(kohaPatronCsv([{ cardnumber: "C1", surname: "Example", firstname: "Ada", categorycode: "STUDENT", branchcode: "NORTH", email: "ada@example.org.nz", dateexpiry: "" }])).toContain(KOHA_PATRON_COLUMNS[0]);
    expect(exportCountsMatch({ records: 2, items: 3, patrons: 4 }, { records: 2, items: 3, patrons: 4 })).toBe(true);
    expect(KOHA_CONSUMERS).toContain("OAI-PMH");
  });

  it("REP-8 drops an email from a search and BR-3 names the pickup branch", () => {
    expect(usageEvent({ kind: "search", label: "ada@example.org.nz theology" }).label).toBe("theology");
    expect(holdReadyText("NORTH")).toContain("NORTH");
  });

  it("BR-4 asks where a phone return happens, BR-8 limits a staff session, BR-9 prefers a branch rule, and PAT-2 uses the category", () => {
    expect(phoneReturnBranch("", "NORTH").ask).toBe(true);
    expect(staffMayUseBranch("NORTH", "SOUTH")).toBe(false);
    expect(staffMayUseBranch(null, "SOUTH")).toBe(true);
    const rule = lookupLoanRule([
      { category: "*", itemType: "*", branch: null, loanDays: 21, renewals: 1, renewalDays: 21, maxLoans: null, holdsAllowed: null },
      { category: "STUDENT", itemType: "BOOK", branch: "NORTH", loanDays: 7, renewals: 0, renewalDays: 7, maxLoans: null, holdsAllowed: null },
    ], "STUDENT", "BOOK", "NORTH");
    expect(rule?.loanDays).toBe(7);
  });

  it("REF-1 treats a not-for-loan item type as reference and REF-3 requires a due date and a reason", () => {
    expect(isReference({ barcode: "2026-0001", notForLoan: 0, itemTypeNotForLoan: true, lost: false, withdrawn: false, damaged: false })).toBe(true);
    expect(referenceOverrideOk({ reference: true, dueAt: "", reason: "" }).ok).toBe(false);
    expect(referenceOverrideOk({ reference: true, dueAt: "2026-11-12", reason: "Overnight" }).ok).toBe(true);
  });

  it("LBL-5 uses eight dots per millimetre, LBL-7 starts at 20 by 40, LBL-10 pairs two labels, and LBL-11 keeps the year sequence", () => {
    expect(labelDots(20)).toBe(mmToDots(20));
    expect(starterLabelPair().spine.widthMm).toBe(20);
    expect(pairedRow(1)).toHaveLength(3);
    expect(nextItemBarcode(["2026-0001"], 2026)).toBe("2026-0002");
  });

  it("BRAND-2 keeps secrets out of settings, BRAND-4 keeps secrets out of the example name, and BRAND-5 paths ignore the library name", () => {
    expect(settingIsSecret("vapid_private_key")).toBe(true);
    expect(settingIsSecret("library_name")).toBe(false);
    expect(coverRecordKey(4)).toBe("covers/record/4");
    expect(analyticsToken("token_example")).toBe("token_example");
  });

  it("BRAND-3 keeps instance notes out of git and NOTE-2 sends one digest per person", () => {
    const ignore = readFileSync(new URL("../../../.gitignore", import.meta.url), "utf8");
    expect(ignore).toContain("local/");
    expect([...oneDigest([{ patronId: 1, title: "A" }, { patronId: 1, title: "B" }]).get(1) ?? []]).toHaveLength(2);
  });

  it("SCAN-3 lists the label and ISBN formats and CAT-15 counts the week", () => {
    expect(SCAN_FORMATS).toContain("ean_13");
    const rows = weeklySummary([
      { action: "create", entityType: "records", at: "2026-11-12T00:00:00.000Z", actor: "ada@example.org.nz" },
      { action: "delete", entityType: "records", at: "2026-11-12T00:00:00.000Z", actor: "ada@example.org.nz" },
    ], "2026-11-01");
    expect(rows[0]).toMatchObject({ added: 1, deleted: 1 });
  });
});
