import { z } from "zod";
import type { CopySearchInput } from "./copy-cataloguing.ts";
import { build008 } from "./finish.ts";
import { digitsOnlyIsbn, isIsbn } from "./isbn.ts";
import { marcFromQuickForm, type MarcRecord, type QuickForm } from "./marc.ts";

export const PHOTO_SLOTS = ["title_page", "imprint_page", "cover_spine", "unknown"] as const;
export type PhotoSlot = (typeof PHOTO_SLOTS)[number];

export const LOW_CONFIDENCE_THRESHOLD = 0.75;

export const fieldReadingSchema = z.object({
  value: z.string(),
  confidence: z.number().min(0).max(1),
  photo: z.enum(PHOTO_SLOTS),
});

export const contributorReadingSchema = z.object({
  name: z.string(),
  role: z.string(),
  confidence: z.number().min(0).max(1),
  photo: z.enum(PHOTO_SLOTS),
});

export const cipBlockSchema = z.object({
  present: z.boolean(),
  lccn: fieldReadingSchema.nullable(),
  lcClass: fieldReadingSchema.nullable(),
  subjects: z.array(fieldReadingSchema),
});

export const imprintExtractionSchema = z.object({
  title: fieldReadingSchema,
  subtitle: fieldReadingSchema.nullable(),
  statementOfResponsibility: fieldReadingSchema.nullable(),
  contributors: z.array(contributorReadingSchema),
  edition: fieldReadingSchema.nullable(),
  place: fieldReadingSchema.nullable(),
  publisher: fieldReadingSchema.nullable(),
  year: fieldReadingSchema.nullable(),
  printing: fieldReadingSchema.nullable(),
  isbns: z.array(fieldReadingSchema),
  series: fieldReadingSchema.nullable(),
  seriesNumber: fieldReadingSchema.nullable(),
  language: fieldReadingSchema.nullable(),
  cip: cipBlockSchema.nullable(),
});

export type FieldReading = z.infer<typeof fieldReadingSchema>;
export type ContributorReading = z.infer<typeof contributorReadingSchema>;
export type ImprintExtraction = z.infer<typeof imprintExtractionSchema>;

const FIELD_READING_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["value", "confidence", "photo"],
  properties: {
    value: { type: "string" },
    confidence: { type: "number", minimum: 0, maximum: 1 },
    photo: { type: "string", enum: [...PHOTO_SLOTS] },
  },
} as const;

const NULLABLE_FIELD_READING_JSON_SCHEMA = {
  anyOf: [FIELD_READING_JSON_SCHEMA, { type: "null" }],
} as const;

/** IMG-3: strict JSON Schema for OpenAI-compatible structured outputs. */
export const IMPRINT_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: [
    "title",
    "subtitle",
    "statementOfResponsibility",
    "contributors",
    "edition",
    "place",
    "publisher",
    "year",
    "printing",
    "isbns",
    "series",
    "seriesNumber",
    "language",
    "cip",
  ],
  properties: {
    title: FIELD_READING_JSON_SCHEMA,
    subtitle: NULLABLE_FIELD_READING_JSON_SCHEMA,
    statementOfResponsibility: NULLABLE_FIELD_READING_JSON_SCHEMA,
    contributors: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["name", "role", "confidence", "photo"],
        properties: {
          name: { type: "string" },
          role: { type: "string" },
          confidence: { type: "number", minimum: 0, maximum: 1 },
          photo: { type: "string", enum: [...PHOTO_SLOTS] },
        },
      },
    },
    edition: NULLABLE_FIELD_READING_JSON_SCHEMA,
    place: NULLABLE_FIELD_READING_JSON_SCHEMA,
    publisher: NULLABLE_FIELD_READING_JSON_SCHEMA,
    year: NULLABLE_FIELD_READING_JSON_SCHEMA,
    printing: NULLABLE_FIELD_READING_JSON_SCHEMA,
    isbns: { type: "array", items: FIELD_READING_JSON_SCHEMA },
    series: NULLABLE_FIELD_READING_JSON_SCHEMA,
    seriesNumber: NULLABLE_FIELD_READING_JSON_SCHEMA,
    language: NULLABLE_FIELD_READING_JSON_SCHEMA,
    cip: {
      anyOf: [
        {
          type: "object",
          additionalProperties: false,
          required: ["present", "lccn", "lcClass", "subjects"],
          properties: {
            present: { type: "boolean" },
            lccn: NULLABLE_FIELD_READING_JSON_SCHEMA,
            lcClass: NULLABLE_FIELD_READING_JSON_SCHEMA,
            subjects: { type: "array", items: FIELD_READING_JSON_SCHEMA },
          },
        },
        { type: "null" },
      ],
    },
  },
} as const;

/** IMG-3: transcribe-only prompt; never invent LC class or subject headings outside a CIP block. */
export const IMPRINT_SYSTEM_PROMPT = [
  "You are transcribing bibliographic details from photographs of a printed book (title page, copyright/imprint page, and optional cover or spine).",
  "Transcribe ONLY what is visibly printed in the photographs. Preserve exact spelling, diacritics, and non-Latin script (such as Greek).",
  "Leave any field that is not visibly printed as null (or [] for arrays). Never guess, complete from memory, or infer missing facts.",
  "Above all, NEVER supply a Library of Congress call number / class (lcClass), LCCN, or subject heading unless a Library of Congress Cataloging-in-Publication (CIP) block is visibly printed in the photographs.",
  "If a CIP block is printed, set cip.present = true and copy its LCCN, LC call number/class, and subject headings verbatim. Otherwise set cip = { present: false, lccn: null, lcClass: null, subjects: [] }.",
  "For each extracted field, provide a confidence score from 0 to 1 and identify which photo slot it came from: title_page, imprint_page, cover_spine, or unknown.",
].join(" ");

/** IMG-3: defence-in-depth guard so non-CIP books never retain invented LC class or subjects. */
export function sanitizeExtraction(raw: ImprintExtraction): ImprintExtraction {
  const cip = raw.cip?.present
    ? {
        present: true,
        lccn: raw.cip.lccn?.value.trim() ? raw.cip.lccn : null,
        lcClass: raw.cip.lcClass?.value.trim() ? raw.cip.lcClass : null,
        subjects: raw.cip.subjects.filter((s) => s.value.trim()),
      }
    : { present: false, lccn: null, lcClass: null, subjects: [] };
  return {
    ...raw,
    isbns: raw.isbns.filter((isbn) => isbn.value.trim()),
    contributors: raw.contributors.filter((c) => c.name.trim()),
    cip,
  };
}

/** IMG-4: derive an automatic catalogue search query from extracted fields. */
export function queryFromExtraction(extraction: ImprintExtraction): CopySearchInput | null {
  for (const reading of extraction.isbns) {
    const digits = digitsOnlyIsbn(reading.value);
    if (isIsbn(digits) || digits.length === 10 || digits.length === 13) {
      return { isbn: digits };
    }
  }
  const title = extraction.title.value.trim();
  const author = extraction.contributors[0]?.name.trim() ?? "";
  const year = extraction.year?.value.match(/\b(1[4-9]\d{2}|20\d{2})\b/)?.[1] ?? "";
  if (title) {
    return { title, author, year };
  }
  return null;
}

export function splitLcCallNumber(raw: string): { lcClass: string; lcCutter: string } {
  const clean = raw.trim().replace(/\s+/g, " ");
  if (!clean) return { lcClass: "", lcCutter: "" };
  const match = clean.match(/^([A-Za-z]{1,3}\s*\d+(?:\.\d+)?)\s*(.*)$/);
  if (!match) return { lcClass: clean, lcCutter: "" };
  return { lcClass: match[1]!.replace(/\s+/g, ""), lcCutter: match[2]?.trim() ?? "" };
}

function normaliseLanguageCode(value: string): string {
  const clean = value.trim().toLowerCase();
  if (!clean) return "eng";
  if (/^[a-z]{3}$/.test(clean)) return clean;
  const map: Record<string, string> = {
    en: "eng",
    english: "eng",
    de: "ger",
    german: "ger",
    deutsch: "ger",
    fr: "fre",
    french: "fre",
    la: "lat",
    latin: "lat",
    el: "gre",
    grc: "grc",
    greek: "gre",
    he: "heb",
    hebrew: "heb",
    mi: "mao",
    maori: "mao",
    "māori": "mao",
  };
  return map[clean] ?? "eng";
}

export const IMPRINT_588_NOTE = "Description based on title page photographs; fields extracted automatically";

/** IMG-5: build a minimal MARC record marked as needing review. */
export function imprintToMarc(raw: ImprintExtraction, enteredDateIso: string): MarcRecord {
  const ext = sanitizeExtraction(raw);
  const firstAuthor = ext.contributors[0];
  const restContributors = ext.contributors.slice(1);
  const editionParts = [ext.edition?.value.trim(), ext.printing?.value.trim()]
    .filter((value): value is string => Boolean(value))
    .filter((value, index, all) => all.indexOf(value) === index);
  const call = ext.cip?.present && ext.cip.lcClass?.value ? splitLcCallNumber(ext.cip.lcClass.value) : { lcClass: "", lcCutter: "" };
  const form: QuickForm = {
    title: ext.title.value.trim() || "Untitled",
    subtitle: ext.subtitle?.value.trim() || "",
    statementOfResponsibility: ext.statementOfResponsibility?.value.trim() || "",
    author: firstAuthor?.name.trim() || "",
    contributors: restContributors.map((c) => ({ name: c.name.trim(), role: c.role.trim() })),
    isbn: digitsOnlyIsbn(ext.isbns[0]?.value ?? "") || ext.isbns[0]?.value.trim() || "",
    lccn: ext.cip?.present ? ext.cip.lccn?.value.trim() ?? "" : "",
    edition: editionParts.join("; "),
    place: ext.place?.value.trim() || "",
    publisher: ext.publisher?.value.trim() || "",
    pubYear: ext.year?.value.match(/\d{4}/)?.[0] ?? ext.year?.value.trim() ?? "",
    extent: "",
    series: ext.series?.value.trim() || "",
    seriesNumber: ext.seriesNumber?.value.trim() || "",
    note: "Needs review: extracted from title page photographs.",
    note588: IMPRINT_588_NOTE,
    summary: "",
    subjects: ext.cip?.present ? ext.cip.subjects.map((s) => s.value.trim()).filter(Boolean) : [],
    lcClass: call.lcClass,
    lcCutter: call.lcCutter,
    dewey: "",
  };
  const marc = marcFromQuickForm(form);
  for (const extraIsbn of ext.isbns.slice(1)) {
    const clean = digitsOnlyIsbn(extraIsbn.value) || extraIsbn.value.trim();
    if (clean) marc.fields.unshift({ "020": { ind1: " ", ind2: " ", subfields: [{ a: clean }] } });
  }
  const f008 = build008({
    entered: enteredDateIso.slice(0, 10),
    year: form.pubYear,
    language: normaliseLanguageCode(ext.language?.value ?? ""),
  });
  return { ...marc, fields: [{ "008": f008 }, ...marc.fields] };
}

export type DraftFieldMeta = {
  aiFilled: boolean;
  confidence: number;
  lowConfidence: boolean;
  photo: PhotoSlot;
};

export type ImprintDraftForm = {
  values: {
    title: string;
    subtitle: string;
    statementOfResponsibility: string;
    author: string;
    isbn: string;
    lccn: string;
    edition: string;
    place: string;
    publisher: string;
    pubYear: string;
    series: string;
    seriesNumber: string;
    subjectsText: string;
    lcClass: string;
    lcCutter: string;
    note588: string;
    note: string;
    language: string;
    contributors: { name: string; role: string }[];
  };
  meta: Record<string, DraftFieldMeta>;
  marc: MarcRecord;
};

function fieldMeta(reading: FieldReading | null | undefined): DraftFieldMeta | undefined {
  if (!reading || !reading.value.trim()) return undefined;
  return {
    aiFilled: true,
    confidence: reading.confidence,
    lowConfidence: reading.confidence < LOW_CONFIDENCE_THRESHOLD,
    photo: reading.photo,
  };
}

/** IMG-5: populate draft form fields + highlight / low-confidence metadata from extraction. */
export function imprintToDraftForm(raw: ImprintExtraction, enteredDateIso: string = "2026-01-01"): ImprintDraftForm {
  const ext = sanitizeExtraction(raw);
  const firstContributor = ext.contributors[0];
  const call = ext.cip?.present && ext.cip.lcClass?.value ? splitLcCallNumber(ext.cip.lcClass.value) : { lcClass: "", lcCutter: "" };
  const editionParts = [ext.edition?.value.trim(), ext.printing?.value.trim()]
    .filter((value): value is string => Boolean(value))
    .filter((value, index, all) => all.indexOf(value) === index);

  const meta: Record<string, DraftFieldMeta> = {};
  const setMeta = (key: string, value: DraftFieldMeta | undefined) => {
    if (value) meta[key] = value;
  };
  setMeta("title", fieldMeta(ext.title));
  setMeta("subtitle", fieldMeta(ext.subtitle));
  if (firstContributor?.name.trim()) {
    meta.author = {
      aiFilled: true,
      confidence: firstContributor.confidence,
      lowConfidence: firstContributor.confidence < LOW_CONFIDENCE_THRESHOLD,
      photo: firstContributor.photo,
    };
  }
  setMeta("isbn", fieldMeta(ext.isbns[0]));
  setMeta("edition", fieldMeta(ext.edition ?? ext.printing));
  setMeta("place", fieldMeta(ext.place));
  setMeta("publisher", fieldMeta(ext.publisher));
  setMeta("pubYear", fieldMeta(ext.year));
  setMeta("series", fieldMeta(ext.series));
  setMeta("seriesNumber", fieldMeta(ext.seriesNumber));
  if (ext.cip?.present && ext.cip.lcClass?.value.trim()) {
    setMeta("lcClass", fieldMeta(ext.cip.lcClass));
  }
  if (ext.cip?.present && ext.cip.subjects.length > 0) {
    const worst = ext.cip.subjects.reduce((min, s) => Math.min(min, s.confidence), 1);
    meta.subjectsText = {
      aiFilled: true,
      confidence: worst,
      lowConfidence: worst < LOW_CONFIDENCE_THRESHOLD,
      photo: ext.cip.subjects[0]!.photo,
    };
  }

  return {
    values: {
      title: ext.title.value.trim(),
      subtitle: ext.subtitle?.value.trim() ?? "",
      statementOfResponsibility: ext.statementOfResponsibility?.value.trim() ?? "",
      author: firstContributor?.name.trim() ?? "",
      isbn: digitsOnlyIsbn(ext.isbns[0]?.value ?? "") || ext.isbns[0]?.value.trim() || "",
      lccn: ext.cip?.present ? ext.cip.lccn?.value.trim() ?? "" : "",
      edition: editionParts.join("; "),
      place: ext.place?.value.trim() ?? "",
      publisher: ext.publisher?.value.trim() ?? "",
      pubYear: ext.year?.value.match(/\d{4}/)?.[0] ?? ext.year?.value.trim() ?? "",
      series: ext.series?.value.trim() ?? "",
      seriesNumber: ext.seriesNumber?.value.trim() ?? "",
      subjectsText: ext.cip?.present ? ext.cip.subjects.map((s) => s.value.trim()).filter(Boolean).join("\n") : "",
      lcClass: call.lcClass,
      lcCutter: call.lcCutter,
      note588: IMPRINT_588_NOTE,
      note: "Needs review: extracted from title page photographs.",
      language: normaliseLanguageCode(ext.language?.value ?? ""),
      contributors: ext.contributors.slice(1).map((c) => ({ name: c.name.trim(), role: c.role.trim() })),
    },
    meta,
    marc: imprintToMarc(ext, enteredDateIso),
  };
}

/** IMG-6: calculate USD and NZD cost from token counts. */
export function estimateExtractionCost(
  usage: { inputTokens: number; outputTokens: number },
  pricing: { inputUsdPerM: number; outputUsdPerM: number; nzdPerUsd: number },
): { costUsd: number; costNzd: number } {
  const inputUsd = (Math.max(0, usage.inputTokens) / 1_000_000) * pricing.inputUsdPerM;
  const outputUsd = (Math.max(0, usage.outputTokens) / 1_000_000) * pricing.outputUsdPerM;
  const costUsd = Number((inputUsd + outputUsd).toFixed(6));
  const costNzd = Number((costUsd * pricing.nzdPerUsd).toFixed(6));
  return { costUsd, costNzd };
}
