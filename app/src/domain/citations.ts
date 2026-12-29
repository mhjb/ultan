import { displayTitle } from "./text.ts";

export type CitationSource = {
  authors: string[];
  year: string;
  title: string;
  edition: string;
  publisher: string;
};

/** Text that already ends in a full stop, question mark or exclamation mark gets no second stop. */
function stop(text: string): string {
  return /[.?!]["”’')]*$/.test(text) ? text : `${text}.`;
}

/** OPAC-6: catalogue punctuation ("Title  : subtitle /", "London : SPCK ;") taken out before a citation is built. */
export function tidySource(source: CitationSource): CitationSource {
  const clean = (value: string) => value.replace(/\s+/g, " ").replace(/\s+([:;,])/g, "$1").trim().replace(/[\s:;,/]+$/, "");
  const publisher = source.publisher.split(/\s+:\s+/).at(-1)!;
  return {
    authors: source.authors.map(clean).filter(Boolean),
    year: source.year.trim(),
    title: clean(displayTitle(source.title)),
    edition: clean(source.edition),
    publisher: clean(publisher),
  };
}

/** With no author, both styles start with the title. */
export function apa7(raw: CitationSource): string {
  const source = tidySource(raw);
  const year = `(${source.year || "n.d."}).`;
  const edition = source.edition ? ` (${source.edition.replace(/\.$/, "")})` : "";
  const title = edition ? `${source.title.replace(/\.$/, "")}${edition}.` : stop(source.title);
  const publisher = source.publisher ? ` ${stop(source.publisher)}` : "";
  const lead = source.authors.length > 0 ? `${formatApaAuthors(source.authors)} ${year} ${title}` : `${title} ${year}`;
  return `${lead}${publisher}`;
}

export function chicago(raw: CitationSource): string {
  const source = tidySource(raw);
  const authors = source.authors.length > 0 ? `${stop(formatChicagoAuthors(source.authors))} ` : "";
  const edition = source.edition ? `${stop(source.edition)} ` : "";
  const publisher = source.publisher ? `${source.publisher}, ` : "";
  return `${authors}${stop(source.title)} ${edition}${publisher}${stop(source.year || "n.d.")}`;
}

function formatApaAuthors(authors: string[]): string {
  const formatted = authors.map(invertName);
  if (formatted.length === 1) return formatted[0]!;
  if (formatted.length === 2) return `${formatted[0]} & ${formatted[1]}`;
  return `${formatted.slice(0, -1).join(", ")}, & ${formatted.at(-1)}`;
}

function formatChicagoAuthors(authors: string[]): string {
  return authors.map(invertName).join(", ");
}

function invertName(name: string): string {
  if (name.includes(",")) {
    // The catalogue drops the last full stop, so "Example, Ada B" gets it back after an initial.
    const bare = name.replace(/\.$/, "");
    return /[\s.]\p{L}$/u.test(bare) ? `${bare}.` : bare;
  }
  const parts = name.trim().split(/\s+/);
  if (parts.length < 2) return name;
  const surname = parts.at(-1);
  const given = parts.slice(0, -1).map((part) => part[0]).join(". ");
  return `${surname}, ${given}.`;
}

export function ris(raw: CitationSource): string {
  const source = tidySource(raw);
  const lines = ["TY  - BOOK", `TI  - ${source.title}`, ...source.authors.map((author) => `AU  - ${author}`)];
  if (source.year) lines.push(`PY  - ${source.year}`);
  if (source.publisher) lines.push(`PB  - ${source.publisher}`);
  lines.push("ER  - ");
  return lines.join("\n");
}

export function bibtex(raw: CitationSource): string {
  const source = tidySource(raw);
  const key = source.title.replace(/[^\p{L}\p{N}]+/gu, "").slice(0, 24) || "book";
  const fields = [["title", source.title], ["author", source.authors.join(" and ")], ["year", source.year], ["publisher", source.publisher]];
  return `@book{${key}, ${fields.filter(([, value]) => value).map(([name, value]) => `${name}={${value}}`).join(", ")}}`;
}

/** OPAC-6: safe attachment name from the book title so Downloads is easy to scan. */
export function citationDownloadFilename(title: string, kind: "ris" | "bib"): string {
  const slug = (displayTitle(title) || title || "citation")
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80) || "citation";
  return `${slug}.${kind === "ris" ? "ris" : "bib"}`;
}

export function coins(raw: CitationSource): string {
  const source = tidySource(raw);
  const params = new URLSearchParams();
  params.set("ctx_ver", "Z39.88-2004");
  params.set("rft_val_fmt", "info:ofi/fmt:kev:mtx:book");
  params.set("rft.btitle", source.title);
  params.set("rft.date", source.year);
  params.set("rft.pub", source.publisher);
  for (const author of source.authors) params.append("rft.au", author);
  return params.toString();
}
