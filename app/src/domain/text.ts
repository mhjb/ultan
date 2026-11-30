/** OPAC search normalisation. Applied to indexed text and to queries. */
export function normaliseForSearch(value: string): string {
  const stripped = value.normalize("NFKD").replace(/\p{M}/gu, "");
  return stripped
    .toLowerCase()
    .replaceAll("ß", "ss")
    .replaceAll("æ", "ae")
    .replaceAll("œ", "oe")
    .replaceAll("ł", "l")
    .replaceAll("ø", "o")
    .replaceAll("đ", "d");
}

export function sortKey(value: string): string {
  return normaliseForSearch(value)
    .replace(/^(a|an|the)\s+/, "")
    .replace(/[^a-z0-9\s]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Clean ISBD punctuation for catalogue display (UX-74). Collapses a duplicated subtitle. */
export function displayTitle(raw: string): string {
  let title = raw
    .replace(/\s+([:;])/g, "$1")
    .replace(/\s+\/\s*$/g, "")
    .replace(/\s+:\s*$/g, "")
    .replace(/\s+\[[^\]]*\]\s*$/g, "")
    .replace(/\s{2,}/g, " ")
    .trim();
  // "Title: subtitle: subtitle" (denormalised before clean-up Apply) → one subtitle.
  for (;;) {
    const parts = title.split(":");
    if (parts.length < 3) break;
    const last = parts[parts.length - 1]!.trim();
    const prior = parts[parts.length - 2]!.trim();
    if (!last || last.toLowerCase() !== prior.toLowerCase()) break;
    title = [...parts.slice(0, -2), parts[parts.length - 2]!].join(":").replace(/\s+$/, "").trim();
  }
  return title;
}

const RELATOR = /^(?:eds?|editors?|comp|compilers?|trans|tr|translators?|authors?|ill|illustrators?|joint author)\.?$/i;
const SUFFIX = /^(?:Jr|Sr|II|III|IV)\.?$/;
const SAINT = /^(?:Saint|St)\.?$/;
const DATES = /^(?:(?:b|d|fl|ca)\.\s*|active\s+)?-?\d{3,4}\??(?:-(?:\d{3,4}\??)?)?\.?$/;
const TITLE_OF_OFFICE = /^(?:Bp|Abp|Bishop|Archbishop|Pope|Cardinal|Emperor|King|Queen)\b/;

/** A part of a catalogue name without a stray trailing full stop ("John." → "John"), keeping initials ("B.") and "Jr.". */
function trimNamePart(part: string): string {
  const trimmed = part.trim();
  if (!trimmed.endsWith(".")) return trimmed;
  const last = trimmed.split(/\s+/).at(-1)!;
  if (/^\p{L}\.$/u.test(last) || /\./.test(last.slice(0, -1)) || SUFFIX.test(last) || SAINT.test(last)) return trimmed;
  return trimmed.slice(0, -1);
}

/**
 * NOTE-8: a catalogue heading ("Nelson, James B", "Wesley, John, 1703-1791", "Kaiser, Walter C., Jr")
 * in the order people read it ("James B Nelson", "John Wesley", "Walter C. Kaiser Jr"), for borrower emails.
 * Dates, "ed" and the like are left out. Headings without a personal name (corporate bodies, "Bible. O.T. …",
 * anything with a qualifier in brackets) come back unchanged.
 */
export function displayAuthor(raw: string): string {
  const heading = raw.replace(/\s+/g, " ").trim();
  if (!heading.includes(",") || heading.includes("(") || heading.includes(" - ")) return heading;
  const [surname, ...others] = heading.split(",").map(trimNamePart);
  if (!surname || /\.\s/.test(surname)) return heading;
  const given: string[] = [];
  const before: string[] = [];
  const after: string[] = [];
  for (const part of others) {
    if (!part || RELATOR.test(part) || DATES.test(part) || TITLE_OF_OFFICE.test(part)) continue;
    if (SAINT.test(part)) before.push(part);
    else if (SUFFIX.test(part)) after.push(part);
    else given.push(part);
  }
  if (given.length === 0 && before.length === 0) return surname;
  return [...before, ...given, surname, ...after].join(" ");
}
