import { describe, expect, it } from "vitest";
import { marcFromQuickForm } from "../../src/domain/marc.ts";
import {
  availabilitySummary,
  bylineAuthorLinks,
  contributorsFromMarc,
  marcContributorFallback,
  recordDetailHref,
  safeRecordFrom,
  shouldShowCopiesTable,
  sortIsbnsForDisplay,
  titleFieldsFromMarc,
} from "../../src/domain/record-opac.ts";

describe("UX-134 availability summary on the record page", () => {
  const label = (code: string) => (code === "NORTH" ? "North Branch" : code === "SOUTH" ? "South Branch" : code);
  const formatDue = (iso: string) => iso.slice(0, 10);

  it("UX-134 single copy carries status, branch and call number", () => {
    const summary = availabilitySummary(
      [{ callNumber: "BS2095 .H86", branch: "NORTH", status: "available", dueAt: null, location: "" }],
      label,
      formatDue,
    );
    expect(summary.text).toBe("Available · North Branch · BS2095 .H86");
    expect(summary.statusKind).toBe("good");
    expect(shouldShowCopiesTable([{ callNumber: "x", branch: "NORTH", status: "available", dueAt: null, location: "" }])).toBe(false);
  });

  it("UX-134 multi-copy summary counts and names branches", () => {
    const summary = availabilitySummary(
      [
        { callNumber: "A", branch: "NORTH", status: "available", dueAt: null, location: "" },
        { callNumber: "B", branch: "SOUTH", status: "on_loan", dueAt: "2026-12-12", location: "" },
        { callNumber: "C", branch: "NORTH", status: "available", dueAt: null, location: "" },
      ],
      label,
      formatDue,
    );
    expect(summary.text).toBe("2 of 3 available · North Branch and South Branch");
    expect(
      shouldShowCopiesTable([
        { callNumber: "A", branch: "NORTH", status: "available", dueAt: null, location: "" },
        { callNumber: "B", branch: "SOUTH", status: "on_loan", dueAt: null, location: "" },
        { callNumber: "C", branch: "NORTH", status: "available", dueAt: null, location: "" },
      ]),
    ).toBe(true);
  });
});

describe("UX-135 author byline reads first name first", () => {
  it("UX-135 inverts a personal name for display", () => {
    const links = bylineAuthorLinks(marcContributorFallback("Hart, David Bentley")).links;
    expect(links[0]?.display).toBe("David Bentley Hart");
    expect(links[0]?.heading).toBe("Hart, David Bentley");
  });

  it("UX-135 joins two authors", () => {
    const contributors = [
      { heading: "Alpha, Ada", primary: true },
      { heading: "Beta, Bea", primary: true },
    ];
    const { links, suffix } = bylineAuthorLinks(contributors);
    expect(links.map((l) => l.display)).toEqual(["Ada Alpha", "Bea Beta"]);
    expect(suffix).toBe("");
  });

  it("UX-135 collapses to and others when more than three primary authors", () => {
    const contributors = [
      { heading: "A, One", primary: true },
      { heading: "B, Two", primary: true },
      { heading: "C, Three", primary: true },
      { heading: "D, Four", primary: true },
    ];
    const { links, suffix, detailAuthors } = bylineAuthorLinks(contributors);
    expect(links).toHaveLength(1);
    expect(suffix).toBe("and others");
    expect(detailAuthors).toHaveLength(4);
  });

  it("UX-137 reads 245 title and subtitle from MARC", () => {
    const marc = marcFromQuickForm({
      title: "Tradition and apocalypse",
      subtitle: "an essay on the future of Christian belief",
      author: "Hart, David Bentley",
      isbn: "",
      edition: "",
      publisher: "Example Press",
      pubYear: "2022",
      extent: "",
      series: "",
      note: "",
      summary: "",
      subjects: [],
      lcClass: "BT",
      lcCutter: ".H34",
      dewey: "",
    });
    const fields = titleFieldsFromMarc(marc);
    expect(fields.titleProper).toBe("Tradition and apocalypse");
    expect(fields.subtitle).toBe("an essay on the future of Christian belief");
    expect(contributorsFromMarc(marc)[0]?.heading).toBe("Hart, David Bentley");
  });
});

describe("UX-142 record links", () => {
  it("UX-142 keeps safe from paths only", () => {
    expect(safeRecordFrom("/?q=test")).toBe("/?q=test");
    expect(safeRecordFrom("//evil")).toBeUndefined();
    expect(recordDetailHref(5, "/?q=book")).toBe("/records/5?from=%2F%3Fq%3Dbook");
  });

  it("UX-140 sorts ISBN-13 before ISBN-10", () => {
    expect(sortIsbnsForDisplay(["080103938X", "9780801039386"])).toEqual(["9780801039386", "080103938X"]);
  });
});