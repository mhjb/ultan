/** Staff catalogue clean-up helpers (title case, author clusters). */

import type { MarcDataField, MarcRecord } from "./marc.ts";
import { tagOf } from "./marc.ts";

const SMALL_WORDS = new Set([
  "a",
  "an",
  "and",
  "as",
  "at",
  "but",
  "by",
  "for",
  "from",
  "in",
  "into",
  "nor",
  "of",
  "on",
  "or",
  "the",
  "to",
  "vs",
  "via",
  "with",
]);

/** Propose sentence/title case with small-word exceptions (not first/last). */
export function proposeTitleCase(title: string): string {
  const words = title.trim().split(/\s+/).filter(Boolean);
  return words
    .map((word, index) => {
      const lower = word.toLowerCase();
      if (index > 0 && index < words.length - 1 && SMALL_WORDS.has(lower)) return lower;
      if (/^[A-Z0-9]{2,}$/.test(word) && word.length <= 5) return word;
      const match = /^([^A-Za-z]*)([A-Za-z])(.*)$/.exec(word);
      if (!match) return word;
      return `${match[1]}${match[2]!.toUpperCase()}${match[3]!.toLowerCase()}`;
    })
    .join(" ");
}

/** True when the stored title looks ALL CAPS or oddly lowercase. */
export function titleNeedsCleanup(title: string): boolean {
  const trimmed = title.trim();
  if (!trimmed) return false;
  const letters = trimmed.replace(/[^A-Za-z]/g, "");
  if (letters.length < 4) return false;
  const upper = (letters.match(/[A-Z]/g) ?? []).length;
  const lower = (letters.match(/[a-z]/g) ?? []).length;
  if (upper >= 4 && lower === 0) return true;
  const proposed = proposeTitleCase(trimmed);
  if (proposed === trimmed) return false;
  if (lower > upper * 2) return true;
  return false;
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

/** Replace 245 $a title text; leaves other subfields alone. */
export function replaceTitle245(marc: MarcRecord, title: string): MarcRecord {
  const aValue = /[:/]\s*$/.test(title) ? title : `${title} `;
  let found = false;
  const fields = marc.fields.map((field) => {
    if (tagOf(field) !== "245") return field;
    found = true;
    const data = field["245"] as MarcDataField;
    const subfields = data.subfields.map((sub) => ("a" in sub ? { a: aValue } : sub));
    if (!subfields.some((sub) => "a" in sub)) subfields.unshift({ a: aValue });
    return { "245": { ind1: data.ind1 ?? "1", ind2: data.ind2 ?? "0", subfields } };
  });
  if (!found) {
    fields.push({ "245": { ind1: "1", ind2: "0", subfields: [{ a: aValue }] } });
  }
  return { leader: marc.leader, fields };
}
