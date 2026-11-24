import { describe, expect, it } from "vitest";
import {
  estimateExtractionCost,
  imprintExtractionSchema,
  imprintToDraftForm,
  imprintToMarc,
  queryFromExtraction,
  sanitizeExtraction,
  type ImprintExtraction,
} from "../../src/domain/imprint.ts";
import { extractRecord, fieldsWithTag, subfield, tagOf } from "../../src/domain/marc.ts";

const FIXTURE_CIP_MODERN: ImprintExtraction = {
  title: { value: "The Word Became Flesh", confidence: 0.98, photo: "title_page" },
  subtitle: { value: "Studies in Patristic Christology", confidence: 0.94, photo: "title_page" },
  statementOfResponsibility: { value: "by Ada Example", confidence: 0.96, photo: "title_page" },
  contributors: [{ name: "Example, Ada", role: "author", confidence: 0.97, photo: "title_page" }],
  edition: { value: "2nd edition", confidence: 0.92, photo: "imprint_page" },
  place: { value: "Grand Rapids, Michigan", confidence: 0.95, photo: "imprint_page" },
  publisher: { value: "Example Academic Press", confidence: 0.97, photo: "imprint_page" },
  year: { value: "2021", confidence: 0.99, photo: "imprint_page" },
  printing: { value: "3rd printing", confidence: 0.88, photo: "imprint_page" },
  isbns: [{ value: "978-0-306-40615-7", confidence: 0.99, photo: "imprint_page" }],
  series: { value: "Foundations in Theology", confidence: 0.91, photo: "title_page" },
  seriesNumber: { value: "vol. 4", confidence: 0.9, photo: "title_page" },
  language: { value: "English", confidence: 0.99, photo: "title_page" },
  cip: {
    present: true,
    lccn: { value: "2020012345", confidence: 0.96, photo: "imprint_page" },
    lcClass: { value: "BT203 .E93 2021", confidence: 0.95, photo: "imprint_page" },
    subjects: [
      { value: "Jesus Christ -- Natures", confidence: 0.94, photo: "imprint_page" },
      { value: "Theology, Doctrinal -- History -- Early church, ca. 30-600", confidence: 0.91, photo: "imprint_page" },
    ],
  },
};

const FIXTURE_GERMAN_NO_CIP: ImprintExtraction = {
  title: { value: "Glaube und Geschichte", confidence: 0.94, photo: "title_page" },
  subtitle: null,
  statementOfResponsibility: { value: "von Karl Beispiel", confidence: 0.9, photo: "title_page" },
  contributors: [{ name: "Beispiel, Karl", role: "author", confidence: 0.91, photo: "title_page" }],
  edition: null,
  place: { value: "Tübingen", confidence: 0.62, photo: "title_page" },
  publisher: { value: "Mohr Siebeck", confidence: 0.89, photo: "title_page" },
  year: { value: "1958", confidence: 0.93, photo: "imprint_page" },
  printing: null,
  isbns: [],
  series: null,
  seriesNumber: null,
  language: { value: "German", confidence: 0.98, photo: "title_page" },
  cip: {
    present: false,
    lccn: null,
    lcClass: { value: "BT999", confidence: 0.4, photo: "unknown" },
    subjects: [{ value: "Invented Heading", confidence: 0.3, photo: "unknown" }],
  },
};

const FIXTURE_GREEK: ImprintExtraction = {
  title: { value: "Ἡ Καινὴ Διαθήκη", confidence: 0.85, photo: "title_page" },
  subtitle: null,
  statementOfResponsibility: null,
  contributors: [{ name: "Aland, Kurt", role: "editor", confidence: 0.9, photo: "title_page" }],
  edition: { value: "4th rev. ed.", confidence: 0.88, photo: "imprint_page" },
  place: { value: "Stuttgart", confidence: 0.93, photo: "imprint_page" },
  publisher: { value: "Deutsche Bibelgesellschaft", confidence: 0.9, photo: "imprint_page" },
  year: { value: "1993", confidence: 0.97, photo: "imprint_page" },
  printing: null,
  isbns: [{ value: "343805115X", confidence: 0.92, photo: "imprint_page" }],
  series: null,
  seriesNumber: null,
  language: { value: "grc", confidence: 0.99, photo: "title_page" },
  cip: null,
};

describe("IMG-1..IMG-6 imprint photo extraction domain", () => {
  it("IMG-3 validates structured JSON fixtures and strips non-CIP LC class/subjects", () => {
    const parsed = imprintExtractionSchema.parse(FIXTURE_CIP_MODERN);
    expect(parsed.cip?.present).toBe(true);

    const cleanedGerman = sanitizeExtraction(imprintExtractionSchema.parse(FIXTURE_GERMAN_NO_CIP));
    expect(cleanedGerman.cip?.present).toBe(false);
    expect(cleanedGerman.cip?.lcClass).toBeNull();
    expect(cleanedGerman.cip?.subjects).toEqual([]);

    const cleanedGreek = sanitizeExtraction(imprintExtractionSchema.parse(FIXTURE_GREEK));
    expect(cleanedGreek.title.value).toBe("Ἡ Καινὴ Διαθήκη");
    expect(cleanedGreek.cip?.present).toBe(false);
  });

  it("IMG-4 prefers extracted ISBN for catalogue search, falling back to title/author/year", () => {
    expect(queryFromExtraction(FIXTURE_CIP_MODERN)).toEqual({ isbn: "9780306406157" });
    expect(queryFromExtraction(FIXTURE_GERMAN_NO_CIP)).toEqual({
      title: "Glaube und Geschichte",
      author: "Beispiel, Karl",
      year: "1958",
    });
  });

  it("IMG-5 builds minimal MARC with 588 review note, CIP-only 050/650, and low-confidence draft markers", () => {
    const cipMarc = imprintToMarc(FIXTURE_CIP_MODERN, "2026-11-24T00:00:00.000Z");
    const cipExtracted = extractRecord(cipMarc);
    expect(cipExtracted.callNumber).toBe("BT203 .E93 2021");
    expect(cipExtracted.subjects).toEqual([
      "Jesus Christ -- Natures",
      "Theology, Doctrinal -- History -- Early church, ca. 30-600",
    ]);
    expect(cipExtracted.series).toBe("Foundations in Theology");
    expect(subfield(fieldsWithTag(cipMarc, "588")[0]!, "a")).toContain("Description based on title page photographs");

    const nonCipMarc = imprintToMarc(FIXTURE_GERMAN_NO_CIP, "2026-11-24T00:00:00.000Z");
    expect(fieldsWithTag(nonCipMarc, "050")).toHaveLength(0);
    expect(fieldsWithTag(nonCipMarc, "650")).toHaveLength(0);
    expect(nonCipMarc.fields.some((f) => tagOf(f) === "008" && String(Object.values(f)[0]).slice(35, 38) === "ger")).toBe(true);

    const draft = imprintToDraftForm(FIXTURE_GERMAN_NO_CIP, "2026-11-24");
    expect(draft.meta.place?.lowConfidence).toBe(true);
    expect(draft.meta.title?.lowConfidence).toBe(false);
    expect(draft.values.lcClass).toBe("");
    expect(draft.values.subjectsText).toBe("");
  });

  it("IMG-6 calculates GPT-6 Luna token costs accurately", () => {
    const cost = estimateExtractionCost(
      { inputTokens: 4_000, outputTokens: 500 },
      { inputUsdPerM: 0.10, outputUsdPerM: 0.50, nzdPerUsd: 1.7 },
    );
    expect(cost.costUsd).toBeCloseTo(0.00065, 6);
    expect(cost.costNzd).toBeCloseTo(0.001105, 6);
  });
});
