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

/** Build an FTS5 MATCH string. The last bare word is a prefix. */
export function parseQuery(raw: string): ParsedQuery {
  const trimmed = raw.trim();
  if (!trimmed) return { kind: "browse" };
  if (isIsbn(trimmed)) return { kind: "isbn", value: digitsOnlyIsbn(trimmed) };
  if (BARCODE.test(trimmed)) return { kind: "barcode", value: trimmed.toUpperCase() };
  const tokens = tokenise(trimmed);
  if (tokens.length === 0) return { kind: "browse" };
  let lastWord = -1;
  tokens.forEach((token, index) => {
    if (token.kind === "word") lastWord = index;
  });
  const parts = tokens.map((token, index) => {
    const column = token.field ? COLUMN[token.field] : undefined;
    const prefix = index === lastWord && token.kind === "word" ? "*" : "";
    const text = token.kind === "phrase" ? `"${token.value}"` : `${token.value}${prefix}`;
    return column ? `${column} : ${text}` : text;
  });
  return { kind: "match", match: parts.join(" ") };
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
