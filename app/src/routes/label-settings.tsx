import type { Context, Hono } from "hono";
import { z } from "zod";
import type { Database } from "../db/database.ts";
import { identity, setting } from "../db/queries.ts";
import { spineLines } from "../domain/call-number.ts";
import {
  elementFields,
  LABEL_LAYOUT_SETTING,
  LABEL_PLACEHOLDERS,
  labelsFor,
  layoutFromForm,
  MAX_LABEL_ELEMENTS,
  parseLabelLayout,
  resolveTemplate,
  rowWidthMm,
  type LabelData,
  type LabelElementFields,
  type LabelLayout,
} from "../domain/labels.ts";
import { csrfField, Layout } from "../web/layout.tsx";
import { ErrorPage } from "../web/pages.tsx";
import { flashRedirect, takeFlash } from "../web/flash.ts";
import { labelSheet } from "../web/label-sheet.ts";
import { staffShell } from "../web/staff-context.ts";

type Vars = { csrf: string; staffRole: string | null; form: Record<string, string> };

const KINDS = [
  { kind: "ownership", name: "Barcode label" },
  { kind: "spine", name: "Spine label" },
] as const;

const TYPES: { value: LabelElementFields["type"]; label: string }[] = [
  { value: "", label: "—" },
  { value: "text", label: "Text" },
  { value: "qrcode", label: "QR code" },
  { value: "code128", label: "Code 128" },
  { value: "code39", label: "Code 39" },
  { value: "box", label: "Box" },
];

const BLANK: LabelElementFields = { type: "", text: "", x: "", y: "", w: "", size: "", lines: "", bold: false, centre: false, down: false, readable: false };

/** LBL-3: the label template editor in Settings, with a live preview of a real copy's labels. */
export function registerLabelSettings(app: Hono<{ Variables: Vars }>, db: Database): void {
  const adminOnly = (c: Context<{ Variables: Vars }>) =>
    c.get("staffRole") === "admin"
      ? null
      : c.html(<ErrorPage title="Label templates" message="An admin has to do that." staff action={{ href: "/staff/settings", label: "Settings" }} />, 403);

  async function sample(): Promise<LabelData> {
    const library = await identity(db);
    const address = ((await setting(db, "label_address")) ?? "").trim() || ((await setting(db, "library_address")) ?? "");
    const item = await db.get<{ barcode: string; call_number: string; home_branch: string; title: string }>(
      `select i.barcode, i.call_number, i.home_branch, r.title from items i join records r on r.id = i.record_id
       where trim(i.call_number) != '' order by i.id desc limit 1`,
    );
    const callNumber = item?.call_number ?? "BS2095 .H86 2017";
    return {
      libraryName: library.name,
      libraryShortName: library.shortName,
      address,
      barcode: item?.barcode ?? "2026-0001",
      callNumber,
      spineLines: spineLines(callNumber),
      branchCode: item?.home_branch ?? "MAIN",
      title: item?.title ?? "Sample title",
    };
  }

  async function preview(layout: LabelLayout) {
    const data = await sample();
    const labels = labelsFor("both", layout).map((template) => resolveTemplate(template, data));
    const sheet = labelSheet(labels, 0);
    return (
      <section id="label-preview" class="labels-preview label-editor-preview">
        <p class="label">Preview: {data.barcode}</p>
        <div class="label-sheet" dangerouslySetInnerHTML={{ __html: sheet.html }} />
        <p class="field-hint">One row of the roll, {sheet.pageWidthMm} × {sheet.pageHeightMm} mm, with the barcode label then the spine label, as the Labels page prints them, shown at twice its size.</p>
      </section>
    );
  }

  function editor(c: Context<{ Variables: Vars }>, layout: LabelLayout, fields: Record<string, LabelElementFields[]>, problems: string[], previewSection: Awaited<ReturnType<typeof preview>>, saved: boolean) {
    const rowWidth = rowWidthMm({ name: "", widthMm: layout.widthMm, heightMm: layout.heightMm, gapMm: layout.gapMm, columns: layout.columns, elements: [] });
    return (
      <Layout title="Label templates" {...staffShell(c, "/staff/settings")} flash={takeFlash(c)}>
        <h1>Label templates</h1>
        <p class="muted"><a href="/staff/settings">Settings</a> · <a href="/staff/labels">Print labels</a></p>
        {problems.length ? (
          <div class="banner" role="alert">
            <p>Not saved yet:</p>
            <ul>{problems.map((problem) => <li>{problem}</li>)}</ul>
          </div>
        ) : null}
        {!saved && !problems.length ? <p class="banner">This preview is not saved yet.</p> : null}
        <form
          class="stack label-editor"
          method="post"
          action="/staff/settings/labels"
          hx-post="/staff/settings/labels/preview"
          hx-trigger="input delay:400ms, change"
          hx-target="#label-preview"
          hx-swap="outerHTML"
        >
          {csrfField(c.get("csrf"))}
          <fieldset>
            <legend class="label">Roll</legend>
            <div class="label-roll">
              <label class="field">Label width (mm)<input class="short" name="roll.width" inputmode="decimal" value={String(layout.widthMm)} /></label>
              <label class="field">Label height (mm)<input class="short" name="roll.height" inputmode="decimal" value={String(layout.heightMm)} /></label>
              <label class="field">Gap between labels (mm)<input class="short" name="roll.gap" inputmode="decimal" value={String(layout.gapMm)} /></label>
              <label class="field">Labels across<input class="short" name="roll.columns" inputmode="numeric" value={String(layout.columns)} /></label>
              <label class="field">Shift across (mm)<input class="short" name="roll.nudgeX" inputmode="decimal" value={String(layout.nudgeXMm)} /></label>
              <label class="field">Shift down (mm)<input class="short" name="roll.nudgeY" inputmode="decimal" value={String(layout.nudgeYMm)} /></label>
            </div>
            <span class="field-hint">
              One printed row is {rowWidth} mm wide; the printer takes up to 104 mm. Shift moves everything on every label, for when the print sits off the stock (minus moves left or up).
            </span>
          </fieldset>
          {KINDS.map(({ kind, name }) => (
            <fieldset>
              <legend class="label">{name}</legend>
              <div class="label-elements">
                <table class="copies-table">
                  <thead>
                    <tr>
                      <th>Type</th><th>Text or data</th><th>x</th><th>y</th><th>Width</th><th>Size</th><th>Lines</th>
                      <th>Bold</th><th>Centre</th><th>Down</th><th>Number</th><th>Remove</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(fields[kind] ?? []).map((row, index) => <ElementRow kind={kind} index={index} row={row} />)}
                  </tbody>
                </table>
              </div>
            </fieldset>
          ))}
          <details class="fold">
            <summary>How the fields work</summary>
            <ul>
              <li>Positions and sizes are in mm from the label's top left corner. x and y place the element's top left.</li>
              <li>Size is the font size in points for text, and the height in mm for a barcode, QR code or box. A QR code is square.</li>
              <li>Width wraps text to that width (Centre centres it there). For text that reads down the spine, Width is its length down the label. For a box or a Code 128 or Code 39 barcode it is the width.</li>
              <li>Each line of the text box prints as its own line, so on the spine you can delete the line with the library name, or add your own. Lines is the most wrapped lines text with a width may take; the rest is cut off. Down turns text to read down the spine. Number prints the number under a Code 128 or Code 39 barcode.</li>
              <li>To add a row, pick a type in the empty last row and press Preview. Clear a type or tick Remove to drop a row.</li>
            </ul>
            <p class="label">Placeholders</p>
            <ul>{LABEL_PLACEHOLDERS.map((item) => <li><code>{item.key}</code> {item.meaning}</li>)}</ul>
            <p class="field-hint">A text row with Down and Centre ticked keeps its lines in one block centred across the label, shrinking the text when there are many lines. Saved templates that still use <code>{"{{spine.lines}}"}</code> print the library name and call number as before.</p>
          </details>
          <div class="row-actions">
            <button class="btn primary" type="submit" name="action" value="save">Save</button>
            <button class="btn" type="submit" name="action" value="preview">Preview</button>
            <button class="btn" type="submit" name="action" value="reset">Back to the starting templates</button>
          </div>
        </form>
        {previewSection}
      </Layout>
    );
  }

  function fieldsOf(layout: LabelLayout): Record<string, LabelElementFields[]> {
    return {
      ownership: [...layout.ownership.map(elementFields), BLANK].slice(0, MAX_LABEL_ELEMENTS),
      spine: [...layout.spine.map(elementFields), BLANK].slice(0, MAX_LABEL_ELEMENTS),
    };
  }

  app.get("/staff/settings/labels", async (c) => {
    const denied = adminOnly(c);
    if (denied) return denied;
    const layout = parseLabelLayout(await setting(db, LABEL_LAYOUT_SETTING));
    return c.html(editor(c, layout, fieldsOf(layout), [], await preview(layout), true));
  });

  app.post("/staff/settings/labels/preview", async (c) => {
    const denied = adminOnly(c);
    if (denied) return denied;
    const { layout } = layoutFromForm(c.get("form"));
    return c.html(await preview(layout));
  });

  app.post("/staff/settings/labels", async (c) => {
    const denied = adminOnly(c);
    if (denied) return denied;
    const form = c.get("form");
    const action = z.enum(["save", "preview", "reset"]).catch("save").parse(form.action);
    if (action === "reset") {
      await db.run("delete from settings where key = ?", [LABEL_LAYOUT_SETTING]);
      return flashRedirect(c, "/staff/settings/labels", "Label templates are back to the starting ones.");
    }
    const { layout, problems } = layoutFromForm(form);
    if (action === "preview" || problems.length) {
      return c.html(editor(c, layout, fieldsOf(layout), problems, await preview(layout), false), problems.length ? 422 : 200);
    }
    await db.run(
      "insert into settings (key, value) values (?, ?) on conflict(key) do update set value = excluded.value",
      [LABEL_LAYOUT_SETTING, JSON.stringify(layout)],
    );
    return flashRedirect(c, "/staff/settings/labels", "Label templates saved.");
  });
}

function ElementRow(props: { kind: string; index: number; row: LabelElementFields }) {
  const name = (field: string) => `${props.kind}.${props.index}.${field}`;
  const { row } = props;
  const check = (field: string, on: boolean, label: string) => (
    <td><input type="checkbox" name={name(field)} value="1" checked={on} aria-label={`${label}, row ${props.index + 1}`} /></td>
  );
  const number = (field: string, value: string, label: string) => (
    <td><input class="tiny" name={name(field)} inputmode="decimal" value={value} aria-label={`${label}, row ${props.index + 1}`} /></td>
  );
  return (
    <tr>
      <td>
        <select name={name("type")} aria-label={`Type, row ${props.index + 1}`}>
          {TYPES.map((type) => <option value={type.value} selected={row.type === type.value}>{type.label}</option>)}
        </select>
      </td>
      <td><textarea name={name("text")} rows={row.text.includes("\n") ? 2 : 1} aria-label={`Text or data, row ${props.index + 1}`}>{row.text}</textarea></td>
      {number("x", row.x, "x")}
      {number("y", row.y, "y")}
      {number("w", row.w, "Width")}
      {number("size", row.size, "Size")}
      {number("lines", row.lines, "Lines")}
      {check("bold", row.bold, "Bold")}
      {check("centre", row.centre, "Centre")}
      {check("down", row.down, "Down")}
      {check("readable", row.readable, "Number")}
      {row.type ? check("remove", false, "Remove") : <td></td>}
    </tr>
  );
}
