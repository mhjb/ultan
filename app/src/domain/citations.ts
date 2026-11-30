import { displayTitle } from "./text.ts";

export type CitationSource = {
  authors: string[];
  year: string;
  title: string;
  edition: string;
  publisher: string;
};

export function apa7(source: CitationSource): string {
  const authors = formatApaAuthors(source.authors);
  const year = source.year || "n.d.";
  const edition = source.edition ? ` (${source.edition.replace(/\.$/, "")})` : "";
  const publisher = source.publisher ? ` ${source.publisher.replace(/\.$/, "")}.` : "";
  return `${authors} (${year}). ${source.title.replace(/\.$/, "")}.${edition}${publisher}`.replace(/\s+/g, " ").trim();
}

export function chicago(source: CitationSource): string {
  const authors = formatChicagoAuthors(source.authors);
  const edition = source.edition ? `${source.edition.replace(/\.$/, "")}. ` : "";
  const publisher = source.publisher ? `${source.publisher.replace(/\.$/, "")}, ` : "";
  const year = source.year || "n.d.";
  return `${authors}. ${source.title.replace(/\.$/, "")}. ${edition}${publisher}${year}.`.replace(/\s+/g, " ").trim();
}

function formatApaAuthors(authors: string[]): string {
  if (authors.length === 0) return "Unknown";
  const formatted = authors.map(invertName);
  if (formatted.length === 1) return formatted[0]!;
  if (formatted.length === 2) return `${formatted[0]} & ${formatted[1]}`;
  return `${formatted.slice(0, -1).join(", ")}, & ${formatted.at(-1)}`;
}

function formatChicagoAuthors(authors: string[]): string {
  if (authors.length === 0) return "Unknown";
  return authors.map(invertName).join(", ");
}

function invertName(name: string): string {
  if (name.includes(",")) return name.replace(/\.$/, "");
  const parts = name.trim().split(/\s+/);
  if (parts.length < 2) return name;
  const surname = parts.at(-1);
  const given = parts.slice(0, -1).map((part) => part[0]).join(". ");
  return `${surname}, ${given}.`;
}

export function ris(source: CitationSource): string {
  const lines = ["TY  - BOOK", `TI  - ${source.title}`, ...source.authors.map((author) => `AU  - ${author}`)];
  if (source.year) lines.push(`PY  - ${source.year}`);
  if (source.publisher) lines.push(`PB  - ${source.publisher}`);
  lines.push("ER  - ");
  return lines.join("\n");
}

export function bibtex(source: CitationSource): string {
  const key = source.title.replace(/[^\p{L}\p{N}]+/gu, "").slice(0, 24) || "book";
  return `@book{${key}, title={${source.title}}, author={${source.authors.join(" and ")}}, year={${source.year}}, publisher={${source.publisher}}}`;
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

export function coins(source: CitationSource): string {
  const params = new URLSearchParams();
  params.set("ctx_ver", "Z39.88-2004");
  params.set("rft_val_fmt", "info:ofi/fmt:kev:mtx:book");
  params.set("rft.btitle", source.title);
  params.set("rft.date", source.year);
  params.set("rft.pub", source.publisher);
  for (const author of source.authors) params.append("rft.au", author);
  return params.toString();
}
