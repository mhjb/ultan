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

/** Normalise MARC-ish title punctuation before casing. */
function normaliseTitlePunctuation(title: string): string {
  return title
    .trim()
    .replace(/\s*;\s*:\s*/g, ": ")
    .replace(/\s+:\s*/g, ": ")
    .replace(/(\d)\s*[-‐‑‒−]\s*(\d)/g, "$1–$2")
    .replace(/\s+/g, " ")
    .trim();
}

function letterCore(word: string): string {
  return word.replace(/[^A-Za-z]/g, "").toLowerCase();
}

function capitalizeWord(word: string): string {
  if (word === "&") return "&";
  if (/^\d/.test(word)) return word.replace(/(\d)\s*[-‐‑‒−]\s*(\d)/g, "$1–$2");
  return word.replace(/[A-Za-z]+/g, (chunk) => chunk.charAt(0)!.toUpperCase() + chunk.slice(1).toLowerCase());
}

function titleCaseSegment(segment: string): string {
  const words = segment.trim().split(/\s+/).filter(Boolean);
  return words
    .map((word, index) => {
      const forceCap = index === 0 || index === words.length - 1;
      const core = letterCore(word);
      if (!forceCap && SMALL_WORDS.has(core)) {
        return word.replace(/[A-Za-z]+/g, (chunk) => chunk.toLowerCase());
      }
      if (/^[A-Z0-9]{2,}$/.test(core) && core.length <= 5 && word === word.toUpperCase()) return word;
      return capitalizeWord(word);
    })
    .join(" ");
}

/**
 * Bibliographic title case: small words stay lower mid-phrase; first word of
 * the title and of each subtitle (after `:`) is capitalised; tidy `:` / `; :`
 * and use an en-dash in digit ranges (1868–82).
 */
export function proposeTitleCase(title: string): string {
  const normalised = normaliseTitlePunctuation(title);
  if (!normalised) return "";
  return normalised
    .split(": ")
    .map((segment) => titleCaseSegment(segment))
    .join(": ");
}

/** True when apply would change the stored title (casing or punctuation). */
export function titleNeedsCleanup(title: string): boolean {
  const trimmed = title.trim();
  if (!trimmed) return false;
  const letters = trimmed.replace(/[^A-Za-z]/g, "");
  if (letters.length < 4) return false;
  return proposeTitleCase(trimmed) !== trimmed;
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

/**
 * Write a display title into 245 $a / $b.
 * Split on the first ": " so extractRecord's `$a : $b` join does not duplicate the subtitle.
 */
export function replaceTitle245(marc: MarcRecord, title: string): MarcRecord {
  const trimmed = title.trim();
  const colon = trimmed.indexOf(": ");
  const proper = (colon >= 0 ? trimmed.slice(0, colon) : trimmed).trim();
  const subtitle = (colon >= 0 ? trimmed.slice(colon + 2) : "").trim();
  const aValue = subtitle ? `${proper} : ` : /[:/]\s*$/.test(proper) ? proper : `${proper} `;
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
