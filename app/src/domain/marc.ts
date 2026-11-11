/** MARC-in-JSON, the stored form of a bibliographic or authority record. */

import { isbnIndexForms } from "./isbn.ts";
import { sortKey } from "./text.ts";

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

export function marcXmlToRecord(xml: string): MarcRecord {
  const leader = xml.match(/<leader>([^<]*)<\/leader>/)?.[1] ?? EMPTY_LEADER;
  const fields: MarcField[] = [];
  for (const match of xml.matchAll(/<datafield tag="([^"]+)" ind1="([^"]*)" ind2="([^"]*)">([\s\S]*?)<\/datafield>/g)) {
    const subfieldList: MarcSubfield[] = [];
    for (const sub of match[4]!.matchAll(/<subfield code="([^"]+)">([^<]*)<\/subfield>/g)) {
      subfieldList.push({ [sub[1] ?? ""]: sub[2] ?? "" });
    }
    fields.push({ [match[1] ?? ""]: { ind1: match[2] || " ", ind2: match[3] || " ", subfields: subfieldList } });
  }
  return { leader, fields };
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

export function extractRecord(record: MarcRecord): ExtractedRecord {
  const titleProper = first(record, "245", "a").replace(/[:/]\s*$/, "");
  const subtitle = first(record, "245", "b").replace(/[:/]\s*$/, "");
  const title = [titleProper, subtitle].filter(Boolean).join(" : ");
  const author = first(record, "100", "a").replace(/[,.]\s*$/, "") || first(record, "110", "a");
  const publisher = first(record, "264", "b") || first(record, "260", "b");
  const yearSource = first(record, "264", "c") || first(record, "260", "c");
  const pubYear = yearSource.match(/\d{4}/)?.[0] ?? "";
  const isbns = fieldsWithTag(record, "020").flatMap((field) => isbnIndexForms(subfield(field, "a")));
  const classNumber = first(record, "050", "a");
  const cutter = first(record, "050", "b");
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

export function authorityLinks(record: MarcRecord): AuthorityLink[] {
  const links: AuthorityLink[] = [];
  record.fields.forEach((field, fieldIndex) => {
    const tag = tagOf(field);
    if (!/^(1|6|7)\d\d$/.test(tag)) return;
    const authorityId = subfield(field, "9").trim();
    if (authorityId) links.push({ tag, fieldIndex, authorityId });
  });
  return links;
}

export type QuickForm = {
  title: string;
  author: string;
  isbn: string;
  edition: string;
  publisher: string;
  pubYear: string;
  extent: string;
  series: string;
  note: string;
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
  if (form.isbn.trim()) push("020", " ", " ", [["a", form.isbn.trim()]]);
  if (form.lcClass.trim() || form.lcCutter.trim()) {
    push("050", " ", "4", [
      ["a", form.lcClass.trim()],
      ["b", form.lcCutter.trim()],
    ]);
  }
  if (form.dewey.trim()) push("082", " ", "4", [["a", form.dewey.trim()]]);
  if (form.author.trim()) push("100", "1", " ", [["a", form.author.trim()]]);
  push("245", form.author.trim() ? "1" : "0", "0", [["a", form.title.trim()]]);
  if (form.edition.trim()) push("250", " ", " ", [["a", form.edition.trim()]]);
  if (form.publisher.trim() || form.pubYear.trim()) {
    push("264", " ", "1", [
      ["b", form.publisher.trim()],
      ["c", form.pubYear.trim()],
    ]);
  }
  if (form.extent.trim()) push("300", " ", " ", [["a", form.extent.trim()]]);
  if (form.series.trim()) push("490", "0", " ", [["a", form.series.trim()]]);
  if (form.note.trim()) push("500", " ", " ", [["a", form.note.trim()]]);
  if (form.summary.trim()) push("520", " ", " ", [["a", form.summary.trim()]]);
  for (const subject of form.subjects) {
    if (subject.trim()) push("650", " ", "0", [["a", subject.trim()]]);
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
