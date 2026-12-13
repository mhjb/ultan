import { z } from "zod";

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
      /** LBL-3: the width of a linear barcode (Code 128, Code 39); a QR code is square, heightMm each way. */
      wMm?: number;
      humanReadable: boolean;
    }
  | { type: "box"; xMm: number; yMm: number; wMm: number; hMm: number };

export type LabelTemplate = {
  name: string;
  widthMm: number;
  heightMm: number;
  gapMm: number;
  columns: number;
  /** LBL-8: shift every element across (x) and down (y) by this many mm, to line the print up with the stock. */
  nudgeXMm?: number;
  nudgeYMm?: number;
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
    case "library.name.lines":
      // LBL-1: the library name one word per line, as on the old Koha spines.
      return data.libraryName.split(/\s+/).filter(Boolean).join("\n");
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
    case "spine.lines":
      // The starting spine before LBL-3 split it into its two parts; kept so saved templates still print.
      return [...data.libraryName.split(/\s+/).filter(Boolean), ...data.spineLines].join("\n");
    default:
      return "";
  }
}

export function resolveTemplate(template: LabelTemplate, data: LabelData): LabelTemplate {
  const elements: LabelElement[] = [];
  for (const element of template.elements) {
    // LBL-1, LBL-3: text that reads down the spine, or level text with no wrap width, prints one line per element,
    // so each line of the field and each line a placeholder gives (such as {{callnumber.lines}}) is its own line.
    if (element.type === "text" && (element.rotate === 90 || element.wMm === undefined)) {
      const lines = applyPlaceholders(element.text, data).split("\n").map((line) => line.trimEnd()).filter((line) => line.trim() !== "");
      if (lines.length === 0) continue;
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
    // LBL-8: ZPL field origins cannot be negative, so a nudge past the edge stops at it.
    const x = Math.max(0, mmToDots(element.xMm + (template.nudgeXMm ?? 0)));
    const y = Math.max(0, mmToDots(element.yMm + (template.nudgeYMm ?? 0)));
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
      // ^BY sets the narrow bar to whole dots; 2 dots (0.25 mm) suits the 203 dpi head (LBL-5).
      lines.push(`^FO${x},${y}^BY2^${code},${barcodeHeight},${readable},N,N^FD${escapeZpl(element.data)}^FS`);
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
  const nudgeX = template.nudgeXMm ?? 0;
  const nudgeY = template.nudgeYMm ?? 0;
  const boxes = template.elements.map((raw) => {
    // LBL-8: the nudge moves every element, so the label's own outline stays where the stock is.
    const element = nudgeX || nudgeY ? { ...raw, xMm: round(raw.xMm + nudgeX), yMm: round(raw.yMm + nudgeY) } : raw;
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
      const width = element.symbology === "qrcode" ? element.heightMm : (element.wMm ?? element.heightMm * 2);
      return `<div class="el barcode" style="left:${element.xMm}mm;top:${element.yMm}mm;width:${width}mm;height:${element.heightMm}mm">${inner}</div>`;
    }
    return `<div class="el box" style="left:${element.xMm}mm;top:${element.yMm}mm;width:${element.wMm}mm;height:${element.hMm}mm"></div>`;
  });
  return `<article class="print-label" style="width:${template.widthMm}mm;height:${template.heightMm}mm">${boxes.join("")}</article>`;
}

function round(mm: number): number {
  return Math.round(mm * 100) / 100;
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
      { type: "text", xMm: 15.5, yMm: 2, text: "{{library.name.lines}}\n{{callnumber.lines}}", fontPt: 8.5, bold: true, rotate: 90, wMm: 36, align: "center" },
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
export function labelsFor(kind: LabelKind, layout: LabelLayout = defaultLabelLayout()): LabelTemplate[] {
  const spine = layoutTemplate(layout, "spine");
  const ownership = layoutTemplate(layout, "ownership");
  if (kind === "spine") return [spine];
  if (kind === "ownership") return [ownership];
  return [ownership, spine];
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

/**
 * LBL-3: the label templates staff edit in settings. Both labels share one roll, so the media size
 * (label width and height, the gap between labels, labels across) and the LBL-8 nudge are set once,
 * and each label kind has its own list of elements.
 */
export type LabelLayout = {
  widthMm: number;
  heightMm: number;
  gapMm: number;
  columns: number;
  nudgeXMm: number;
  nudgeYMm: number;
  ownership: LabelElement[];
  spine: LabelElement[];
};

export const LABEL_LAYOUT_SETTING = "label_layout";

/** LBL-3: the most elements one label may have, so the editor stays a short table. */
export const MAX_LABEL_ELEMENTS = 12;

export const LABEL_PLACEHOLDERS: { key: string; meaning: string }[] = [
  { key: "{{library.name}}", meaning: "Library name" },
  { key: "{{library.shortName}}", meaning: "Short name" },
  { key: "{{library.address}}", meaning: "Label address, one line per comma" },
  { key: "{{barcode}}", meaning: "Copy barcode" },
  { key: "{{callnumber}}", meaning: "Call number on one line" },
  { key: "{{callnumber.lines}}", meaning: "Call number split at its breaks, one line each" },
  { key: "{{library.name.lines}}", meaning: "Library name, one word per line" },
  { key: "{{branch.code}}", meaning: "Home branch code" },
  { key: "{{title | truncate: 30}}", meaning: "Title, cut to 30 characters" },
];

const mm = (min: number, max: number) => z.number().finite().min(min).max(max);

const textElementSchema = z.object({
  type: z.literal("text"),
  xMm: mm(-20, 200),
  yMm: mm(-20, 200),
  text: z.string().max(300),
  fontPt: mm(2, 72),
  bold: z.boolean().optional(),
  rotate: z.union([z.literal(0), z.literal(90)]).optional(),
  wMm: mm(0.5, 200).optional(),
  maxLines: z.number().int().min(1).max(20).optional(),
  align: z.literal("center").optional(),
});

const barcodeElementSchema = z.object({
  type: z.literal("barcode"),
  xMm: mm(-20, 200),
  yMm: mm(-20, 200),
  symbology: z.enum(["qrcode", "code128", "code39"]),
  data: z.string().max(300),
  heightMm: mm(1, 200),
  wMm: mm(1, 200).optional(),
  humanReadable: z.boolean(),
});

const boxElementSchema = z.object({
  type: z.literal("box"),
  xMm: mm(-20, 200),
  yMm: mm(-20, 200),
  wMm: mm(0.1, 200),
  hMm: mm(0.1, 200),
});

const elementSchema = z.discriminatedUnion("type", [textElementSchema, barcodeElementSchema, boxElementSchema]);

export const labelLayoutSchema = z.object({
  widthMm: mm(5, 104),
  heightMm: mm(5, 300),
  gapMm: mm(0, 50),
  columns: z.number().int().min(1).max(8),
  nudgeXMm: mm(-10, 10),
  nudgeYMm: mm(-10, 10),
  ownership: z.array(elementSchema).max(MAX_LABEL_ELEMENTS),
  spine: z.array(elementSchema).max(MAX_LABEL_ELEMENTS),
});

/** LBL-3: the starting templates are the Koha-style labels (LBL-1, LBL-2) on the 20 × 40 mm, four-across roll (LBL-10). */
export function defaultLabelLayout(): LabelLayout {
  const spine = spineTemplate();
  const ownership = ownershipTemplate();
  return {
    widthMm: spine.widthMm,
    heightMm: spine.heightMm,
    gapMm: spine.gapMm,
    columns: spine.columns,
    nudgeXMm: 0,
    nudgeYMm: 0,
    ownership: ownership.elements,
    spine: spine.elements,
  };
}

/** LBL-3: the saved layout, or the starting one when nothing valid is saved, so labels always print. */
export function parseLabelLayout(raw: string | null | undefined): LabelLayout {
  if (!raw) return defaultLabelLayout();
  try {
    const parsed = labelLayoutSchema.safeParse(JSON.parse(raw));
    return parsed.success ? (parsed.data as LabelLayout) : defaultLabelLayout();
  } catch {
    return defaultLabelLayout();
  }
}

export function layoutTemplate(layout: LabelLayout, kind: "spine" | "ownership"): LabelTemplate {
  return {
    name: kind,
    widthMm: layout.widthMm,
    heightMm: layout.heightMm,
    gapMm: layout.gapMm,
    columns: layout.columns,
    nudgeXMm: layout.nudgeXMm,
    nudgeYMm: layout.nudgeYMm,
    elements: layout[kind],
  };
}

export type LabelElementKind = "text" | "qrcode" | "code128" | "code39" | "box";

/** LBL-3: one element as the editor's form fields: every number as text, so a blank stays blank. */
export type LabelElementFields = {
  type: LabelElementKind | "";
  text: string;
  x: string;
  y: string;
  w: string;
  size: string;
  lines: string;
  bold: boolean;
  centre: boolean;
  down: boolean;
  readable: boolean;
};

export function elementFields(element: LabelElement): LabelElementFields {
  const blank = { text: "", w: "", lines: "", bold: false, centre: false, down: false, readable: false };
  if (element.type === "text") {
    return {
      ...blank,
      type: "text",
      text: element.text,
      x: String(element.xMm),
      y: String(element.yMm),
      w: element.wMm === undefined ? "" : String(element.wMm),
      size: String(element.fontPt),
      lines: element.maxLines === undefined ? "" : String(element.maxLines),
      bold: Boolean(element.bold),
      centre: element.align === "center",
      down: element.rotate === 90,
    };
  }
  if (element.type === "barcode") {
    return {
      ...blank,
      type: element.symbology,
      text: element.data,
      x: String(element.xMm),
      y: String(element.yMm),
      w: element.wMm === undefined ? "" : String(element.wMm),
      size: String(element.heightMm),
      readable: element.humanReadable,
    };
  }
  return { ...blank, type: "box", x: String(element.xMm), y: String(element.yMm), w: String(element.wMm), size: String(element.hMm) };
}

const KIND_NAMES = { ownership: "Barcode label", spine: "Spine label" } as const;

/**
 * LBL-3: read the editor's form. Fields are named roll.width, roll.height, roll.gap, roll.columns, roll.nudgeX,
 * roll.nudgeY, and spine.N.type, spine.N.text, spine.N.x … (and ownership.N.…) for each element row.
 * A row with no type, or with its remove box ticked, is left out. Problems name the row a person sees.
 */
export function layoutFromForm(form: Record<string, string>): { layout: LabelLayout; problems: string[] } {
  const problems: string[] = [];
  const number = (key: string, name: string, fallback: number, min: number, max: number, whole = false): number => {
    const raw = (form[key] ?? "").trim();
    if (raw === "") {
      problems.push(`${name} is needed.`);
      return fallback;
    }
    const value = Number(raw);
    if (!Number.isFinite(value) || value < min || value > max || (whole && !Number.isInteger(value))) {
      problems.push(`${name} must be ${whole ? "a whole number" : "a number"} from ${min} to ${max}.`);
      return fallback;
    }
    return value;
  };
  const optional = (key: string, name: string, min: number, max: number, whole = false): number | undefined => {
    if ((form[key] ?? "").trim() === "") return undefined;
    return number(key, name, min, min, max, whole);
  };
  const ticked = (key: string) => form[key] === "1" || form[key] === "on";
  const start = defaultLabelLayout();
  const layout: LabelLayout = {
    widthMm: number("roll.width", "Label width", start.widthMm, 5, 104),
    heightMm: number("roll.height", "Label height", start.heightMm, 5, 300),
    gapMm: number("roll.gap", "Gap between labels", start.gapMm, 0, 50),
    columns: number("roll.columns", "Labels across", start.columns, 1, 8, true),
    nudgeXMm: optional("roll.nudgeX", "Shift across", -10, 10) ?? 0,
    nudgeYMm: optional("roll.nudgeY", "Shift down", -10, 10) ?? 0,
    ownership: [],
    spine: [],
  };
  if (layout.columns * layout.widthMm + (layout.columns - 1) * layout.gapMm > 104) {
    problems.push("The row is wider than the printer's 104 mm: use fewer labels across, narrower labels or a smaller gap.");
  }
  for (const kind of ["ownership", "spine"] as const) {
    for (let index = 0; index <= MAX_LABEL_ELEMENTS; index += 1) {
      const key = (field: string) => `${kind}.${index}.${field}`;
      const type = (form[key("type")] ?? "").trim();
      if (!type || ticked(key("remove"))) continue;
      const row = `${KIND_NAMES[kind]}, row ${index + 1}`;
      if (layout[kind].length >= MAX_LABEL_ELEMENTS) {
        problems.push(`${KIND_NAMES[kind]} can have at most ${MAX_LABEL_ELEMENTS} rows.`);
        break;
      }
      const xMm = number(key("x"), `${row}: x`, 0, -20, 200);
      const yMm = number(key("y"), `${row}: y`, 0, -20, 200);
      const text = (form[key("text")] ?? "").replace(/\r\n/g, "\n");
      if (text.length > 300) problems.push(`${row}: the text is longer than 300 characters.`);
      if (type === "text") {
        if (!text.trim()) problems.push(`${row}: the text is empty.`);
        const element: LabelElement = { type: "text", xMm, yMm, text: text.slice(0, 300), fontPt: number(key("size"), `${row}: size`, 9, 2, 72) };
        const wMm = optional(key("w"), `${row}: width`, 0.5, 200);
        const maxLines = optional(key("lines"), `${row}: lines`, 1, 20, true);
        if (wMm !== undefined) element.wMm = wMm;
        if (maxLines !== undefined) element.maxLines = maxLines;
        if (ticked(key("bold"))) element.bold = true;
        if (ticked(key("centre"))) element.align = "center";
        if (ticked(key("down"))) element.rotate = 90;
        layout[kind].push(element);
      } else if (type === "qrcode" || type === "code128" || type === "code39") {
        if (!text.trim()) problems.push(`${row}: the barcode data is empty.`);
        const element: LabelElement = {
          type: "barcode",
          xMm,
          yMm,
          symbology: type,
          data: text.slice(0, 300),
          heightMm: number(key("size"), `${row}: size`, 10, 1, 200),
          humanReadable: type !== "qrcode" && ticked(key("readable")),
        };
        const wMm = type === "qrcode" ? undefined : optional(key("w"), `${row}: width`, 1, 200);
        if (wMm !== undefined) element.wMm = wMm;
        layout[kind].push(element);
      } else if (type === "box") {
        layout[kind].push({
          type: "box",
          xMm,
          yMm,
          wMm: number(key("w"), `${row}: width`, 1, 0.1, 200),
          hMm: number(key("size"), `${row}: size`, 1, 0.1, 200),
        });
      } else {
        problems.push(`${row}: unknown type.`);
      }
    }
  }
  return { layout, problems };
}
