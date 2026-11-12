/**
 * KOHA-1: a Koha MARCXML collection becomes bibliographic records, copies, and authorities.
 * 999 $c is the biblionumber, 952 is a copy, and an authority's 001 is its Koha authid.
 * $9 stays the Koha authid until load, when new authority ids exist.
 */

import { lcSortKey } from "./call-number.ts";
import {
  authorityLinks,
  extractRecord,
  fieldsWithTag,
  headingText,
  normaliseHeading,
  subfield,
  tagOf,
  type ExtractedRecord,
  type MarcField,
  type MarcRecord,
} from "./marc.ts";

export type ImportedRecord = {
  kohaBiblionumber: number | null;
  authorityIds: string[];
  marc: MarcRecord;
  extracted: ExtractedRecord;
};

export type ImportedItem = {
  kohaItemnumber: number | null;
  kohaBiblionumber: number | null;
  barcode: string;
  homeBranch: string;
  currentBranch: string;
  callNumber: string;
  callNumberSort: string;
  itemType: string;
  collection: string;
  location: string;
  enumchron: string;
  copyNumber: string;
  notForLoan: number;
  lost: number;
  withdrawn: number;
  damaged: number;
  publicNote: string;
  staffNote: string;
  dateAcquired: string;
  totalLoans: number;
};

export type ImportedAuthority = {
  kohaAuthid: number | null;
  type: string;
  heading: string;
  headingNorm: string;
  marc: MarcRecord;
};

export type MarcImportProblem = { check: string; ids: string[] };

export type MarcImportReport = {
  records: number;
  items: number;
  authorities: number;
  authorityLinks: number;
  unresolvedLinks: number;
  orphanAuthorities: number;
  problems: MarcImportProblem[];
};

export type KohaMarcImport = {
  records: ImportedRecord[];
  items: ImportedItem[];
  authorities: ImportedAuthority[];
  report: MarcImportReport;
};

const TYPE_FROM_TAG: Record<string, string> = {
  "100": "PERSO_NAME",
  "110": "CORPO_NAME",
  "111": "MEETI_NAME",
  "130": "UNIF_TITLE",
  "148": "CHRON_TERM",
  "150": "TOPIC_TERM",
  "151": "GEOGR_NAME",
  "155": "GENRE/FORM",
};

function wholeNumber(value: string): number | null {
  const trimmed = value.trim();
  if (!/^-?\d+$/.test(trimmed)) return null;
  return Number(trimmed);
}

function control(record: MarcRecord, tag: string): string {
  const field = fieldsWithTag(record, tag)[0];
  if (!field) return "";
  const value = Object.values(field)[0];
  return typeof value === "string" ? value.trim() : "";
}

function isAuthority(record: MarcRecord): boolean {
  return record.leader[6] === "z";
}

function headingField(record: MarcRecord): MarcField | undefined {
  return record.fields.find((field) => /^1\d\d$/.test(tagOf(field)) && typeof Object.values(field)[0] !== "string");
}

function itemFrom952(field: MarcField, biblionumber: number | null): ImportedItem {
  const callNumber = subfield(field, "o").trim();
  return {
    kohaItemnumber: wholeNumber(subfield(field, "9")),
    kohaBiblionumber: biblionumber,
    barcode: subfield(field, "p").trim(),
    homeBranch: subfield(field, "a").trim(),
    currentBranch: subfield(field, "b").trim(),
    callNumber,
    callNumberSort: lcSortKey(callNumber),
    itemType: subfield(field, "y").trim(),
    collection: subfield(field, "8").trim(),
    location: subfield(field, "c").trim(),
    enumchron: subfield(field, "h").trim(),
    copyNumber: subfield(field, "t").trim(),
    notForLoan: wholeNumber(subfield(field, "7")) ?? 0,
    lost: wholeNumber(subfield(field, "1")) ?? 0,
    withdrawn: wholeNumber(subfield(field, "0")) ?? 0,
    damaged: wholeNumber(subfield(field, "4")) ?? 0,
    publicNote: subfield(field, "z").trim(),
    staffNote: subfield(field, "x").trim(),
    dateAcquired: subfield(field, "d").trim(),
    totalLoans: wholeNumber(subfield(field, "l")) ?? 0,
  };
}

function sortIds(ids: string[]): string[] {
  return [...new Set(ids)].sort((left, right) => left.localeCompare(right, "en", { numeric: true }));
}

function duplicates(ids: string[]): string[] {
  const counts = new Map<string, number>();
  for (const id of ids) counts.set(id, (counts.get(id) ?? 0) + 1);
  return sortIds([...counts.entries()].filter((entry) => entry[1] > 1).map((entry) => entry[0]));
}

export function kohaMarcImport(records: MarcRecord[]): KohaMarcImport {
  const importedRecords: ImportedRecord[] = [];
  const items: ImportedItem[] = [];
  const authorities: ImportedAuthority[] = [];
  for (const record of records) {
    if (isAuthority(record)) {
      const heading = headingField(record);
      const text = heading ? headingText(heading) : "";
      const tag = heading ? tagOf(heading) : "";
      const coded = fieldsWithTag(record, "942")[0];
      authorities.push({
        kohaAuthid: wholeNumber(control(record, "001")),
        type: (coded ? subfield(coded, "a").trim() : "") || TYPE_FROM_TAG[tag] || "UNKNOWN",
        heading: text,
        headingNorm: normaliseHeading(text),
        marc: record,
      });
      continue;
    }
    const biblionumber = wholeNumber(subfield(fieldsWithTag(record, "999")[0] ?? {}, "c"));
    importedRecords.push({
      kohaBiblionumber: biblionumber,
      authorityIds: authorityLinks(record).map((link) => link.authorityId),
      marc: record,
      extracted: extractRecord(record),
    });
    for (const field of fieldsWithTag(record, "952")) items.push(itemFrom952(field, biblionumber));
  }

  const problems: MarcImportProblem[] = [];
  const missingBiblionumber = importedRecords.flatMap((row, index) => (row.kohaBiblionumber == null ? [`record-${index + 1}`] : []));
  if (missingBiblionumber.length > 0) problems.push({ check: "biblionumber-missing", ids: missingBiblionumber });
  const duplicateBiblionumber = duplicates(
    importedRecords.flatMap((row) => (row.kohaBiblionumber == null ? [] : [String(row.kohaBiblionumber)])),
  );
  if (duplicateBiblionumber.length > 0) problems.push({ check: "biblionumber-duplicate", ids: duplicateBiblionumber });
  const missingBarcode = items.flatMap((item, index) => (item.barcode ? [] : [item.kohaItemnumber == null ? `item-${index + 1}` : String(item.kohaItemnumber)]));
  if (missingBarcode.length > 0) problems.push({ check: "barcode-missing", ids: sortIds(missingBarcode) });
  const duplicateBarcode = duplicates(items.flatMap((item) => (item.barcode ? [item.barcode] : [])));
  if (duplicateBarcode.length > 0) problems.push({ check: "barcode-duplicate", ids: duplicateBarcode });
  const missingAuthid = authorities.flatMap((row, index) => (row.kohaAuthid == null ? [`authority-${index + 1}`] : []));
  if (missingAuthid.length > 0) problems.push({ check: "authid-missing", ids: missingAuthid });
  const duplicateAuthid = duplicates(authorities.flatMap((row) => (row.kohaAuthid == null ? [] : [String(row.kohaAuthid)])));
  if (duplicateAuthid.length > 0) problems.push({ check: "authid-duplicate", ids: duplicateAuthid });

  const authids = new Set(authorities.flatMap((row) => (row.kohaAuthid == null ? [] : [String(row.kohaAuthid)])));
  const linked = importedRecords.flatMap((row) => row.authorityIds);
  const unresolved = sortIds(linked.filter((id) => !authids.has(id)));
  if (unresolved.length > 0) problems.push({ check: "unresolved-links", ids: unresolved });
  const used = new Set(linked);
  const orphans = [...authids].filter((id) => !used.has(id)).length;

  return {
    records: importedRecords,
    items,
    authorities,
    report: {
      records: importedRecords.length,
      items: items.length,
      authorities: authorities.length,
      authorityLinks: linked.length,
      unresolvedLinks: unresolved.length,
      orphanAuthorities: orphans,
      problems,
    },
  };
}

/** Counts, and ids only where a check failed. Titles and headings stay out. */
export function formatMarcImport(report: MarcImportReport): string {
  const lines = [
    `records ${report.records}`,
    `items ${report.items}`,
    `authorities ${report.authorities}`,
    `authority-links ${report.authorityLinks}`,
    `unresolved-links ${report.unresolvedLinks}`,
    `orphan-authorities ${report.orphanAuthorities}`,
  ];
  for (const problem of report.problems) lines.push(`problem ${problem.check} ${problem.ids.join(" ")}`.trimEnd());
  lines.push(report.problems.length === 0 ? "ok" : "failed");
  return `${lines.join("\n")}\n`;
}
