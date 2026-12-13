import { describe, expect, it } from "vitest";
import {
  defaultLabelLayout,
  elementFields,
  labelsFor,
  layoutFromForm,
  parseLabelLayout,
  resolveTemplate,
  toLabelHtml,
  toZpl,
  type LabelData,
  type LabelLayout,
} from "../../src/domain/labels.ts";

const data: LabelData = {
  libraryName: "Example Library",
  libraryShortName: "Example",
  address: "1 Example St, Exampleton",
  barcode: "2026-0001",
  callNumber: "BS2095 .H86 2017",
  spineLines: ["BS2095", ".H86", "2017"],
  branchCode: "MAIN",
  title: "Example title",
};

/** The editor's form for a layout, as the browser would post it. */
function formFor(layout: LabelLayout): Record<string, string> {
  const form: Record<string, string> = {
    "roll.width": String(layout.widthMm),
    "roll.height": String(layout.heightMm),
    "roll.gap": String(layout.gapMm),
    "roll.columns": String(layout.columns),
    "roll.nudgeX": String(layout.nudgeXMm),
    "roll.nudgeY": String(layout.nudgeYMm),
  };
  for (const kind of ["ownership", "spine"] as const) {
    layout[kind].forEach((element, index) => {
      const fields = elementFields(element);
      for (const [key, value] of Object.entries(fields)) {
        if (typeof value === "boolean") {
          if (value) form[`${kind}.${index}.${key}`] = "1";
        } else form[`${kind}.${index}.${key}`] = value;
      }
    });
  }
  return form;
}

describe("LBL-3 label templates stored as data", () => {
  it("LBL-3 starts from the Koha-style spine and barcode labels", () => {
    const layout = defaultLabelLayout();
    expect(layout).toMatchObject({ widthMm: 20, heightMm: 40, gapMm: 3, columns: 4, nudgeXMm: 0, nudgeYMm: 0 });
    expect(layout.spine[0]).toMatchObject({ type: "text", text: "{{library.name.lines}}\n{{callnumber.lines}}", rotate: 90 });
    expect(layout.ownership.some((element) => element.type === "barcode" && element.symbology === "qrcode")).toBe(true);
  });

  it("LBL-3 falls back to the starting templates when the saved layout is missing or invalid", () => {
    expect(parseLabelLayout(null)).toEqual(defaultLabelLayout());
    expect(parseLabelLayout("not json")).toEqual(defaultLabelLayout());
    expect(parseLabelLayout(JSON.stringify({ ...defaultLabelLayout(), widthMm: 999 }))).toEqual(defaultLabelLayout());
  });

  it("LBL-3 reads the editor form back into the same layout", () => {
    const layout = defaultLabelLayout();
    const { layout: read, problems } = layoutFromForm(formFor(layout));
    expect(problems).toEqual([]);
    expect(read).toEqual(layout);
    expect(parseLabelLayout(JSON.stringify(read))).toEqual(layout);
  });

  it("LBL-3 adds, edits and removes elements from the form", () => {
    const form = formFor(defaultLabelLayout());
    form["ownership.0.remove"] = "1";
    form["spine.1.type"] = "text";
    form["spine.1.text"] = "{{title | truncate: 10}}";
    form["spine.1.x"] = "1";
    form["spine.1.y"] = "35";
    form["spine.1.size"] = "6";
    form["ownership.4.type"] = "code128";
    form["ownership.4.text"] = "{{barcode}}";
    form["ownership.4.x"] = "1";
    form["ownership.4.y"] = "30";
    form["ownership.4.w"] = "18";
    form["ownership.4.size"] = "6";
    form["ownership.4.readable"] = "1";
    const { layout, problems } = layoutFromForm(form);
    expect(problems).toEqual([]);
    expect(layout.ownership).toHaveLength(4);
    expect(layout.ownership[0]).toMatchObject({ type: "text", text: "{{library.address}}" });
    expect(layout.ownership[3]).toEqual({ type: "barcode", symbology: "code128", data: "{{barcode}}", xMm: 1, yMm: 30, wMm: 18, heightMm: 6, humanReadable: true });
    const spine = resolveTemplate(labelsFor("spine", layout)[0]!, data);
    expect(spine.elements.some((element) => element.type === "text" && element.text === "Example t…")).toBe(true);
  });

  it("LBL-3 names the row and field of every problem, and refuses a row wider than the printer", () => {
    const form = formFor(defaultLabelLayout());
    form["spine.0.x"] = "abc";
    form["ownership.1.size"] = "";
    form["roll.width"] = "30";
    const { problems } = layoutFromForm(form);
    expect(problems).toContain("Spine label, row 1: x must be a number from -20 to 200.");
    expect(problems).toContain("Barcode label, row 2: size is needed.");
    expect(problems.some((problem) => problem.includes("wider than the printer"))).toBe(true);
  });

  it("LBL-3 sets the roll size each label prints at", () => {
    const layout = { ...defaultLabelLayout(), widthMm: 25, gapMm: 2, columns: 3 };
    const [ownership, spine] = labelsFor("both", layout);
    expect(ownership).toMatchObject({ name: "ownership", widthMm: 25, gapMm: 2, columns: 3 });
    expect(spine).toMatchObject({ name: "spine", widthMm: 25 });
  });
});

describe("LBL-1 spine lines in the template", () => {
  const spineWith = (text: string) => resolveTemplate(labelsFor("spine", { ...defaultLabelLayout(), spine: [{ ...defaultLabelLayout().spine[0]!, text } as never] })[0]!, data);
  const texts = (text: string) => spineWith(text).elements.map((element) => element.type === "text" && element.text);

  it("LBL-1 prints each line of the field and of each placeholder as its own spine line", () => {
    expect(texts("{{library.name.lines}}\n{{callnumber.lines}}")).toEqual(["Example", "Library", "BS2095", ".H86", "2017"]);
  });

  it("LBL-1 drops the library name when its line is deleted, and centres the shorter block", () => {
    expect(texts("{{callnumber.lines}}")).toEqual(["BS2095", ".H86", "2017"]);
    const xs = spineWith("{{callnumber.lines}}").elements.map((element) => element.xMm);
    expect((xs[0]! + xs[2]!) / 2).toBeCloseTo(10 - 3.4 / 2);
  });

  it("LBL-1 still prints templates saved with {{spine.lines}}", () => {
    expect(texts("{{spine.lines}}")).toEqual(["Example", "Library", "BS2095", ".H86", "2017"]);
  });

  it("LBL-1 leaves out blank lines, such as a copy with no call number", () => {
    expect(resolveTemplate(labelsFor("spine")[0]!, { ...data, spineLines: [] }).elements.map((element) => element.type === "text" && element.text)).toEqual(["Example", "Library"]);
  });
});

describe("LBL-8 nudge offsets", () => {
  it("LBL-8 shifts every element in the HTML and the ZPL, never past the ZPL origin", () => {
    const layout = { ...defaultLabelLayout(), nudgeXMm: 1, nudgeYMm: -0.5 };
    const ownership = resolveTemplate(labelsFor("ownership", layout)[0]!, data);
    const html = toLabelHtml(ownership);
    expect(html).toContain("left:2mm;top:3mm");
    expect(html).toContain('style="width:20mm;height:40mm"');
    expect(toZpl(ownership)).toContain("^FO16,24^");
    const far = resolveTemplate(labelsFor("ownership", { ...layout, nudgeXMm: -5 })[0]!, data);
    expect(toZpl(far)).toContain("^FO0,24^");
  });
});
