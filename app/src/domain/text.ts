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
