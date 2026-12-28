import { describe, expect, it } from "vitest";
import { canPlaceHold, holdsToCsv, organizeStaffHolds, type StaffHoldItem } from "../../src/domain/holds.ts";
import { lcShapeWarning, lcSortKey, spineLines } from "../../src/domain/call-number.ts";
import { apa7, bibtex, chicago, citationDownloadFilename, ris } from "../../src/domain/citations.ts";
import { calendarDate, dueInstant, shouldRunDailyJob } from "../../src/domain/clock.ts";
import { decideCheckout, decideRenewal, itemStatus, type CheckoutInput } from "../../src/domain/circulation.ts";
import { loanIdsToAnonymise, registrationIsApproved } from "../../src/domain/patrons.ts";
import { isbn10To13, isbn13To10, isIsbn } from "../../src/domain/isbn.ts";
import { labelRow, labelRows, labelsFor, ownershipTemplate, resolveTemplate, rowWidthMm, spineTemplate, toLabelHtml, toZpl } from "../../src/domain/labels.ts";
import { nextItemBarcode } from "../../src/domain/items.ts";
import { extractRecord, linkExactHeadings, marcFromLines, marcFromQuickForm, normaliseHeading, overlayMarc } from "../../src/domain/marc.ts";
import { noticeForLoan, renderNotice } from "../../src/domain/notices.ts";
import { correctSpelling, parseQuery, wordForms } from "../../src/domain/search-query.ts";
import { normaliseForSearch } from "../../src/domain/text.ts";
import { libraryName, withLibraryIdentity } from "../../src/lib/brand.ts";

const zone = "Pacific/Auckland";

function checkout(over: Partial<CheckoutInput> = {}): CheckoutInput {
  return {
    item: { barcode: "2026-0001", notForLoan: 0, itemTypeNotForLoan: false, lost: false, withdrawn: false, damaged: false },
    patron: { id: 1, expiry: "2027-01-01", restrictionNote: "", restrictedUntil: null, status: "active" },
    openLoan: null,
    heldForOther: false,
    overdueCount: 0,
    openLoanCount: 0,
    rule: { loanDays: 14, renewals: 2, renewalDays: 14, maxLoans: 10, holdsAllowed: 4 },
    closedDays: new Set<string>(),
    now: new Date("2026-11-11T00:00:00.000Z"),
    timeZone: zone,
    channel: "desk",
    staffOverride: false,
    overrideDueAt: null,
    ...over,
  };
}

describe("search and classification", () => {
  it("OPAC-1 normaliseForSearch folds Küng, ß and ł", () => {
    expect(normaliseForSearch("Küng")).toBe("kung");
    expect(normaliseForSearch("Straße")).toBe("strasse");
    expect(normaliseForSearch("Łódź")).toBe("lodz");
  });

  it("OPAC-1 parseQuery keeps phrases and prefixes the last word", () => {
    expect(parseQuery('ti:"sermon on the mount" theolog')).toEqual({
      kind: "match",
      match: 'title : "sermon on the mount" theolog*',
    });
  });

  it("OPAC-12 searches singular and plural forms together, but not inside phrases or call numbers", () => {
    expect(parseQuery("theologies hope")).toEqual({ kind: "match", match: "(theologies OR theology) AND hope*" });
    expect(parseQuery("au:barth churches")).toEqual({ kind: "match", match: "author : (barth OR barths) AND (churches* OR church* OR churche*)" });
    expect(parseQuery('"church fathers"')).toEqual({ kind: "match", match: '"church fathers"' });
    expect(parseQuery("cn:bx1234")).toEqual({ kind: "match", match: "call_number : bx1234*" });
    expect(wordForms("jesus")).toEqual(["jesus"]);
    expect(parseQuery("the cost of grace", { any: true })).toEqual({ kind: "match", match: "(cost OR costs) OR grace*" });
  });

  it("OPAC-12 corrects words the catalogue lacks to the closest it has", () => {
    const words = new Map([["bonhoeffer", 9], ["discipleship", 5], ["grace", 7], ["grade", 1], ["theology", 40]]);
    expect(correctSpelling("bonhoeffer discipelship", words)).toBe("bonhoeffer discipleship");
    expect(correctSpelling("au:Bonhoffer", words)).toBe("au:bonhoeffer");
    expect(correctSpelling("grare", words)).toBe("grace");
    expect(correctSpelling("theolog", words)).toBeNull();
    expect(correctSpelling("zzzzzz", words)).toBeNull();
  });

  it("OPAC-1 a bare ISBN jumps to the record", () => {
    expect(parseQuery("9780306406157").kind).toBe("isbn");
  });

  it("CAT-10 warns when a call number has no cutter", () => {
    expect(lcShapeWarning("BS2095")).toMatch(/cutter/);
    expect(lcShapeWarning("BS2095 .H86 2017")).toBeNull();
  });

  it("LBL-1 splits BS2095 .H86 2017 without breaking the cutter", () => {
    expect(spineLines("BS2095 .H86 2017")).toEqual(["BS2095", ".H86", "2017"]);
    expect(spineLines("BS2095 .H86 2017", "NORTH")).toEqual(["NORTH", "BS2095", ".H86", "2017"]);
  });

  it("orders LC numbers with a padded class number and decimal cutters", () => {
    expect(lcSortKey("E184.5 .A5") < lcSortKey("E184.52 .A5")).toBe(true);
    expect(lcSortKey("QA76 .H8") < lcSortKey("QA76 .H86")).toBe(true);
    expect(lcSortKey("QA76 .H86") < lcSortKey("QA76 .H9")).toBe(true);
  });
});

describe("circulation rules", () => {
  it("ACCT-3 approves a listed email domain and PAT-4 keeps history until a retention period is set", () => {
    expect(registrationIsApproved("ada@example.org.nz", ["example.org.nz"])).toBe(true);
    expect(registrationIsApproved("ada@example.org.nz", [])).toBe(false);
    const loans = [{ id: 1, returnedAt: "2020-01-01T00:00:00.000Z" }, { id: 2, returnedAt: null }];
    expect(loanIdsToAnonymise(loans, new Date("2026-11-11T00:00:00.000Z"), null)).toEqual([]);
    expect(loanIdsToAnonymise(loans, new Date("2026-11-11T00:00:00.000Z"), 5)).toEqual([1]);
  });

  it("CIRC-2 blocks checkout when the patron is expired", () => {
    const decision = decideCheckout(checkout({ patron: { id: 1, expiry: "2020-01-01", restrictionNote: "", restrictedUntil: null, status: "active" } }));
    expect(decision.outcome).toBe("block");
    if (decision.outcome === "block") expect(decision.code).toBe("EXPIRED");
    const pending = decideCheckout(checkout({ patron: { id: 1, expiry: "2027-01-01", restrictionNote: "", restrictedUntil: null, status: "pending" } }));
    expect(pending).toMatchObject({ outcome: "block", message: "This registration is waiting for staff approval." });
  });

  it("CIRC-2 blocks a reference item unless staff override a due date", () => {
    const blocked = decideCheckout(checkout({ item: { barcode: "A00001", notForLoan: 1, itemTypeNotForLoan: false, lost: false, withdrawn: false, damaged: false } }));
    expect(blocked).toMatchObject({ outcome: "block", code: "NOT_FOR_LOAN" });
    const allowed = decideCheckout(checkout({
      item: { barcode: "A00001", notForLoan: 1, itemTypeNotForLoan: false, lost: false, withdrawn: false, damaged: false },
      staffOverride: true,
      overrideDueAt: "2026-11-12T10:00:00.000Z",
    }));
    expect(allowed).toMatchObject({ outcome: "ok", dueAt: "2026-11-12T10:00:00.000Z" });
  });

  it("CIRC-3 asks staff to confirm when the borrower has overdues", () => {
    const decision = decideCheckout(checkout({ overdueCount: 2 }));
    expect(decision).toMatchObject({ outcome: "confirm", code: "RESERVE_WAITING" });
  });

  it("PWA-10 refuses a phone checkout that would need staff confirmation", () => {
    const decision = decideCheckout(checkout({ channel: "phone", heldForOther: true }));
    expect(decision).toMatchObject({ outcome: "block", message: "Please ask at the desk." });
  });

  it("CIRC-1 moves a due date off a closed day", () => {
    const due = dueInstant("2026-11-11", 14, new Set(["2026-11-25"]), zone);
    expect(calendarDate(new Date(due), zone)).toBe("2026-11-26");
  });

  it("CIRC-5 blocks a renewal when another patron holds the item", () => {
    const decision = decideRenewal({
      openLoan: { patronId: 1, dueAt: "2026-11-20T00:00:00.000Z", renewals: 0 },
      rule: { loanDays: 14, renewals: 2, renewalDays: 14, maxLoans: 10, holdsAllowed: 4 },
      heldForOther: true,
      closedDays: new Set(),
      now: new Date("2026-11-11T00:00:00.000Z"),
      timeZone: zone,
    });
    expect(decision).toMatchObject({ outcome: "block", code: "RESERVED" });
  });

  it("REF-2 itemStatus says not for loan before an open loan", () => {
    expect(itemStatus(
      { barcode: "A", notForLoan: 1, itemTypeNotForLoan: false, lost: false, withdrawn: false, damaged: false },
      { dueAt: "2026-11-20T00:00:00.000Z" },
      null,
    ).name).toBe("not_for_loan");
  });
});

describe("notices, labels, brand", () => {
  it("NOTE-1 picks due soon and the configured overdue days", () => {
    const due = new Date("2026-11-14T10:00:00.000Z");
    expect(noticeForLoan(due.toISOString(), new Date("2026-11-11T10:00:00.000Z"), "UTC", 3, [1, 14, 28])).toBe("due_soon");
    const overdue = new Date("2026-11-10T10:00:00.000Z");
    expect(noticeForLoan(overdue.toISOString(), new Date("2026-11-11T10:00:00.000Z"), "UTC", 3, [1, 14, 28])).toBe("overdue");
  });

  it("NOTE-1 runs only when the local hour is 07:00", () => {
    expect(shouldRunDailyJob(new Date("2026-11-11T18:00:00.000Z"), 7, zone)).toBe(true);
    expect(shouldRunDailyJob(new Date("2026-06-15T19:00:00.000Z"), 7, zone)).toBe(true);
    expect(shouldRunDailyJob(new Date("2026-11-11T19:00:00.000Z"), 7, zone)).toBe(false);
  });

  it("NOTE-3 renders a patron name and an item loop", () => {
    expect(renderNotice("Hello {{patron.first_name}}\n{{#items}}- {{item.title}}\n{{/items}}", { first_name: "Ada" }, [{ title: "Example" }])).toBe(
      "Hello Ada\n- Example\n",
    );
  });

  it("LBL-2 puts the barcode text in the QR field", () => {
    const resolved = resolveTemplate(ownershipTemplate(), {
      libraryName: "Example Library",
      libraryShortName: "Library",
      address: "1 Example Street",
      barcode: "2026-0001",
      callNumber: "BS2095 .H86 2017",
      spineLines: ["BS2095", ".H86", "2017"],
      branchCode: "NORTH",
      title: "Example",
    });
    expect(toZpl(resolved)).toContain("^FD2026-0001^FS");
    expect(labelRow([resolved, resolved], 1)).toHaveLength(3);
  });

  it("LBL-1 stacks spine lines leftwards so they read down the spine", () => {
    const resolved = resolveTemplate(spineTemplate(), {
      libraryName: "Example Library",
      libraryShortName: "Library",
      address: "",
      barcode: "2026-0001",
      callNumber: "BS2095 .H86 2017",
      spineLines: ["BS2095", ".H86", "2017"],
      branchCode: "NORTH",
      title: "Example",
    });
    const lines = resolved.elements.filter((element) => element.type === "text");
    expect(lines.map((element) => element.type === "text" && element.text)).toEqual(["Example", "Library", "BS2095", ".H86", "2017"]);
    [15.1, 11.7, 8.3, 4.9, 1.5].forEach((x, index) => expect(lines[index]?.xMm).toBeCloseTo(x));
    expect(lines.every((element) => element.type === "text" && element.bold && element.fontPt === 8.5)).toBe(true);
    expect(new Set(lines.map((element) => element.yMm)).size).toBe(1);
    expect(toZpl(resolved)).toContain("^A0R");
    expect(toZpl(resolved)).toContain("^FB288,1,0,C,0");
    expect(toLabelHtml(resolved)).toContain('class="el down"');
    expect(toLabelHtml(resolved)).toContain("height:36mm;text-align:center");
  });

  it("LBL-1 shrinks the spine text so six lines fit across the label, centred", () => {
    const resolved = resolveTemplate(spineTemplate(), {
      libraryName: "Example Library",
      libraryShortName: "Library",
      address: "",
      barcode: "2026-0001",
      callNumber: "BR145.3 .G66 2010 v.2",
      spineLines: ["BR145.3", ".G66", "2010", "v.2"],
      branchCode: "NORTH",
      title: "Example",
    });
    const lines = resolved.elements.filter((element) => element.type === "text");
    expect(lines).toHaveLength(6);
    expect(lines.every((element) => element.type === "text" && element.fontPt === 7.5)).toBe(true);
    expect(lines[0]?.xMm).toBeCloseTo(16);
    expect(lines[5]?.xMm).toBeCloseTo(1);
  });

  it("LBL-2 leaves space above and below the QR code and centres the stack", () => {
    const elements = ownershipTemplate().elements;
    const [name, address, qr, barcode] = elements;
    if (name?.type !== "text" || address?.type !== "text" || qr?.type !== "barcode" || barcode?.type !== "text") throw new Error("unexpected template");
    const lineMm = (pt: number) => pt * 0.3528;
    const addressBottom = address.yMm + 2 * lineMm(address.fontPt);
    expect(qr.yMm - addressBottom).toBeGreaterThanOrEqual(1.2);
    expect(barcode.yMm - (qr.yMm + qr.heightMm)).toBeCloseTo(1.2);
    expect(qr.xMm * 2 + qr.heightMm).toBe(20);
    const bottom = barcode.yMm + lineMm(barcode.fontPt);
    expect(Math.abs(name.yMm - (40 - bottom))).toBeLessThan(1);
  });

  it("LBL-2 wraps the address within the label", () => {
    const resolved = resolveTemplate(ownershipTemplate(), {
      libraryName: "Example Library",
      libraryShortName: "Example Library",
      address: "8 Example Street, Example City",
      barcode: "2026-0001",
      callNumber: "",
      spineLines: [],
      branchCode: "NORTH",
      title: "Example",
    });
    expect(toZpl(resolved)).toContain("^FB144,2,0,C,0");
    expect(toLabelHtml(resolved)).toContain("max-height:2em;overflow:hidden");
    expect(toZpl(resolved)).toContain("8 Example Street\\&Example City");
    expect(toLabelHtml(resolved)).toContain("width:18mm");
    const address = resolved.elements.find((element) => element.type === "text" && element.text.startsWith("8 Example"));
    expect(address?.type === "text" && address.text).toContain("\n");
  });

  it("LBL-12 prints the pair, spines only or barcodes only, across rows of four", () => {
    expect(labelsFor("both").map((template) => template.name)).toEqual(["ownership", "spine"]);
    expect(labelsFor("spine").map((template) => template.name)).toEqual(["spine"]);
    expect(labelsFor("ownership").map((template) => template.name)).toEqual(["ownership"]);
    const six = Array.from({ length: 6 }, () => spineTemplate());
    expect(labelRows(six, 0).map((row) => row.length)).toEqual([4, 2]);
    expect(labelRows(six.slice(0, 2), 3).map((row) => row.length)).toEqual([4, 1]);
    expect(rowWidthMm(spineTemplate())).toBe(89);
    expect(toLabelHtml(ownershipTemplate(), () => "<svg></svg>")).toContain("<svg></svg>");
  });

  it("OPAC-6 builds an APA citation", () => {
    expect(apa7({ authors: ["Example, A."], year: "2017", title: "Example title", edition: "", publisher: "Example Press" })).toContain("Example Press");
  });

  it("OPAC-6 takes catalogue punctuation, doubled full stops and missing details out of citations", () => {
    const messy = { authors: ["Example, Ada B."], year: "2007", title: "Example title  : a study ", edition: "2nd ed.", publisher: "London ; New York : Example & Co. ;" };
    expect(apa7(messy)).toBe("Example, Ada B. (2007). Example title: a study (2nd ed). Example & Co.");
    expect(chicago(messy)).toBe("Example, Ada B. Example title: a study. 2nd ed. Example & Co., 2007.");
    expect(ris(messy)).toContain("PB  - Example & Co.\n");
    const bare = { authors: [], year: "", title: "Is this an example?", edition: "", publisher: "" };
    expect(apa7(bare)).toBe("Is this an example? (n.d.).");
    expect(chicago(bare)).toBe("Is this an example? n.d.");
    expect(bibtex(bare)).toBe("@book{Isthisanexample, title={Is this an example?}}");
  });

  it("OPAC-6 reads the year from the 008 when the imprint has none", () => {
    const f008 = (value: string) => ({ leader: "", fields: [{ "008": value }] });
    expect(extractRecord(f008("170412t20172017ctu           000 0 eng c")).pubYear).toBe("2017");
    expect(extractRecord(f008("240503b        |||||||| |||| 00| 0 eng d")).pubYear).toBe("");
  });

  it("OPAC-6 names citation downloads from the book title", () => {
    expect(citationDownloadFilename("Tradition and apocalypse", "ris")).toBe("tradition-and-apocalypse.ris");
    expect(citationDownloadFilename("Tradition and apocalypse", "bib")).toBe("tradition-and-apocalypse.bib");
  });

  it("COPY-2 keeps a local note when a record is overlaid and CAT-5 continues the yearly barcode", () => {
    const local = marcFromQuickForm({
      title: "Old", author: "", isbn: "", edition: "", publisher: "", pubYear: "", extent: "", series: "", note: "", summary: "", subjects: [], lcClass: "", lcCutter: "", dewey: "",
    });
    local.fields.push({ "590": { ind1: " ", ind2: " ", subfields: [{ a: "Local note" }] } });
    const incoming = marcFromQuickForm({
      title: "Imported title", author: "A. Example", isbn: "", edition: "", publisher: "", pubYear: "", extent: "", series: "", note: "", summary: "", subjects: [], lcClass: "BS", lcCutter: ".H86", dewey: "",
    });
    const merged = overlayMarc(local, incoming);
    expect(extractRecord(merged).title).toBe("Imported title");
    expect(JSON.stringify(merged)).toContain("Local note");
    expect(nextItemBarcode(["2026-0001", "A02416"], 2026)).toBe("2026-0002");
    expect(nextItemBarcode(["A02416"], 2026)).toBe("2026-0001");
  });

  it("CAT-2 requires a 245 title and AUTH-3 links one matching heading", () => {
    expect(marcFromLines("100 1  $a Nobody").ok).toBe(false);
    const parsed = marcFromLines(
      "245 10 $a Example title\n100 1  $a A. Example\n440  0 $a Example series\n830  0 $a Uniform series\n490 1  $a Skip series",
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const linked = linkExactHeadings(parsed.record, [
      { id: 4, headingNorm: normaliseHeading("A. Example") },
      { id: 8, headingNorm: normaliseHeading("Example series") },
      { id: 7, headingNorm: normaliseHeading("Uniform series") },
      { id: 9, headingNorm: normaliseHeading("Skip series") },
    ]);
    expect(JSON.stringify(linked)).toContain('"9":"4"');
    expect(JSON.stringify(linked)).toContain('"9":"8"');
    expect(JSON.stringify(linked)).toContain('"9":"7"');
    expect(JSON.stringify(linked)).not.toContain('"9":"9"');
  });

  it("CAT-1 quick form writes a 245 and a 050", () => {
    const extracted = extractRecord(marcFromQuickForm({
      title: "Example title",
      author: "A. Example",
      isbn: "9780306406157",
      edition: "",
      publisher: "Example Press",
      pubYear: "2017",
      extent: "",
      series: "",
      note: "",
      summary: "",
      subjects: ["Theology"],
      lcClass: "BS2095",
      lcCutter: ".H86",
      dewey: "",
    }));
    expect(extracted.title).toBe("Example title");
    expect(extracted.callNumber).toContain("BS2095");
    expect(extracted.isbns).toContain("9780306406157");
    expect(isIsbn("9780306406157")).toBe(true);
    expect(isbn13To10("9780306406157")).toBeTruthy();
    expect(isbn10To13(isbn13To10("9780306406157")!)).toBe("9780306406157");
  });

  it("AUTH-3 normalises a heading without punctuation", () => {
    expect(normaliseHeading("Wright, N. T.")).toBe(normaliseHeading("wright n t"));
  });

  it("BRAND-1 libraryName defaults to Library", () => {
    expect(libraryName()).toBe("Library");
    withLibraryIdentity("Example Library", "Example", () => {
      expect(libraryName()).toBe("Example Library");
    });
  });

  it("ACCT-5 refuses a second hold by the same borrower on the same record", () => {
    const copies = [{ notForLoan: 0, itemTypeNotForLoan: false, withdrawn: false, lost: false }];
    expect(canPlaceHold({ copies, existingHoldCount: 1, holdsAllowed: 5 })).toEqual({ ok: true });
    expect(canPlaceHold({ copies, existingHoldCount: 1, holdsAllowed: 5, alreadyHolding: true })).toEqual({
      ok: false,
      message: "This borrower already has a hold on this book.",
    });
  });

  it("REP-1 and CIRC-6 organizeStaffHolds separates waiting, pullable, and on-loan holds", () => {
    const sampleHolds: StaffHoldItem[] = [
      {
        holdId: 1,
        recordId: 10,
        patronId: 1,
        patronCard: "C1001",
        patronName: "Smith, Jane",
        title: "Waiting Title",
        author: "Author A",
        status: "waiting",
        pickupBranch: "MAIN",
        placedAt: "2026-11-01T10:00:00.000Z",
        waitingSince: "2026-11-02T10:00:00.000Z",
        expiresAt: "2026-11-09T10:00:00.000Z",
        priority: 0,
        itemId: 101,
        barcode: "2026-0101",
        callNumber: "BS2095 .H86 2017",
        availableOnShelf: true,
      },
      {
        holdId: 2,
        recordId: 20,
        patronId: 2,
        patronCard: "C1002",
        patronName: "Brown, Bob",
        title: "Pullable Title",
        author: "Author B",
        status: "queued",
        pickupBranch: "MAIN",
        placedAt: "2026-11-03T10:00:00.000Z",
        priority: 0,
        itemId: 201,
        barcode: "2026-0201",
        callNumber: "BR115 .J8 S56",
        availableOnShelf: true,
      },
      {
        holdId: 3,
        recordId: 30,
        patronId: 3,
        patronCard: "C1003",
        patronName: "Taylor, Alice",
        title: "On Loan Title",
        author: "Author C",
        status: "queued",
        pickupBranch: "MAIN",
        placedAt: "2026-11-04T10:00:00.000Z",
        priority: 0,
        callNumber: "BX4827 .T39",
        earliestDue: "2026-11-20T23:59:59.000Z",
        availableOnShelf: false,
      },
    ];

    const result = organizeStaffHolds(sampleHolds);
    expect(result.totalCount).toBe(3);
    expect(result.waiting).toHaveLength(1);
    expect(result.waiting[0]?.title).toBe("Waiting Title");
    expect(result.toPull).toHaveLength(1);
    expect(result.toPull[0]?.title).toBe("Pullable Title");
    expect(result.onLoan).toHaveLength(1);
    expect(result.onLoan[0]?.title).toBe("On Loan Title");

    const csv = holdsToCsv(sampleHolds);
    expect(csv).toContain("hold_id,status,title");
    expect(csv).toContain("Waiting Title");
    expect(csv).toContain("Pullable Title");
    expect(csv).toContain("Available on shelf");
    expect(csv).toContain("On loan (due 2026-11-20)");
  });
});
