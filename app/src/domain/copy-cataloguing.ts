import { z } from "zod";
import { digitsOnlyIsbn, isIsbn, isbnIndexForms } from "./isbn.ts";
import { extractRecord, fieldsWithTag, marcToLines, subfield, tagOf, type MarcField, type MarcRecord } from "./marc.ts";

function slugifyId(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 40) || "source";
}

function defaultCode(name: string): string {
  return name
    .toUpperCase()
    .replace(/[^A-Z0-9-]+/g, "")
    .slice(0, 16) || "COPY";
}

export const copySourceRawSchema = z.object({
  id: z.string().min(1).max(40).optional(),
  code: z.string().max(32).optional(),
  name: z.string().min(1).max(80),
  protocol: z.enum(["sru"]).default("sru"),
  baseUrl: z.string().url().max(300),
  version: z.enum(["1.1", "1.2"]).default("1.1"),
  isbnIndex: z.string().min(1).max(40),
  titleIndex: z.string().min(1).max(40),
  authorIndex: z.string().min(1).max(40),
  lccnIndex: z.string().max(40).default(""),
  yearIndex: z.string().max(40).default(""),
  schema: z.string().min(1).max(40),
  enabled: z.boolean().default(true),
  sortOrder: z.number().int().min(0).max(999).default(100),
});

export type CopySource = {
  id: string;
  code: string;
  name: string;
  protocol: "sru";
  baseUrl: string;
  version: "1.1" | "1.2";
  isbnIndex: string;
  titleIndex: string;
  authorIndex: string;
  lccnIndex: string;
  yearIndex: string;
  schema: string;
  enabled: boolean;
  sortOrder: number;
};

export const copySourceSchema = copySourceRawSchema.transform((raw): CopySource => ({
  ...raw,
  id: raw.id?.trim() || slugifyId(raw.name),
  code: raw.code?.trim() || defaultCode(raw.name),
}));

export const defaultCopySources: CopySource[] = [
  {
    id: "loc",
    code: "DLC",
    name: "Library of Congress",
    protocol: "sru",
    baseUrl: "https://lx2.loc.gov/sru/lcdb",
    version: "1.1",
    isbnIndex: "bath.isbn",
    titleIndex: "bath.title",
    authorIndex: "bath.author",
    lccnIndex: "bath.lccn",
    yearIndex: "dc.date",
    schema: "marcxml",
    enabled: true,
    sortOrder: 1,
  },
  {
    id: "k10plus",
    code: "DE-627",
    name: "K10plus / GVK",
    protocol: "sru",
    baseUrl: "https://sru.k10plus.de/gvk",
    version: "1.1",
    isbnIndex: "pica.isb",
    titleIndex: "pica.tit",
    authorIndex: "pica.aut",
    lccnIndex: "pica.lcn",
    yearIndex: "pica.jah",
    schema: "marcxml",
    enabled: true,
    sortOrder: 2,
  },
  {
    id: "dnb",
    code: "DE-101",
    name: "Deutsche Nationalbibliothek",
    protocol: "sru",
    baseUrl: "https://services.dnb.de/sru/dnb",
    version: "1.1",
    isbnIndex: "dnb.num",
    titleIndex: "dnb.tit",
    authorIndex: "dnb.per",
    lccnIndex: "",
    yearIndex: "dnb.jhr",
    schema: "MARC21-xml",
    enabled: true,
    sortOrder: 3,
  },
];

export const defaultCopySource: CopySource = defaultCopySources[0]!;

/** COPY-13: parses instance copy_sources JSON (including legacy 6-field entries) and sorts by sortOrder. */
export function parseCopySources(raw: string | null | undefined): CopySource[] {
  if (!raw || !raw.trim()) return defaultCopySources;
  try {
    const parsed = z.array(copySourceSchema).safeParse(JSON.parse(raw));
    if (!parsed.success || parsed.data.length === 0) return defaultCopySources;
    return parsed.data
      .map((source, index) => ({
        ...source,
        sortOrder: source.sortOrder === 100 ? index + 1 : source.sortOrder,
      }))
      .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
  } catch {
    return defaultCopySources;
  }
}

export type CopySearchInput = {
  q?: string;
  title?: string;
  author?: string;
  year?: string;
  isbn?: string;
  lccn?: string;
};

export type NormalisedCopyQuery =
  | { kind: "isbn"; isbn: string; raw: string }
  | { kind: "lccn"; lccn: string; raw: string }
  | { kind: "bibliographic"; title: string; author: string; year: string; raw: string }
  | { kind: "empty"; raw: string };

const LCCN_PATTERN = /^(?:[a-z]{1,3}\s*)?\d{2,4}-?\d{4,6}$/i;

/** COPY-6, COPY-10: classify scanned ISBN, LCCN, or older-book title/author/year search. */
export function normaliseCopyQuery(input: CopySearchInput): NormalisedCopyQuery {
  const explicitIsbn = digitsOnlyIsbn(input.isbn ?? "");
  if (explicitIsbn && (isIsbn(explicitIsbn) || explicitIsbn.length === 10 || explicitIsbn.length === 13)) {
    return { kind: "isbn", isbn: explicitIsbn, raw: input.isbn?.trim() || explicitIsbn };
  }
  const explicitLccn = (input.lccn ?? "").trim();
  if (explicitLccn) {
    return { kind: "lccn", lccn: explicitLccn.replace(/\s+/g, ""), raw: explicitLccn };
  }

  const q = (input.q ?? "").trim();
  const author = (input.author ?? "").trim();
  let year = (input.year ?? "").trim().match(/\b(1[4-9]\d{2}|20\d{2})\b/)?.[1] ?? "";
  let title = (input.title ?? "").trim();

  if (q && !title && !author) {
    const qDigits = digitsOnlyIsbn(q);
    if (isIsbn(qDigits) || (qDigits.length >= 10 && /^\d{9,12}[\dXx]$/.test(qDigits))) {
      return { kind: "isbn", isbn: qDigits, raw: q };
    }
    if (LCCN_PATTERN.test(q) && !/^\d{4}$/.test(q)) {
      return { kind: "lccn", lccn: q.replace(/\s+/g, ""), raw: q };
    }
  }

  if (!title && q) {
    title = q;
  }
  if (!year && title) {
    const trailingYear = title.match(/^(.*?)\s+(1[4-9]\d{2}|20\d{2})$/);
    if (trailingYear && trailingYear[1]?.trim()) {
      title = trailingYear[1].trim();
      year = trailingYear[2] ?? "";
    }
  }
  if (!title && !author && !year) {
    return { kind: "empty", raw: q };
  }
  return { kind: "bibliographic", title, author, year, raw: q || [title, author, year].filter(Boolean).join(" ") };
}

function cleanCqlTerm(value: string): string {
  return value.replaceAll('"', "").replace(/\s+/g, " ").trim();
}

/** COPY-10, COPY-11: build a CQL query string for a configured SRU source. */
export function buildCqlQuery(query: NormalisedCopyQuery, source: CopySource): string | null {
  if (query.kind === "empty") return null;
  if (query.kind === "isbn") {
    const term = cleanCqlTerm(query.isbn);
    return term ? `${source.isbnIndex}="${term}"` : null;
  }
  if (query.kind === "lccn") {
    if (!source.lccnIndex) return null;
    const term = cleanCqlTerm(query.lccn);
    return term ? `${source.lccnIndex}="${term}"` : null;
  }
  const clauses: string[] = [];
  const title = cleanCqlTerm(query.title);
  const author = cleanCqlTerm(query.author);
  const year = cleanCqlTerm(query.year);
  if (title) clauses.push(`${source.titleIndex}="${title}"`);
  if (author) clauses.push(`${source.authorIndex}="${author}"`);
  if (year && source.yearIndex) clauses.push(`${source.yearIndex}="${year}"`);
  if (clauses.length === 0) return null;
  return clauses.join(" and ");
}

export type RecordQuality = {
  hasLcCallNumber: boolean;
  hasSubjects: boolean;
  fieldCount: number;
  callNumber: string;
  score: number;
};

/** COPY-8: quality markers and ranking score (050/090 + 6XX go first). */
export function recordQuality(marc: MarcRecord): RecordQuality {
  const extracted = extractRecord(marc);
  const hasLcCallNumber = Boolean(
    fieldsWithTag(marc, "050").some((f) => subfield(f, "a").trim()) ||
    fieldsWithTag(marc, "090").some((f) => subfield(f, "a").trim()),
  );
  const hasSubjects = marc.fields.some((field) => /^6/.test(tagOf(field)) && Boolean(subfield(field, "a").trim()));
  const fieldCount = marc.fields.length;
  const tier = (hasLcCallNumber && hasSubjects ? 3000 : hasLcCallNumber ? 2000 : hasSubjects ? 1000 : 0);
  return {
    hasLcCallNumber,
    hasSubjects,
    fieldCount,
    callNumber: extracted.callNumber,
    score: tier + Math.min(fieldCount, 999),
  };
}

export type SourceRef = {
  id: string;
  code: string;
  name: string;
  sortOrder: number;
};

export type SourceHit = {
  source: SourceRef;
  title: string;
  author: string;
  isbn: string;
  marc: MarcRecord;
};

export type RankedCandidate = {
  key: string;
  title: string;
  author: string;
  publisher: string;
  pubYear: string;
  edition: string;
  isbns: string[];
  lccn: string;
  callNumber: string;
  sources: { id: string; code: string; name: string }[];
  primarySource: { id: string; code: string; name: string };
  quality: RecordQuality;
  marc: MarcRecord;
  marcText: string;
};

function candidateDedupKeys(marc: MarcRecord, extracted: ReturnType<typeof extractRecord>): string[] {
  const keys: string[] = [];
  for (const isbn of extracted.isbns) {
    for (const form of isbnIndexForms(isbn)) {
      keys.push(`isbn:${form}`);
    }
    if (isbn) keys.push(`isbn:${isbn}`);
  }
  const raw020 = fieldsWithTag(marc, "020").map((f) => digitsOnlyIsbn(subfield(f, "a"))).filter(Boolean);
  for (const isbn of raw020) {
    keys.push(`isbn:${isbn}`);
  }
  const lccn = extracted.lccn.replace(/\s+/g, "").toLowerCase();
  if (lccn) keys.push(`lccn:${lccn}`);
  return [...new Set(keys)];
}

/** COPY-8: merge hits sharing ISBN or LCCN and sort records with 050/090 + 6XX first. */
export function deduplicateAndRankHits(hits: SourceHit[]): RankedCandidate[] {
  type Bucket = {
    keys: Set<string>;
    entries: { hit: SourceHit; extracted: ReturnType<typeof extractRecord>; quality: RecordQuality }[];
  };
  const buckets: Bucket[] = [];

  for (const hit of hits) {
    const extracted = extractRecord(hit.marc);
    const quality = recordQuality(hit.marc);
    const keys = candidateDedupKeys(hit.marc, extracted);
    const existing = keys.length > 0 ? buckets.find((bucket) => keys.some((key) => bucket.keys.has(key))) : undefined;
    if (existing) {
      for (const key of keys) existing.keys.add(key);
      existing.entries.push({ hit, extracted, quality });
    } else {
      buckets.push({
        keys: new Set(keys),
        entries: [{ hit, extracted, quality }],
      });
    }
  }

  const ranked = buckets.map((bucket, index): { candidate: RankedCandidate; sortOrder: number } => {
    const sorted = bucket.entries.slice().sort(
      (a, b) => b.quality.score - a.quality.score || a.hit.source.sortOrder - b.hit.source.sortOrder,
    );
    const best = sorted[0]!;
    const seenSourceIds = new Set<string>();
    const sources: { id: string; code: string; name: string }[] = [];
    for (const entry of sorted) {
      if (seenSourceIds.has(entry.hit.source.id)) continue;
      seenSourceIds.add(entry.hit.source.id);
      sources.push({ id: entry.hit.source.id, code: entry.hit.source.code, name: entry.hit.source.name });
    }
    return {
      sortOrder: best.hit.source.sortOrder,
      candidate: {
        key: [...bucket.keys][0] ?? `hit-${index}`,
        title: best.extracted.title || best.hit.title || "Untitled",
        author: best.extracted.author || best.hit.author,
        publisher: best.extracted.publisher,
        pubYear: best.extracted.pubYear,
        edition: best.extracted.edition,
        isbns: best.extracted.isbns,
        lccn: best.extracted.lccn,
        callNumber: best.quality.callNumber,
        sources,
        primarySource: { id: best.hit.source.id, code: best.hit.source.code, name: best.hit.source.name },
        quality: best.quality,
        marc: best.hit.marc,
        marcText: marcToLines(best.hit.marc),
      },
    };
  });

  return ranked
    .sort((a, b) => b.candidate.quality.score - a.candidate.quality.score || a.sortOrder - b.sortOrder)
    .map((entry) => entry.candidate);
}

/** COPY-9: strip source local fields (9XX, 852) and move 001/003 into 035 $a (code)control. */
export function cleanImportedMarc(marc: MarcRecord, sourceCode: string): MarcRecord {
  let control001 = "";
  let control003 = "";
  const kept: MarcField[] = [];

  for (const field of marc.fields) {
    const tag = tagOf(field);
    const value = Object.values(field)[0];
    if (tag === "001") {
      if (typeof value === "string") control001 = value.trim();
      continue;
    }
    if (tag === "003") {
      if (typeof value === "string") control003 = value.trim();
      continue;
    }
    if (tag === "852" || /^9\d\d$/.test(tag)) {
      continue;
    }
    kept.push(field);
  }

  if (control001) {
    const prefix = (control003 || sourceCode || "COPY").trim();
    const value035 = `(${prefix})${control001}`;
    const alreadyHas035 = kept.some((field) => tagOf(field) === "035" && subfield(field, "a").trim() === value035);
    if (!alreadyHas035) {
      const insertAt = kept.findIndex((field) => tagOf(field) > "035");
      const newField: MarcField = { "035": { ind1: " ", ind2: " ", subfields: [{ a: value035 }] } };
      if (insertAt === -1) kept.push(newField);
      else kept.splice(insertAt, 0, newField);
    }
  }

  return { leader: marc.leader || "00000nam a2200000 i 4500", fields: kept };
}

export function formatCopyRevisionSource(sourceName: string): string {
  const clean = sourceName.trim();
  return clean ? `Copied from ${clean}` : "copy cataloguing";
}

/** Staff search sliding-window rate limiter (~30 searches/min per staff user). */
export function createRateLimiter(options: { limit?: number; windowMs?: number } = {}) {
  const limit = options.limit ?? 30;
  const windowMs = options.windowMs ?? 60_000;
  const buckets = new Map<string, number[]>();

  return {
    check(key: string, nowMs: number = Date.now()): { allowed: boolean; remaining: number; retryAfterSeconds: number } {
      const cutoff = nowMs - windowMs;
      const recent = (buckets.get(key) ?? []).filter((ts) => ts > cutoff);
      if (recent.length >= limit) {
        buckets.set(key, recent);
        const oldest = recent[0] ?? nowMs;
        const retryAfterSeconds = Math.max(1, Math.ceil((oldest + windowMs - nowMs) / 1000));
        return { allowed: false, remaining: 0, retryAfterSeconds };
      }
      recent.push(nowMs);
      buckets.set(key, recent);
      return { allowed: true, remaining: Math.max(0, limit - recent.length), retryAfterSeconds: 0 };
    },
  };
}
