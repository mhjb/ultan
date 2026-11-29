/**
 * CAT-11: pull an LC call number out of free outside sources when the record has no 050/090.
 * Pure functions only: the fetching lives in services/call-number-lookup.ts.
 */

export type LcSuggestion = { callNumber: string; source: string; matchedBy: "ISBN" | "title and author" };

/** Tidy an LC call number and reject anything that is not LC-shaped (class letters, then a number). */
export function cleanLcCallNumber(raw: string): string | null {
  const value = raw.replace(/\s+/g, " ").trim().toUpperCase();
  if (!/^[A-Z]{1,3} ?\d/.test(value)) return null;
  // "Z695.Z8L5226 2005" → "Z695.Z8 L5226 2005": a second cutter glued to the first gets its space back.
  return value.replace(/(\.[A-Z]\d+)([A-Z]\d)/g, "$1 $2").replace(/^([A-Z]{1,3}) (\d)/, "$1$2");
}

/** Split an LC call number into 050 $a (class number) and $b (cutters and the rest). */
export function splitLcFor050(callNumber: string): { a: string; b: string } {
  const match = callNumber.match(/^([A-Z]{1,3}\d+(?:\.\d+)?)\s*(.*)$/);
  if (!match) return { a: callNumber, b: "" };
  return { a: match[1]!, b: match[2]!.trim() };
}

/** Open Library Books API (jscmd=data): `{ "ISBN:…": { classifications: { lc_classifications: [...] } } }`. */
export function lcFromOpenLibrary(payload: unknown): string | null {
  if (!payload || typeof payload !== "object") return null;
  for (const book of Object.values(payload as Record<string, unknown>)) {
    const classes = (book as { classifications?: { lc_classifications?: unknown } })?.classifications?.lc_classifications;
    if (!Array.isArray(classes)) continue;
    for (const value of classes) {
      if (typeof value !== "string") continue;
      const cleaned = cleanLcCallNumber(value);
      if (cleaned) return cleaned;
    }
  }
  return null;
}

function asArray<T>(value: T | T[] | null | undefined): T[] {
  if (value == null) return [];
  return Array.isArray(value) ? value : [value];
}

type ModsClassification = { "@authority"?: string; "#text"?: string } | string;

/** Harvard LibraryCloud Item API (items.json): MODS as JSON; `classification` with `@authority: "lcc"`. */
export function lcFromHarvard(payload: unknown): string | null {
  const items = (payload as { items?: { mods?: unknown } } | null)?.items;
  for (const mods of asArray(items?.mods as Record<string, unknown> | Record<string, unknown>[] | undefined)) {
    for (const entry of asArray(mods?.classification as ModsClassification | ModsClassification[] | undefined)) {
      if (typeof entry !== "object" || entry["@authority"] !== "lcc" || typeof entry["#text"] !== "string") continue;
      const cleaned = cleanLcCallNumber(entry["#text"]);
      if (cleaned) return cleaned;
    }
  }
  return null;
}
