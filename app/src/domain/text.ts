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

/** Clean ISBD punctuation for catalogue display (UX-74). */
export function displayTitle(raw: string): string {
  return raw
    .replace(/\s+([:;])/g, "$1")
    .replace(/\s+\/\s*$/g, "")
    .replace(/\s+:\s*$/g, "")
    .replace(/\s+\[[^\]]*\]\s*$/g, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}
