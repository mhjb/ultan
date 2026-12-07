export type LabelElement =
  | {
      type: "text";
      xMm: number;
      yMm: number;
      text: string;
      fontPt: number;
      bold?: boolean;
      /** 90 turns the text clockwise to read down the spine (LBL-1): top to bottom, as the old Koha labels do. */
      rotate?: 0 | 90;
      /** LBL-2: wrap the text within this width, so a long address stays on the label. */
      wMm?: number;
      /** LBL-2: at most this many wrapped lines; the rest is cut off so it cannot run into the QR code. */
      maxLines?: number;
      /** Centre the text within wMm. */
      align?: "center";
    }
  | {
      type: "barcode";
      xMm: number;
      yMm: number;
      symbology: "qrcode" | "code128" | "code39";
      data: string;
      heightMm: number;
      humanReadable: boolean;
    }
  | { type: "box"; xMm: number; yMm: number; wMm: number; hMm: number };

export type LabelTemplate = {
  name: string;
  widthMm: number;
  heightMm: number;
  gapMm: number;
  columns: number;
  elements: LabelElement[];
};

export type LabelData = {
  libraryName: string;
  libraryShortName: string;
  address: string;
  barcode: string;
  callNumber: string;
  spineLines: string[];
  branchCode: string;
  title: string;
};

const DOTS_PER_MM = 8;

/** LBL-9: the gap between labels across the roll, measured on the PC42t stock (20 mm labels on a 23 mm pitch). */
export const ROLL_GAP_MM = 3;

/** LBL-1: the widest the spine text block may be across a 20 mm label. */
const SPINE_BLOCK_MM = 18;

export function mmToDots(mm: number): number {
  return Math.round(mm * DOTS_PER_MM);
}

export function applyPlaceholders(text: string, data: LabelData): string {
  return text.replace(/\{\{\s*([a-zA-Z0-9.]+)(?:\s*\|\s*truncate:\s*(\d+))?\s*\}\}/g, (_match, key: string, length?: string) => {
    const value = placeholder(key, data);
    if (!length) return value;
    const max = Number(length);
    return value.length > max ? `${value.slice(0, Math.max(0, max - 1))}…` : value;
  });
}

function placeholder(key: string, data: LabelData): string {
  switch (key) {
    case "library.name":
      return data.libraryName;
    case "library.shortName":
      return data.libraryShortName;
    case "library.address":
      // LBL-2: street and town on their own lines.
      return data.address.replace(/,\s+/g, "\n");
    case "barcode":
      return data.barcode;
    case "branch.code":
      return data.branchCode;
    case "title":
      return data.title;
    case "callnumber":
      return data.callNumber;
    case "callnumber.lines":
      return data.spineLines.join("\n");
    default:
      return "";
  }
}

export function resolveTemplate(template: LabelTemplate, data: LabelData): LabelTemplate {
  const elements: LabelElement[] = [];
  for (const element of template.elements) {
    if (element.type === "text" && (element.text.includes("{{callnumber.lines}}") || element.text.includes("{{spine.lines}}"))) {
      // LBL-1: {{spine.lines}} is the library name one word per line, then the call number, as on the old Koha spines.
      const lines = element.text.includes("{{spine.lines}}")
        ? [...data.libraryName.split(/\s+/).filter(Boolean), ...data.spineLines]
        : data.spineLines;
      // More than five lines do not fit across a 20 mm label at 9 pt, so step down to 8 pt.
      // Rotated, centred lines (the old Koha spine) form one block centred across the label: shrink the text
      // until the block fits within 18 mm, then start the rightmost line so the block sits in the middle.
      const centred = element.rotate === 90 && element.align === "center";
      const fontPt = centred ? Math.min(element.fontPt, Math.floor((SPINE_BLOCK_MM / (0.4 * lines.length)) * 2 + 1e-9) / 2) : element.fontPt;
      const lineHeight = fontPt * 0.4;
      const startX = centred ? (template.widthMm + lines.length * lineHeight) / 2 - lineHeight : element.xMm;
      // Text that reads down the spine stacks its lines right to left; level text stacks them downwards.
      lines.forEach((line, index) => {
        elements.push(
          element.rotate === 90
            ? { ...element, fontPt, text: line, xMm: startX - index * lineHeight }
            : { ...element, fontPt, text: line, yMm: element.yMm + index * lineHeight },
        );
      });
      continue;
    }
    if (element.type === "text") {
      elements.push({ ...element, text: applyPlaceholders(element.text, data) });
      continue;
    }
    if (element.type === "barcode") {
      elements.push({ ...element, data: applyPlaceholders(element.data, data) });
      continue;
    }
    elements.push(element);
  }
  return { ...template, elements };
}

export function toZpl(template: LabelTemplate): string {
  const width = mmToDots(template.widthMm);
  const height = mmToDots(template.heightMm);
  const lines = ["^XA", `^PW${width}`, `^LL${height}`, "^CI28"];
  for (const element of template.elements) {
    const x = mmToDots(element.xMm);
    const y = mmToDots(element.yMm);
    if (element.type === "text") {
      const heightDots = mmToDots(element.fontPt * 0.35);
      // R is ZPL's 90° clockwise orientation: the text reads from top to bottom.
      const orientation = element.rotate === 90 ? "R" : "N";
      const wrapped = element.wMm !== undefined && element.rotate !== 90;
      const justify = element.align === "center" ? "C" : "L";
      // Rotated text with a width is one line centred along that length of the label (LBL-1).
      const block = element.wMm === undefined
        ? ""
        : wrapped
          ? `^FB${mmToDots(element.wMm)},${element.maxLines ?? 3},0,${justify},0`
          : `^FB${mmToDots(element.wMm)},1,0,${justify},0`;
      // In a field block \& is ZPL's line break.
      const text = wrapped ? escapeZpl(element.text).replaceAll("\n", "\\&") : escapeZpl(element.text);
      lines.push(`^FO${x},${y}^A0${orientation},${heightDots},${heightDots}${block}^FD${text}^FS`);
    } else if (element.type === "barcode" && element.symbology === "qrcode") {
      const magnification = Math.max(1, Math.round(element.heightMm / 6));
      lines.push(`^FO${x},${y}^BQN,2,${magnification}^FDLA,${escapeZpl(element.data)}^FS`);
    } else if (element.type === "barcode") {
      const barcodeHeight = mmToDots(element.heightMm);
      const readable = element.humanReadable ? "Y" : "N";
      const code = element.symbology === "code39" ? "B3N" : "BCN";
      lines.push(`^FO${x},${y}^${code},${barcodeHeight},${readable},N,N^FD${escapeZpl(element.data)}^FS`);
    } else {
      lines.push(`^FO${x},${y}^GB${mmToDots(element.wMm)},${mmToDots(element.hMm)},2^FS`);
    }
  }
  lines.push("^XZ");
  return lines.join("\n");
}

function escapeZpl(value: string): string {
  return value.replaceAll("^", " ").replaceAll("~", " ");
}

/**
 * LBL-6 (a): one label as positioned HTML, sized in mm for printing through the driver.
 * renderBarcode returns trusted SVG markup for a barcode element; without it the data prints as text.
 */
export function toLabelHtml(
  template: LabelTemplate,
  renderBarcode?: (element: Extract<LabelElement, { type: "barcode" }>) => string,
): string {
  const boxes = template.elements.map((element) => {
    if (element.type === "text") {
      const down = element.rotate === 90 ? " down" : "";
      const centre = element.align === "center" ? ";text-align:center" : "";
      const clip = element.maxLines !== undefined ? `;max-height:${element.maxLines}em;overflow:hidden` : "";
      // Rotated text runs along wMm (vertical-rl), so it takes a height, and text-align centres it down the label.
      const along = element.wMm !== undefined && element.rotate === 90 ? `;height:${element.wMm}mm${centre}` : "";
      const wrap = element.wMm !== undefined && element.rotate !== 90 ? `;width:${element.wMm}mm;white-space:pre-line;overflow-wrap:anywhere${centre}${clip}` : "";
      return `<div class="el${down}" style="left:${element.xMm}mm;top:${element.yMm}mm;font-size:${element.fontPt}pt;font-weight:${element.bold ? 700 : 400}${wrap}${along}">${escapeHtml(element.text)}</div>`;
    }
    if (element.type === "barcode") {
      const inner = renderBarcode ? renderBarcode(element) : escapeHtml(element.data);
      return `<div class="el barcode" style="left:${element.xMm}mm;top:${element.yMm}mm;width:${element.heightMm}mm;height:${element.heightMm}mm">${inner}</div>`;
    }
    return `<div class="el box" style="left:${element.xMm}mm;top:${element.yMm}mm;width:${element.wMm}mm;height:${element.hMm}mm"></div>`;
  });
  return `<article class="print-label" style="width:${template.widthMm}mm;height:${template.heightMm}mm">${boxes.join("")}</article>`;
}

function escapeHtml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

export function spineTemplate(): LabelTemplate {
  return {
    name: "spine",
    widthMm: 20,
    heightMm: 40,
    gapMm: ROLL_GAP_MM,
    columns: 4,
    elements: [
      { type: "text", xMm: 15.5, yMm: 2, text: "{{spine.lines}}", fontPt: 8.5, bold: true, rotate: 90, wMm: 36, align: "center" },
    ],
  };
}

export function ownershipTemplate(): LabelTemplate {
  return {
    name: "ownership",
    widthMm: 20,
    heightMm: 40,
    gapMm: ROLL_GAP_MM,
    columns: 4,
    // Name, address, QR code and barcode stack centred on the 40 mm label, with 1.2 mm clear above and below the QR code.
    elements: [
      { type: "text", xMm: 1, yMm: 3.5, text: "{{library.name}}", fontPt: 8.5, bold: true, wMm: 18, maxLines: 2, align: "center" },
      { type: "text", xMm: 1, yMm: 10.5, text: "{{library.address}}", fontPt: 6.5, bold: true, wMm: 18, maxLines: 2, align: "center" },
      { type: "barcode", xMm: 2, yMm: 16.3, symbology: "qrcode", data: "{{barcode}}", heightMm: 16, humanReadable: false },
      { type: "text", xMm: 1, yMm: 33.5, text: "{{barcode}}", fontPt: 8.5, bold: true, wMm: 18, align: "center" },
    ],
  };
}

/** One row of the four-across stock. startColumn is 0–3 for a roll already partly used. */
export function labelRow(labels: LabelTemplate[], startColumn: number): LabelTemplate[] {
  const columns = labels[0]?.columns ?? 4;
  const blanks = Math.max(0, Math.min(columns - 1, startColumn));
  const blank = labels[0]
    ? { ...labels[0], elements: [] }
    : { name: "blank", widthMm: 20, heightMm: 40, gapMm: ROLL_GAP_MM, columns: 4, elements: [] };
  return [...Array.from({ length: blanks }, () => blank), ...labels];
}

export type LabelKind = "both" | "spine" | "ownership";

/** LBL-10: the labels one copy needs. "both" is the pair, ownership then spine; staff can also print just one kind. */
export function labelsFor(kind: LabelKind): LabelTemplate[] {
  if (kind === "spine") return [spineTemplate()];
  if (kind === "ownership") return [ownershipTemplate()];
  return [ownershipTemplate(), spineTemplate()];
}

/** LBL-10: lay labels across the four-across roll, starting at startColumn (0-based), one array per printed row. */
export function labelRows(labels: LabelTemplate[], startColumn: number): LabelTemplate[][] {
  const columns = labels[0]?.columns ?? 4;
  const all = labelRow(labels, startColumn);
  const rows: LabelTemplate[][] = [];
  for (let index = 0; index < all.length; index += columns) rows.push(all.slice(index, index + columns));
  return rows;
}

/** LBL-6 (a): the width of one printed row of the roll, which is the page width the driver prints. */
export function rowWidthMm(template: LabelTemplate): number {
  return template.columns * template.widthMm + (template.columns - 1) * template.gapMm;
}

export function rulerHtml(template: LabelTemplate): string {
  const ticks = Array.from({ length: Math.ceil(template.widthMm) + 1 }, (_item, mm) => {
    const tall = mm % 10 === 0;
    return `<i style="left:${mm}mm;height:${tall ? 4 : 2}mm"></i>`;
  }).join("");
  return `<div class="ruler">${ticks}</div>${toLabelHtml(template)}`;
}
