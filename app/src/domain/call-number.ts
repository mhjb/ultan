/**
 * LC sort keys line the class number up in a column and treat cutter digits
 * as decimals, which is the shelf order Koha's LCC routine is there to produce.
 * Spine lines break only on class, cutter, year, and volume.
 */

export function lcSortKey(callNumber: string): string {
  const cleaned = callNumber
    .toUpperCase()
    .replace(/[^A-Z0-9.\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const match = cleaned.match(/^([A-Z]{1,3})\s*(\d+)(?:\.(\d+))?\s*(.*)$/);
  if (!match) return cleaned;
  const letters = match[1]!.padEnd(3, " ");
  const integer = match[2]!.padStart(4, "0");
  const decimal = (match[3] ?? "").padEnd(4, "0");
  const tail = formatTail(match[4] ?? "");
  return `${letters}${integer}.${decimal}${tail ? ` ${tail}` : ""}`;
}

function formatTail(rest: string): string {
  const year = rest.match(/\b(1[5-9]\d{2}|20\d{2})\b/);
  const withoutYear = year ? rest.replace(year[0], " ") : rest;
  const cutters: string[] = [];
  for (const cutter of withoutYear.matchAll(/\.?([A-Z]+)(\d+)/g)) {
    cutters.push(`${cutter[1]}${cutter[2]!.padEnd(4, "0")}`);
  }
  const volume = withoutYear
    .replace(/\.?[A-Z]+\d+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return [...cutters, year?.[1] ?? "", volume].filter(Boolean).join(" ");
}

export function lcShapeWarning(callNumber: string): string | null {
  const cleaned = callNumber.trim();
  if (!cleaned) return "Call number is empty";
  if (!/^[A-Za-z]{1,3}\s*\d/.test(cleaned)) {
    return "Call number does not start with LC class letters and a number";
  }
  if (!/(?:^|\s)\.?[A-Za-z]+\d+/.test(cleaned.replace(/^[A-Za-z]{1,3}\s*\d+(?:\.\d+)?/, ""))) {
    return "Call number has no cutter";
  }
  return null;
}

export function spineLines(callNumber: string, branchPrefix?: string): string[] {
  const compact = callNumber.trim().replace(/\s+/g, " ").toUpperCase();
  const lines: string[] = [];
  if (branchPrefix?.trim()) lines.push(branchPrefix.trim().toUpperCase());
  const match = compact.match(/^([A-Z]{1,3})\s*(\d+(?:\.\d+)?)(.*)$/);
  if (!match) return [...lines, compact];
  lines.push(`${match[1]}${match[2]}`);
  let rest = match[3] ?? "";
  const cutter = /\s*\.?([A-Z]+\d+)/g;
  let found: RegExpExecArray | null;
  while ((found = cutter.exec(rest))) {
    lines.push(`.${found[1]}`);
  }
  rest = rest.replace(/\s*\.?[A-Z]+\d+/g, " ");
  const year = rest.match(/\b(1[5-9]\d{2}|20\d{2})\b/);
  if (year) {
    lines.push(year[1]!);
    rest = rest.replace(year[1]!, " ");
  }
  const volume = rest.replace(/[^A-Z0-9.]+/g, " ").replace(/\s+/g, " ").trim();
  if (volume) lines.push(volume);
  return lines;
}

/** Default item call number from 050 $a and $b, plus optional year and volume. */
export function callNumberFrom050(
  classNumber: string,
  cutter: string,
  year?: string,
  volume?: string,
): string {
  const parts = [`${classNumber.trim()} ${cutter.trim()}`.trim()];
  if (year?.trim()) parts.push(year.trim());
  if (volume?.trim()) parts.push(volume.trim());
  return parts.filter(Boolean).join(" ");
}
