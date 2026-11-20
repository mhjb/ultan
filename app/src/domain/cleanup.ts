/** Staff catalogue clean-up helpers (title faults, author clusters). UX-110 / CAT-16 */

import type { MarcDataField, MarcRecord } from "./marc.ts";
import { extractRecord, fieldsWithTag, subfield, tagOf } from "./marc.ts";

export type TitleCleanupProposal = {
  /** Stored denormalised title (before). */
  current: string;
  /** Display title after Apply (Will become). */
  proposed: string;
  /** String passed to replaceTitle245. */
  applyTitle: string;
};

function field245(marc: MarcRecord): { a: string; b: string; c: string } {
  const field = fieldsWithTag(marc, "245")[0];
  if (!field) return { a: "", b: "", c: "" };
  return {
    a: subfield(field, "a"),
    b: subfield(field, "b"),
    c: subfield(field, "c"),
  };
}

/** Tidy stray ISBD `; :` and spacing around colons without changing word case. */
function tidyIsbd(value: string): string {
  return value
    .replace(/\s*;\s*:\s*/g, " : ")
    .replace(/\s+:\s*/g, " : ")
    .replace(/\s+/g, " ")
    .trim();
}

function stripTrailingPunct(value: string): string {
  return value.replace(/[:/\s]+$/, "").trim();
}

/**
 * UX-110: find real title faults — duplicated subtitle in $a, stray ISBD, trailing stop.
 * Never title-cases mid-title words.
 */
export function proposeTitleCleanup(marc: MarcRecord): TitleCleanupProposal | null {
  const parts = field245(marc);
  if (!parts.a.trim() && !parts.b.trim()) return null;

  let a = tidyIsbd(parts.a);
  let b = tidyIsbd(parts.b);
  const c = parts.c.trim();

  // 245 $a ends with ": X" and $b equals X (case-insensitive) → drop X from $a, keep $b.
  const aCore = stripTrailingPunct(a);
  const bCore = stripTrailingPunct(b);
  if (bCore) {
    const colon = aCore.lastIndexOf(": ");
    if (colon >= 0) {
      const after = aCore.slice(colon + 2).trim();
      if (after.toLowerCase() === bCore.toLowerCase()) {
        a = aCore.slice(0, colon).trim();
        b = bCore;
      }
    }
  }

  // Trailing full stop on a title with no $c.
  if (!c) {
    if (b) {
      if (/\.$/.test(b) && !/\b[A-Z]\.$/.test(b)) b = b.replace(/\.$/, "");
    } else if (/\.$/.test(a) && !/\b[A-Z]\.$/.test(a)) {
      a = a.replace(/\.$/, "");
    }
  }

  // Rebuild $a with ISBD trailing " : " when subtitle remains.
  const proper = stripTrailingPunct(a);
  const subtitle = stripTrailingPunct(b);
  const aValue = subtitle ? `${proper} : ` : `${proper} `;

  const next = replaceTitle245Parts(marc, aValue, subtitle);
  const current = extractRecord(marc).title;
  const proposed = extractRecord(next).title;
  if (proposed === current) return null;

  const applyTitle = subtitle ? `${proper}: ${subtitle}` : proper;
  return { current, proposed, applyTitle };
}

/** True when Apply would change the stored title (structural faults only). */
export function titleNeedsCleanup(marc: MarcRecord): boolean {
  return proposeTitleCleanup(marc) !== null;
}

/**
 * Loose author cluster: surname + first initial after normalisation.
 * Groups "Chesterton, G.K" with "Chesterton, Gilbert K".
 */
export function authorClusterKey(heading: string): string {
  const norm = heading
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!norm) return "";
  const parts = norm.split(" ");
  if (parts.length === 1) return parts[0]!;
  const surname = parts[0]!;
  const rest = parts.slice(1).join("");
  const initial = rest.replace(/[^a-z]/g, "")[0] ?? "";
  return initial ? `${surname} ${initial}` : surname;
}

export function authorClusterGroups(
  headings: { id: number; heading: string }[],
): { key: string; ids: number[]; headings: string[] }[] {
  const groups = new Map<string, { ids: number[]; headings: string[] }>();
  for (const row of headings) {
    const key = authorClusterKey(row.heading);
    if (!key) continue;
    const existing = groups.get(key) ?? { ids: [], headings: [] };
    existing.ids.push(row.id);
    existing.headings.push(row.heading);
    groups.set(key, existing);
  }
  return [...groups.entries()]
    .filter(([, group]) => new Set(group.headings).size > 1)
    .map(([key, group]) => ({ key, ids: group.ids, headings: group.headings }));
}

export function authorStringClusters(
  authors: string[],
): { key: string; values: string[] }[] {
  const groups = new Map<string, Set<string>>();
  for (const author of authors) {
    const trimmed = author.trim();
    if (!trimmed) continue;
    const key = authorClusterKey(trimmed);
    if (!key) continue;
    const set = groups.get(key) ?? new Set();
    set.add(trimmed);
    groups.set(key, set);
  }
  return [...groups.entries()]
    .filter(([, values]) => values.size > 1)
    .map(([key, values]) => ({ key, values: [...values].sort() }));
}

function replaceTitle245Parts(marc: MarcRecord, aValue: string, subtitle: string): MarcRecord {
  let found = false;
  const fields = marc.fields.map((field) => {
    if (tagOf(field) !== "245") return field;
    found = true;
    const data = field["245"] as MarcDataField;
    const subfields: MarcDataField["subfields"] = [];
    let wroteA = false;
    let wroteB = false;
    for (const sub of data.subfields) {
      if ("a" in sub) {
        subfields.push({ a: aValue });
        wroteA = true;
        if (subtitle && !wroteB) {
          subfields.push({ b: subtitle });
          wroteB = true;
        }
        continue;
      }
      if ("b" in sub) {
        if (subtitle && !wroteB) {
          subfields.push({ b: subtitle });
          wroteB = true;
        }
        continue;
      }
      subfields.push(sub);
    }
    if (!wroteA) subfields.unshift({ a: aValue });
    if (subtitle && !wroteB) {
      const aIndex = subfields.findIndex((sub) => "a" in sub);
      subfields.splice(aIndex + 1, 0, { b: subtitle });
    }
    return { "245": { ind1: data.ind1 ?? "1", ind2: data.ind2 ?? "0", subfields } };
  });
  if (!found) {
    const subfields: MarcDataField["subfields"] = [{ a: aValue }];
    if (subtitle) subfields.push({ b: subtitle });
    fields.push({ "245": { ind1: "1", ind2: "0", subfields } });
  }
  return { leader: marc.leader, fields };
}

/**
 * Write a display title into 245 $a / $b.
 * Split on the first ": " so extractRecord's `$a : $b` join does not duplicate the subtitle.
 * Preserves word case from the proposed string (UX-110).
 */
export function replaceTitle245(marc: MarcRecord, title: string): MarcRecord {
  const trimmed = title.trim();
  const colon = trimmed.indexOf(": ");
  const proper = (colon >= 0 ? trimmed.slice(0, colon) : trimmed).trim();
  const subtitle = (colon >= 0 ? trimmed.slice(colon + 2) : "").trim();
  const aValue = subtitle ? `${proper} : ` : /[:/]\s*$/.test(proper) ? proper : `${proper} `;
  return replaceTitle245Parts(marc, aValue, subtitle);
}
