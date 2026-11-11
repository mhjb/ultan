export type LabelElement =
  | {
      type: "text";
      xMm: number;
      yMm: number;
      text: string;
      fontPt: number;
      bold?: boolean;
      rotate?: 0 | 90;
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
  libraryShortName: string;
  address: string;
  barcode: string;
  callNumber: string;
  spineLines: string[];
  branchCode: string;
  title: string;
};

const DOTS_PER_MM = 8;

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
    case "library.shortName":
      return data.libraryShortName;
    case "library.address":
      return data.address;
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
    if (element.type === "text" && element.text.includes("{{callnumber.lines}}")) {
      const lineHeight = element.fontPt * 0.4;
      data.spineLines.forEach((line, index) => {
        elements.push({ ...element, text: line, yMm: element.yMm + index * lineHeight });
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
      const orientation = element.rotate === 90 ? "R" : "N";
      lines.push(`^FO${x},${y}^A0${orientation},${heightDots},${heightDots}^FD${escapeZpl(element.text)}^FS`);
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

export function toLabelHtml(template: LabelTemplate): string {
  const boxes = template.elements.map((element) => {
    if (element.type === "text") {
      const transform = element.rotate === 90 ? "rotate(90deg)" : "none";
      return `<div class="el" style="left:${element.xMm}mm;top:${element.yMm}mm;font-size:${element.fontPt}pt;font-weight:${element.bold ? 600 : 400};transform:${transform};transform-origin:left top">${escapeHtml(element.text)}</div>`;
    }
    if (element.type === "barcode") {
      return `<div class="el barcode" style="left:${element.xMm}mm;top:${element.yMm}mm">${escapeHtml(element.data)}</div>`;
    }
    return `<div class="el box" style="left:${element.xMm}mm;top:${element.yMm}mm;width:${element.wMm}mm;height:${element.hMm}mm"></div>`;
  });
  return `<article class="label" style="width:${template.widthMm}mm;height:${template.heightMm}mm">${boxes.join("")}</article>`;
}

function escapeHtml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

export function spineTemplate(): LabelTemplate {
  return {
    name: "spine",
    widthMm: 20,
    heightMm: 40,
    gapMm: 2,
    columns: 4,
    elements: [
      { type: "text", xMm: 2, yMm: 4, text: "{{library.shortName}}", fontPt: 7, rotate: 90 },
      { type: "text", xMm: 8, yMm: 4, text: "{{callnumber.lines}}", fontPt: 8, bold: true, rotate: 90 },
    ],
  };
}

export function ownershipTemplate(): LabelTemplate {
  return {
    name: "ownership",
    widthMm: 20,
    heightMm: 40,
    gapMm: 2,
    columns: 4,
    elements: [
      { type: "text", xMm: 2, yMm: 2, text: "{{library.shortName}}", fontPt: 7, bold: true },
      { type: "text", xMm: 2, yMm: 6, text: "{{library.address}}", fontPt: 6 },
      { type: "barcode", xMm: 4, yMm: 14, symbology: "qrcode", data: "{{barcode}}", heightMm: 16, humanReadable: false },
      { type: "text", xMm: 2, yMm: 34, text: "{{barcode}}", fontPt: 7 },
    ],
  };
}

/** One row of the four-across stock. startColumn is 0–3 for a roll already partly used. */
export function labelRow(labels: LabelTemplate[], startColumn: number): LabelTemplate[] {
  const columns = labels[0]?.columns ?? 4;
  const blanks = Math.max(0, Math.min(columns - 1, startColumn));
  const blank = labels[0]
    ? { ...labels[0], elements: [] }
    : { name: "blank", widthMm: 20, heightMm: 40, gapMm: 2, columns: 4, elements: [] };
  return [...Array.from({ length: blanks }, () => blank), ...labels];
}

export function rulerHtml(template: LabelTemplate): string {
  const ticks = Array.from({ length: Math.ceil(template.widthMm) + 1 }, (_item, mm) => {
    const tall = mm % 10 === 0;
    return `<i style="left:${mm}mm;height:${tall ? 4 : 2}mm"></i>`;
  }).join("");
  return `<div class="ruler">${ticks}</div>${toLabelHtml(template)}`;
}
