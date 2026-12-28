import { digitsOnlyIsbn, isIsbn } from "./isbn.ts";
import { normaliseForSearch } from "./text.ts";

const BARCODE = /^(?:[A-Za-z]\d{5}|\d{4}-\d{4})$/;

export type ParsedQuery =
  | { kind: "isbn"; value: string }
  | { kind: "barcode"; value: string }
  | { kind: "match"; match: string }
  | { kind: "browse" };

const COLUMN: Record<string, string> = {
  ti: "title",
  au: "author",
  su: "subject",
  isbn: "identifiers",
  cn: "call_number",
};

/** Too common to be worth matching on their own when a search falls back to any of its words (OPAC-12). */
const COMMON = new Set(["a", "an", "and", "as", "at", "by", "for", "from", "in", "into", "is", "of", "on", "or", "the", "to", "with"]);

/** OPAC-12: the word with its singular or plural forms, so "theologies" finds "theology" and the reverse. */
export function wordForms(word: string): string[] {
  if (!/^[a-z]{4,}$/.test(word)) return [word];
  if (/[^aeiou]ies$/.test(word)) return [word, `${word.slice(0, -3)}y`];
  if (/[^aeiou]y$/.test(word)) return [word, `${word.slice(0, -1)}ies`];
  if (/(?:s|x|z|ch|sh)es$/.test(word)) return [word, word.slice(0, -2), word.slice(0, -1)];
  if (/(?:us|is)$/.test(word)) return [word];
  if (/[^s]s$/.test(word)) return [word, word.slice(0, -1)];
  if (/(?:ss|x|z|ch|sh)$/.test(word)) return [word, `${word}es`];
  return [word, `${word}s`];
}

/**
 * Build an FTS5 MATCH string. The last bare word is a prefix. With `any`, a record needs only one of the words;
 * ranking still puts records with more of them first.
 */
export function parseQuery(raw: string, options: { any?: boolean } = {}): ParsedQuery {
  const trimmed = raw.trim();
  if (!trimmed) return { kind: "browse" };
  if (isIsbn(trimmed)) return { kind: "isbn", value: digitsOnlyIsbn(trimmed) };
  if (BARCODE.test(trimmed)) return { kind: "barcode", value: trimmed.toUpperCase() };
  const all = tokenise(trimmed);
  const telling = options.any ? all.filter((token) => token.kind === "phrase" || !COMMON.has(token.value)) : all;
  const tokens = telling.length > 0 ? telling : all;
  if (tokens.length === 0) return { kind: "browse" };
  let lastWord = -1;
  tokens.forEach((token, index) => {
    if (token.kind === "word") lastWord = index;
  });
  const parts = tokens.map((token, index) => {
    const column = token.field ? COLUMN[token.field] : undefined;
    const prefix = index === lastWord ? "*" : "";
    const exact = token.field === "isbn" || token.field === "cn";
    // A prefix already covers the longer forms of the word.
    const forms = token.kind === "phrase" || exact ? [token.value] : wordForms(token.value).filter((form, at) => at === 0 || !prefix || !form.startsWith(token.value));
    const terms = forms.map((form) => (token.kind === "phrase" ? `"${form}"` : `${form}${prefix}`));
    const text = terms.length > 1 ? `(${terms.join(" OR ")})` : terms[0]!;
    return column ? `${column} : ${text}` : text;
  });
  // FTS5 reads a space as AND only between plain terms, not beside brackets.
  const joiner = options.any ? " OR " : parts.some((part) => part.includes("(")) ? " AND " : " ";
  return { kind: "match", match: parts.join(joiner) };
}

/** Edits to turn one word into another, counting swapped neighbours as one. Stops caring past `limit`. */
function editDistance(left: string, right: string, limit: number): number {
  if (Math.abs(left.length - right.length) > limit) return limit + 1;
  let before: number[] = [];
  let previous = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let i = 1; i <= left.length; i += 1) {
    const row = [i];
    for (let j = 1; j <= right.length; j += 1) {
      const cost = left[i - 1] === right[j - 1] ? 0 : 1;
      let best = Math.min(previous[j]! + 1, row[j - 1]! + 1, previous[j - 1]! + cost);
      if (i > 1 && j > 1 && left[i - 1] === right[j - 2] && left[i - 2] === right[j - 1]) best = Math.min(best, before[j - 2]! + 1);
      row.push(best);
    }
    if (Math.min(...row) > limit) return limit + 1;
    before = previous;
    previous = row;
  }
  return previous[right.length]!;
}

/**
 * OPAC-12: the query with words the catalogue doesn't have replaced by the closest one it does, or null when there
 * is nothing to change. Between equally close words, the more common wins.
 */
export function correctSpelling(raw: string, vocabulary: Map<string, number>): string | null {
  const words = [...vocabulary.keys()];
  const corrected = raw.replace(/(?:\b(?:ti|au|su):)?([\p{L}\p{M}]+)/giu, (whole, found: string) => {
    const word = normaliseForSearch(found);
    if (word.length < 4 || vocabulary.has(word) || words.some((known) => known.startsWith(word))) return whole;
    const limit = word.length < 7 ? 1 : 2;
    let best: { word: string; distance: number; count: number } | null = null;
    for (const [known, count] of vocabulary) {
      if (known.length < 4) continue;
      const distance = editDistance(word, known, limit);
      if (distance > limit) continue;
      if (!best || distance < best.distance || (distance === best.distance && count > best.count)) best = { word: known, distance, count };
    }
    return best ? whole.slice(0, whole.length - found.length) + best.word : whole;
  });
  return corrected === raw ? null : corrected;
}

type Token = { kind: "word" | "phrase"; value: string; field?: string };

function tokenise(raw: string): Token[] {
  const tokens: Token[] = [];
  const pattern = /(?:(ti|au|su|isbn|cn):)?(?:"([^"]+)"|(\S+))/gi;
  for (const match of raw.matchAll(pattern)) {
    const field = match[1]?.toLowerCase();
    if (match[2] !== undefined) {
      const value = normaliseForSearch(match[2]).replace(/["*]/g, "").trim();
      if (value) tokens.push({ kind: "phrase", value, field });
    } else if (match[3]) {
      const value = normaliseForSearch(match[3]).replace(/[^\p{L}\p{N}]+/gu, "");
      if (value) tokens.push({ kind: "word", value, field });
    }
  }
  return tokens;
}

/**
 * OPAC-13: whether a search was reached from this site's own pages. Browsers say so in Sec-Fetch-Site; crawlers that
 * pose as browsers open filter links as if they had been typed in. `show` is the button on the pages that ask.
 */
export function reachedFromSite(secFetchSite: string | undefined, show: string | undefined): boolean {
  return secFetchSite === "same-origin" || show === "1";
}

/** OPAC-13: a search narrowed or paged beyond what people usually share as a link. */
export function isDeepSearch(input: { query: string; filters: number; offset: number }): boolean {
  return input.offset > 0 || input.filters + (input.query ? 1 : 0) > 1;
}
