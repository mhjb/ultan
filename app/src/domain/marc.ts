/** MARC-in-JSON, the stored form of a bibliographic or authority record. */

import { z } from "zod";
import { isbnIndexForms } from "./isbn.ts";
import { normaliseForSearch, sortKey } from "./text.ts";

export type MarcSubfield = Record<string, string>;

export type MarcDataField = {
  subfields: MarcSubfield[];
  ind1: string;
  ind2: string;
};

export type MarcField = Record<string, string | MarcDataField>;

export type MarcRecord = {
  leader: string;
  fields: MarcField[];
};

export const marcDataFieldSchema = z.object({
  ind1: z.string().max(1),
  ind2: z.string().max(1),
  subfields: z.array(z.record(z.string().min(1).max(2), z.string())),
});

export const marcFieldSchema = z.record(
  z.string().regex(/^\d{3}$/),
  z.union([z.string(), marcDataFieldSchema]),
);

export const marcRecordSchema = z.object({
  leader: z.string().max(64),
  fields: z.array(marcFieldSchema).max(500),
});

export type ExtractedRecord = {
  title: string;
  titleSort: string;
  author: string;
  authorSort: string;
  publisher: string;
  pubYear: string;
  edition: string;
  isbns: string[];
  lccn: string;
  lcClass: string;
  dewey: string;
  subjects: string[];
  series: string;
  notes: string;
  callNumber: string;
};

export type AuthorityLink = {
  tag: string;
  fieldIndex: number;
  authorityId: string;
};

const EMPTY_LEADER = "00000nam a2200000 i 4500";

export function emptyMarc(): MarcRecord {
  return { leader: EMPTY_LEADER, fields: [] };
}

function decodeXml(value: string): string {
  return value
    .replace(/&#(\d+);/g, (_, digits: string) => String.fromCodePoint(Number(digits)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, digits: string) => String.fromCodePoint(parseInt(digits, 16)))
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", "\"")
    .replaceAll("&apos;", "'")
    .replaceAll("&amp;", "&");
}

export function marcXmlToRecord(xml: string): MarcRecord {
  const leader = decodeXml(xml.match(/<(?:\w+:)?leader>([^<]*)<\/(?:\w+:)?leader>/)?.[1] ?? EMPTY_LEADER);
  const fields: MarcField[] = [];
  for (const match of xml.matchAll(/<(?:\w+:)?(controlfield|datafield)\b([^>]*)>([\s\S]*?)<\/(?:\w+:)?\1>/g)) {
    const attrs = match[2] ?? "";
    const tagMatch = /\btag=(["'])([^"']+)\1/.exec(attrs);
    const tag = tagMatch?.[2] ?? "";
    if (!/^\d{3}$/.test(tag)) continue;
    const body = match[3] ?? "";
    if (match[1] === "controlfield") {
      fields.push({ [tag]: decodeXml(body) });
      continue;
    }
    const subfieldList: MarcSubfield[] = [];
    for (const sub of body.matchAll(/<(?:\w+:)?subfield\b[^>]*\bcode=(["'])([^"']+)\1[^>]*>([\s\S]*?)<\/(?:\w+:)?subfield>/g)) {
      subfieldList.push({ [sub[2] ?? ""]: decodeXml(sub[3] ?? "") });
    }
    const ind1 = (/\bind1=(["'])([^"']*)\1/.exec(attrs)?.[2] || " ").slice(0, 1);
    const ind2 = (/\bind2=(["'])([^"']*)\1/.exec(attrs)?.[2] || " ").slice(0, 1);
    fields.push({
      [tag]: {
        ind1,
        ind2,
        subfields: subfieldList,
      },
    });
  }
  return { leader, fields };
}

/** Every MARCXML record in a collection, bibliographic and authority alike. */
export function marcXmlCollection(xml: string): MarcRecord[] {
  return xml
    .split(/<(?:\w+:)?record(?=[\s>])/)
    .slice(1)
    .map((chunk) => marcXmlToRecord(`<record${chunk.split(/<\/(?:\w+:)?record>/)[0] ?? ""}</record>`));
}

export function subfields(field: MarcField): MarcSubfield[] {
  const value = Object.values(field)[0];
  if (!value || typeof value === "string") return [];
  return value.subfields;
}

export function tagOf(field: MarcField): string {
  return Object.keys(field)[0] ?? "";
}

export function indicators(field: MarcField): { ind1: string; ind2: string } {
  const value = Object.values(field)[0];
  if (!value || typeof value === "string") return { ind1: " ", ind2: " " };
  return { ind1: value.ind1 || " ", ind2: value.ind2 || " " };
}

export function subfield(field: MarcField, code: string): string {
  return subfields(field).find((entry) => entry[code] !== undefined)?.[code] ?? "";
}

export function fieldsWithTag(record: MarcRecord, tag: string): MarcField[] {
  return record.fields.filter((field) => tagOf(field) === tag);
}

function first(record: MarcRecord, tag: string, code: string): string {
  const field = fieldsWithTag(record, tag)[0];
  return field ? subfield(field, code).trim() : "";
}

function joined(record: MarcRecord, tags: string[], codes: string[]): string {
  const parts: string[] = [];
  for (const field of record.fields) {
    if (!tags.includes(tagOf(field))) continue;
    for (const code of codes) {
      const value = subfield(field, code).trim();
      if (value) parts.push(value);
    }
  }
  return parts.join(" ");
}

/** The publication year coded in the 008 (positions 7 to 10), for records with no date in the 260 or 264. */
export function yearFrom008(record: MarcRecord): string {
  const field = fieldsWithTag(record, "008")[0];
  const value = field ? Object.values(field)[0] : "";
  return typeof value === "string" ? (/^.{7}([12]\d{3})/.exec(value)?.[1] ?? "") : "";
}

export function extractRecord(record: MarcRecord): ExtractedRecord {
  const titleProper = first(record, "245", "a").replace(/[:/]\s*$/, "").trim();
  const subtitle = first(record, "245", "b").replace(/[:/]\s*$/, "").trim();
  const title = [titleProper, subtitle].filter(Boolean).join(": ");
  const author = first(record, "100", "a").replace(/[,.]\s*$/, "") || first(record, "110", "a");
  const publisher = first(record, "264", "b") || first(record, "260", "b");
  const yearSource = first(record, "264", "c") || first(record, "260", "c");
  const pubYear = yearSource.match(/\d{4}/)?.[0] ?? yearFrom008(record);
  const isbns = fieldsWithTag(record, "020").flatMap((field) => isbnIndexForms(subfield(field, "a")));
  const classNumber = first(record, "050", "a") || first(record, "090", "a");
  const cutter = first(record, "050", "a") ? first(record, "050", "b") : first(record, "090", "b");
  const subjects = record.fields
    .filter((field) => /^6/.test(tagOf(field)))
    .map((field) =>
      subfields(field)
        .filter((entry) => /^[a-z]$/.test(Object.keys(entry)[0] ?? ""))
        .map((entry) => Object.values(entry)[0]?.replace(/[.]$/, "").trim() ?? "")
        .filter(Boolean)
        .join(" -- "),
    )
    .filter(Boolean);
  const notes = joined(record, ["500", "520"], ["a"]);
  return {
    title,
    titleSort: sortKey(title),
    author,
    authorSort: sortKey(author),
    publisher: publisher.replace(/[,:]\s*$/, ""),
    pubYear,
    edition: first(record, "250", "a"),
    isbns: [...new Set(isbns)],
    lccn: first(record, "010", "a").replace(/\s+/g, ""),
    lcClass: classNumber.match(/^[A-Za-z]+/)?.[0]?.toUpperCase() ?? "",
    dewey: first(record, "082", "a"),
    subjects,
    series: first(record, "490", "a"),
    notes,
    callNumber: [classNumber, cutter].filter(Boolean).join(" ").trim(),
  };
}

/** Koha stores an authid in $9 on name, subject, and series fields. 952 $9 is an item number, so 9xx stays out. */
export function authorityLinks(record: MarcRecord): AuthorityLink[] {
  const links: AuthorityLink[] = [];
  record.fields.forEach((field, fieldIndex) => {
    const tag = tagOf(field);
    if (!/^(1|4|6|7|8)\d\d$/.test(tag)) return;
    const authorityId = subfield(field, "9").trim();
    if (authorityId) links.push({ tag, fieldIndex, authorityId });
  });
  return links;
}

export type QuickForm = {
  title: string;
  subtitle?: string;
  statementOfResponsibility?: string;
  author: string;
  contributors?: { name: string; role?: string }[];
  isbn: string;
  lccn?: string;
  edition: string;
  place?: string;
  publisher: string;
  pubYear: string;
  extent: string;
  series: string;
  seriesNumber?: string;
  note: string;
  note588?: string;
  summary: string;
  subjects: string[];
  lcClass: string;
  lcCutter: string;
  dewey: string;
};

export function marcFromQuickForm(form: QuickForm): MarcRecord {
  const fields: MarcField[] = [];
  const push = (tag: string, ind1: string, ind2: string, pairs: [string, string][]) => {
    const present = pairs.filter(([, value]) => value.trim());
    if (present.length === 0) return;
    fields.push({
      [tag]: {
        ind1,
        ind2,
        subfields: present.map(([code, value]) => ({ [code]: value.trim() })),
      },
    });
  };
  if (form.lccn?.trim()) push("010", " ", " ", [["a", form.lccn.trim()]]);
  if (form.isbn.trim()) push("020", " ", " ", [["a", form.isbn.trim()]]);
  if (form.lcClass.trim() || form.lcCutter.trim()) {
    push("050", " ", "4", [
      ["a", form.lcClass.trim()],
      ["b", form.lcCutter.trim()],
    ]);
  }
  if (form.dewey.trim()) push("082", " ", "4", [["a", form.dewey.trim()]]);
  if (form.author.trim()) push("100", "1", " ", [["a", form.author.trim()]]);
  push("245", form.author.trim() ? "1" : "0", "0", [
    ["a", form.title.trim()],
    ["b", form.subtitle?.trim() ?? ""],
    ["c", form.statementOfResponsibility?.trim() ?? ""],
  ]);
  if (form.edition.trim()) push("250", " ", " ", [["a", form.edition.trim()]]);
  if (form.place?.trim() || form.publisher.trim() || form.pubYear.trim()) {
    push("264", " ", "1", [
      ["a", form.place?.trim() ?? ""],
      ["b", form.publisher.trim()],
      ["c", form.pubYear.trim()],
    ]);
  }
  if (form.extent.trim()) push("300", " ", " ", [["a", form.extent.trim()]]);
  if (form.series.trim() || form.seriesNumber?.trim()) {
    push("490", "0", " ", [
      ["a", form.series.trim()],
      ["v", form.seriesNumber?.trim() ?? ""],
    ]);
  }
  if (form.note.trim()) push("500", " ", " ", [["a", form.note.trim()]]);
  if (form.summary.trim()) push("520", " ", " ", [["a", form.summary.trim()]]);
  if (form.note588?.trim()) push("588", " ", " ", [["a", form.note588.trim()]]);
  for (const subject of form.subjects) {
    if (subject.trim()) push("650", " ", "0", [["a", subject.trim()]]);
  }
  for (const contributor of form.contributors ?? []) {
    if (contributor.name.trim()) {
      push("700", "1", " ", [
        ["a", contributor.name.trim()],
        ["e", contributor.role?.trim() ?? ""],
      ]);
    }
  }
  return { leader: EMPTY_LEADER, fields };
}

const LOCAL_TAG = /^(590|9\d\d)$/;

/** COPY-2: an imported record replaces the bibliography and keeps local 590 and 9XX fields. */
export function overlayMarc(local: MarcRecord, incoming: MarcRecord): MarcRecord {
  const kept = local.fields.filter((field) => LOCAL_TAG.test(tagOf(field)));
  const imported = incoming.fields.filter((field) => !LOCAL_TAG.test(tagOf(field)));
  return { leader: incoming.leader || local.leader, fields: [...imported, ...kept] };
}

export function headingText(field: MarcField): string {
  return subfields(field)
    .filter((entry) => {
      const code = Object.keys(entry)[0] ?? "";
      return code !== "9" && code !== "0";
    })
    .map((entry) => Object.values(entry)[0] ?? "")
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}

export function marcToLines(record: MarcRecord): string {
  const lines = [`LDR ${record.leader}`];
  for (const field of record.fields) {
    const tag = tagOf(field);
    const value = Object.values(field)[0];
    if (typeof value === "string") {
      lines.push(`${tag} ${value}`);
      continue;
    }
    if (!value) continue;
    const subs = value.subfields
      .map((entry) => {
        const code = Object.keys(entry)[0] ?? "";
        return `$${code} ${entry[code] ?? ""}`;
      })
      .join(" ");
    lines.push(`${tag} ${value.ind1}${value.ind2} ${subs}`.trimEnd());
  }
  return lines.join("\n");
}

export function marcFromLines(text: string): { ok: true; record: MarcRecord } | { ok: false; error: string } {
  let leader = EMPTY_LEADER;
  const fields: MarcField[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith("LDR ")) {
      leader = line.slice(4);
      continue;
    }
    const match = /^(\d{3}) (.*)$/.exec(line);
    if (!match) return { ok: false, error: "A field must start with a three-digit tag." };
    const tag = match[1] ?? "";
    const rest = match[2] ?? "";
    if (Number(tag) < 10) {
      fields.push({ [tag]: rest });
      continue;
    }
    const body = rest.slice(2).trim();
    const subfieldList: MarcSubfield[] = [];
    for (const part of body.split("$").slice(1)) {
      const code = part[0] ?? "";
      if (!/^[a-z0-9]$/i.test(code)) return { ok: false, error: `${tag} has a subfield that is not a single character.` };
      subfieldList.push({ [code]: part.slice(1).trim() });
    }
    if (subfieldList.length === 0) return { ok: false, error: `${tag} needs a subfield.` };
    fields.push({ [tag]: { ind1: rest[0] || " ", ind2: rest[1] || " ", subfields: subfieldList } });
  }
  const title = fields.find((field) => tagOf(field) === "245");
  if (!title || !subfield(title, "a").trim()) return { ok: false, error: "A 245 $a title is required." };
  return { ok: true, record: { leader, fields } };
}

export function duplicateWarning(
  records: { id: number; title: string; author: string; isbns: string[]; lccn?: string }[],
  candidate: { id: number; title: string; author: string; isbns: string[]; lccn?: string },
): string | null {
  const key = (title: string, author: string) => normaliseForSearch(`${title} ${author}`);
  const normLccn = (value: string | undefined) => (value ?? "").replace(/\s+/g, "").toLowerCase();
  const mine = key(candidate.title, candidate.author);
  const myLccn = normLccn(candidate.lccn);
  for (const record of records) {
    if (record.id === candidate.id) continue;
    if (candidate.isbns.some((isbn) => isbn && record.isbns.includes(isbn))) return `ISBN already on record ${record.id}.`;
    if (myLccn && normLccn(record.lccn) === myLccn) return `LCCN already on record ${record.id}.`;
    if (mine && key(record.title, record.author) === mine) return `Title and author already on record ${record.id}.`;
  }
  return null;
}

/** AUTH-3: an unmatched heading that normalises to exactly one authority gains its id in $9. */
export function linkExactHeadings(record: MarcRecord, authorities: { id: number; headingNorm: string }[]): MarcRecord {
  const fields = record.fields.map((field) => {
    const tag = tagOf(field);
    // Name, subject, and series (440, 830) headings; other 4XX/8XX stay out.
    if (!/^(1|6|7)\d\d$|^440$|^830$/.test(tag) || subfield(field, "9")) return field;
    const matches = authorities.filter((authority) => authority.headingNorm === normaliseHeading(headingText(field)));
    if (matches.length !== 1) return field;
    const value = Object.values(field)[0];
    if (!value || typeof value === "string") return field;
    return { [tag]: { ...value, subfields: [...value.subfields, { "9": String(matches[0]!.id) }] } };
  });
  return { ...record, fields };
}

/** AUTH-3: case, punctuation, diacritics, and fuller-form $q do not affect a match. */
export function normaliseHeading(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/\$q\b[^$]*/g, "")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}
