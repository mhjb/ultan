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
