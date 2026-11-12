/** UX-11: human labels for branch / collection / item-type codes from D1. */

export type LabelMap = Map<string, string>;

export function displayCode(code: string, labels: LabelMap | Record<string, string> | undefined): string {
  const value = code.trim();
  if (!value) return "";
  const label = labels instanceof Map ? labels.get(value) : labels?.[value];
  if (label && label.trim() && label.trim() !== value) return label.trim();
  if (label && label.trim() === value) return value;
  return `${value} (code)`;
}

export function mapFromRows(rows: { code: string; label: string }[]): LabelMap {
  return new Map(rows.map((row) => [row.code, row.label]));
}

export function optionLabel(code: string, labels: LabelMap | Record<string, string> | undefined): string {
  const value = code.trim();
  if (!value) return "";
  const label = labels instanceof Map ? labels.get(value) : labels?.[value];
  if (label && label.trim()) return label.trim();
  return `${value} (code)`;
}
