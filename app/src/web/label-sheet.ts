import bwipjs from "bwip-js/browser";
import { labelRows, rowWidthMm, toLabelHtml, type LabelElement, type LabelTemplate } from "../domain/labels.ts";

/** LBL-2, LBL-3: a barcode element as SVG: a QR code, or a Code 128 or Code 39 barcode with its number under it when asked. */
export function labelBarcodeSvg(element: Extract<LabelElement, { type: "barcode" }>): string {
  if (!element.data) return "";
  try {
    return bwipjs.toSVG({
      bcid: element.symbology,
      text: element.data,
      scale: 1,
      includetext: element.symbology !== "qrcode" && element.humanReadable,
      backgroundcolor: "FFFFFF",
      barcolor: "000000",
    });
  } catch {
    // Code 39 refuses some characters: show the data instead of failing the page.
    return element.data.replaceAll("&", "&amp;").replaceAll("<", "&lt;");
  }
}

/** LBL-6 (a), LBL-10: resolved labels laid across the roll, one .label-row per printed page. */
export function labelSheet(labels: LabelTemplate[], startColumn: number): { html: string; pageWidthMm: number; pageHeightMm: number } {
  const first = labels[0];
  if (!first) return { html: "", pageWidthMm: 0, pageHeightMm: 0 };
  const pageWidthMm = rowWidthMm(first);
  const html = labelRows(labels, startColumn)
    .map((row) => `<div class="label-row" style="width:${pageWidthMm}mm;height:${first.heightMm}mm;gap:${first.gapMm}mm;--row-h:${first.heightMm}mm">${row.map((label) => toLabelHtml(label, labelBarcodeSvg)).join("")}</div>`)
    .join("");
  return { html, pageWidthMm, pageHeightMm: first.heightMm };
}
