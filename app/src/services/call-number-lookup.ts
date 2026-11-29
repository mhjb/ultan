import { cleanLcCallNumber, lcFromHarvard, lcFromOpenLibrary, type LcSuggestion } from "../domain/lc-lookup.ts";
import { readTextWithLimit } from "./sru.ts";

const TIMEOUT_MS = 5_000;
const MAX_BYTES = 1024 * 1024;

async function getJson(url: URL, fetchImpl: typeof fetch): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetchImpl(url, { signal: controller.signal, headers: { accept: "application/json" } });
    if (!response.ok) return null;
    return JSON.parse(await readTextWithLimit(response, MAX_BYTES));
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function harvardUrl(params: Record<string, string>): URL {
  const url = new URL("https://api.lib.harvard.edu/v2/items.json");
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  url.searchParams.set("limit", "5");
  return url;
}

function openLibraryUrl(isbn: string): URL {
  const url = new URL("https://openlibrary.org/api/books");
  url.searchParams.set("bibkeys", `ISBN:${isbn}`);
  url.searchParams.set("format", "json");
  url.searchParams.set("jscmd", "data");
  return url;
}

/**
 * CAT-11: find an LC call number for a book that has none, from free sources, best first:
 * Harvard by ISBN, Open Library by ISBN, then Harvard by title and author.
 * Each request has a 5 s timeout; failures just mean "no suggestion".
 */
export async function findLcCallNumber(
  input: { isbns: string[]; title: string; author: string; year?: string },
  fetchImpl: typeof fetch = fetch,
): Promise<LcSuggestion | null> {
  const isbns = [...new Set(input.isbns.map((isbn) => isbn.replace(/[^0-9Xx]/g, "")).filter((isbn) => isbn.length >= 10))].slice(0, 2);
  if (isbns.length > 0) {
    const [harvard, openLibrary] = await Promise.all([
      Promise.all(isbns.map(async (isbn) => lcFromHarvard(await getJson(harvardUrl({ identifier: isbn }), fetchImpl)))),
      Promise.all(isbns.map(async (isbn) => lcFromOpenLibrary(await getJson(openLibraryUrl(isbn), fetchImpl)))),
    ]);
    const fromHarvard = harvard.find(Boolean);
    if (fromHarvard) return { callNumber: fromHarvard, source: "Harvard Library", matchedBy: "ISBN" };
    const fromOpenLibrary = openLibrary.find(Boolean);
    if (fromOpenLibrary) return { callNumber: fromOpenLibrary, source: "Open Library", matchedBy: "ISBN" };
  }
  const title = input.title.split(/[:/]/)[0]!.trim();
  const surname = input.author.split(",")[0]!.trim();
  if (title && surname) {
    const found = lcFromHarvard(await getJson(harvardUrl({ title, name: surname }), fetchImpl));
    // Another edition may have matched: keep its class and cutter, but use this book's year (LC practice for editions).
    if (found) return { callNumber: withYear(found, input.year), source: "Harvard Library", matchedBy: "title and author" };
  }
  return null;
}

function withYear(callNumber: string, year?: string): string {
  if (!year || !/^\d{4}$/.test(year)) return callNumber;
  return /\s(1[5-9]|20)\d{2}[a-z]?$/.test(callNumber) ? callNumber.replace(/\d{4}[a-z]?$/, year) : callNumber;
}

export { cleanLcCallNumber };
