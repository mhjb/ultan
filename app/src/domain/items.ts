/** New copies continue YYYY-NNNN. Older A-plus-five barcodes stay valid and are left alone. */

export function nextItemBarcode(existing: string[], year: number): string {
  const prefix = `${year}-`;
  let highest = 0;
  for (const barcode of existing) {
    if (!barcode.startsWith(prefix)) continue;
    const sequence = Number(barcode.slice(prefix.length));
    if (Number.isInteger(sequence) && sequence > highest) highest = sequence;
  }
  return `${prefix}${String(highest + 1).padStart(4, "0")}`;
}
