/** OPAC record page display (UX-133–142). Pure formatting over MARC and copy rows. */

import { digitsOnlyIsbn } from "./isbn.ts";
import type { MarcRecord } from "./marc.ts";
import { fieldsWithTag, subfield } from "./marc.ts";
import { displayAuthor, displayTitle } from "./text.ts";

export type OpacHolding = {
  callNumber: string;
  branch: string;
  status: string;
  dueAt: string | null;
  location: string;
};

export type RecordContributor = {
  heading: string;
  role?: string;
  primary: boolean;
};

export type BylineAuthorLink = {
  heading: string;
  display: string;
};

const RELATOR_PHRASES: Record<string, string> = {
  ed: "edited by",
  editor: "edited by",
  editors: "edited by",
  tr: "translated by",
  translator: "translated by",
  comp: "compiled by",
  compiler: "compiled by",
};

function firstSubfield(record: MarcRecord, tag: string, code: string): string {
  const field = fieldsWithTag(record, tag)[0];
  return field ? subfield(field, code).trim() : "";
}

function relatorPhrase(code: string): string | undefined {
  const key = code.replace(/\.$/, "").trim().toLowerCase();
  if (!key) return undefined;
  if (RELATOR_PHRASES[key]) return RELATOR_PHRASES[key];
  if (/^ed/.test(key)) return "edited by";
  if (/^tr/.test(key)) return "translated by";
  return undefined;
}

function cleanName(value: string): string {
  return value.replace(/[,.]\s*$/, "").trim();
}

export function titleFieldsFromMarc(record: MarcRecord): { titleProper: string; subtitle: string } {
  const titleProper = firstSubfield(record, "245", "a").replace(/[:/]\s*$/, "").trim();
  const subtitle = firstSubfield(record, "245", "b").replace(/[:/]\s*$/, "").trim();
  return { titleProper, subtitle };
}

export function contributorsFromMarc(record: MarcRecord): RecordContributor[] {
  const out: RecordContributor[] = [];
  for (const tag of ["100", "110", "111"]) {
    for (const field of fieldsWithTag(record, tag)) {
      const name = cleanName(subfield(field, "a"));
      if (!name) continue;
      const role = subfield(field, "e").trim() || undefined;
      out.push({ heading: name, role, primary: true });
    }
  }
  for (const tag of ["700", "710", "711"]) {
    for (const field of fieldsWithTag(record, tag)) {
      const name = cleanName(subfield(field, "a"));
      if (!name) continue;
      const role = subfield(field, "e").trim() || undefined;
      out.push({ heading: name, role, primary: false });
    }
  }
  if (out.length === 0) return [];
  return out;
}

function joinNames(names: string[]): string {
  if (names.length === 0) return "";
  if (names.length === 1) return names[0]!;
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

export function bylineAuthorLinks(contributors: RecordContributor[]): {
  links: BylineAuthorLink[];
  suffix: string;
  detailAuthors: BylineAuthorLink[];
  roleSegments: { phrase: string; link: BylineAuthorLink }[];
} {
  const toLink = (c: RecordContributor): BylineAuthorLink => ({
    heading: c.heading,
    display: displayAuthor(c.heading),
  });
  const primaries = contributors.filter((c) => c.primary);
  const detailAuthors = contributors.map(toLink);
  const roleSegments: { phrase: string; link: BylineAuthorLink }[] = [];
  for (const c of contributors.filter((entry) => !entry.primary && entry.role)) {
    const phrase = relatorPhrase(c.role!) ?? c.role!.replace(/\.$/, "");
    roleSegments.push({ phrase, link: toLink(c) });
  }
  if (primaries.length === 0) {
    return { links: [], suffix: "", detailAuthors, roleSegments };
  }
  if (primaries.length > 3) {
    return {
      links: [toLink(primaries[0]!)],
      suffix: "and others",
      detailAuthors,
      roleSegments,
    };
  }
  return {
    links: primaries.map(toLink),
    suffix: "",
    detailAuthors,
    roleSegments,
  };
}

export function formatImprint(publisher: string, pubYear: string): string {
  const parts = [publisher.trim(), pubYear.trim()].filter(Boolean);
  return parts.join(", ");
}

export function sortIsbnsForDisplay(isbns: string[]): string[] {
  const unique = [...new Set(isbns.map((value) => digitsOnlyIsbn(value)).filter(Boolean))];
  const thirteen = unique.filter((value) => value.length === 13);
  const ten = unique.filter((value) => value.length === 10);
  return [...thirteen, ...ten];
}

export function recordDetailExtras(record: MarcRecord): { pages: string; language: string } {
  const pages = firstSubfield(record, "300", "a");
  const language = fieldsWithTag(record, "041")
    .map((field) => subfield(field, "a").trim())
    .filter(Boolean)
    .join(", ");
  return { pages, language };
}

export function shouldShowCopiesTable(holdings: OpacHolding[]): boolean {
  return holdings.length > 1;
}

function formatBranchList(codes: string[], label: (code: string) => string): string {
  const names = [...new Set(codes.map(label).filter(Boolean))];
  return joinNames(names);
}

function holdingStatusKind(holding: OpacHolding): "good" | "warning" | "critical" {
  if (holding.status === "available") return "good";
  if (holding.status === "not_for_loan") return "warning";
  return "critical";
}

function singleHoldingLine(holding: OpacHolding, label: (code: string) => string, formatDue: (iso: string) => string): string {
  let status: string;
  if (holding.status === "not_for_loan") status = "Reference — library use only";
  else if (holding.status === "on_loan" && holding.dueAt) status = `On loan, due ${formatDue(holding.dueAt)}`;
  else if (holding.status === "on_loan") status = "On loan";
  else if (holding.status === "on_hold") status = "On hold shelf";
  else if (holding.status === "available") status = "Available";
  else status = holding.status.replaceAll("_", " ");
  const parts = [status, label(holding.branch)];
  if (holding.callNumber.trim()) parts.push(holding.callNumber.trim());
  return parts.join(" · ");
}

export function availabilitySummary(
  holdings: OpacHolding[],
  label: (branchCode: string) => string,
  formatDue: (iso: string) => string,
): { text: string; statusKind: "good" | "warning" | "critical" } {
  if (holdings.length === 0) return { text: "No copies", statusKind: "warning" };
  if (holdings.length === 1) {
    const holding = holdings[0]!;
    return { text: singleHoldingLine(holding, label, formatDue), statusKind: holdingStatusKind(holding) };
  }
  const available = holdings.filter((h) => h.status === "available");
  const availableCount = available.length;
  if (availableCount > 0) {
    const branchLine = formatBranchList(holdings.map((h) => h.branch), label);
    const countPart = availableCount === holdings.length ? "Available" : `${availableCount} of ${holdings.length} available`;
    const callPart =
      availableCount === 1 && available[0]!.callNumber.trim() ? ` · ${available[0]!.callNumber.trim()}` : "";
    return {
      text: `${countPart} · ${branchLine}${callPart}`,
      statusKind: "good",
    };
  }
  const onHold = holdings.filter((h) => h.status === "on_hold");
  if (onHold.length === holdings.length) {
    return {
      text: `On hold shelf · ${formatBranchList(holdings.map((h) => h.branch), label)}`,
      statusKind: "critical",
    };
  }
  const onLoan = holdings.filter((h) => h.status === "on_loan");
  if (onLoan.length > 0) {
    const branchLine = formatBranchList(holdings.map((h) => h.branch), label);
    if (onLoan.length === 1 && onLoan[0]!.dueAt) {
      return {
        text: `On loan, due ${formatDue(onLoan[0]!.dueAt)} · ${branchLine}`,
        statusKind: "critical",
      };
    }
    return { text: `On loan · ${branchLine}`, statusKind: "critical" };
  }
  const first = holdings[0]!;
  return { text: singleHoldingLine(first, label, formatDue), statusKind: holdingStatusKind(first) };
}

export function recordPageTitle(titleProper: string, fallbackTitle: string): string {
  const proper = displayTitle(titleProper || fallbackTitle);
  return proper || "Untitled";
}

/** Safe return path for “Back to results” (same rules as auth next). */
export function safeRecordFrom(value: string | undefined): string | undefined {
  if (!value?.startsWith("/") || value.startsWith("//") || value.startsWith("/\\")) return undefined;
  return value;
}

export function recordDetailHref(id: number, from?: string): string {
  const safe = safeRecordFrom(from);
  if (!safe) return `/records/${id}`;
  return `/records/${id}?from=${encodeURIComponent(safe)}`;
}

export function marcContributorFallback(author: string): RecordContributor[] {
  const heading = author.trim();
  if (!heading) return [];
  return [{ heading, primary: true }];
}