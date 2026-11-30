/**
 * NOTE-3 / NOTE-8: every email the library sends comes from an editable template.
 * Pure functions only; templates are stored in `notice_templates` (kind, subject, body).
 * A kind with no stored row uses its default here, so new kinds need no migration.
 */

export type TemplateKind = "digest" | "hold_ready" | "sign_in";

export type TemplateDefinition = {
  kind: TemplateKind;
  name: string;
  /** When the email goes out, for the template page. */
  when: string;
  placeholders: { token: string; meaning: string }[];
  /** Placeholders the body must keep, or the email would not work. */
  required: string[];
  subject: string;
  body: string;
};

export const TEMPLATES: TemplateDefinition[] = [
  {
    kind: "hold_ready",
    name: "Holds ready for pickup",
    when: "Sent from the Holds report when staff press Email for a borrower: one email listing every book waiting for them. Staff can still change the words for one email before sending.",
    placeholders: [
      { token: "{{patron.first_name}}", meaning: "borrower's preferred or first name" },
      { token: "{{#items}} … {{/items}}", meaning: "repeat the lines between for each book waiting" },
      { token: "{{item.title}}", meaning: "title of the book (inside the repeat)" },
      { token: "{{item.author}}", meaning: "author of the book, first name first (inside the repeat)" },
      { token: "{{item.pickup_branch}}", meaning: "branch to collect it from (inside the repeat)" },
      { token: "{{item.expires}}", meaning: "last day it is kept, e.g. Mon, 7 Dec (inside the repeat)" },
      { token: "{{library.name}}", meaning: "library name" },
      { token: "{{library.address}}", meaning: "address from Settings" },
    ],
    required: ["{{item.title}}"],
    subject: "Ready to pick up at {{library.name}}",
    body: [
      "Kia ora {{patron.first_name}},",
      "",
      "Ready for you to pick up:",
      "{{#items}}• <em>{{item.title}}</em>: collect from {{item.pickup_branch}} by {{item.expires}}",
      "{{/items}}",
      "",
      "{{library.address}}",
      "",
      "If you no longer need any of these, or have any questions, reply to this email.",
      "",
      "Ngā mihi,",
      "{{library.name}}",
    ].join("\n"),
  },
  {
    kind: "digest",
    name: "Morning notices",
    when: "The daily 07:00 run: one email per borrower listing books due soon or overdue (NOTE-1, NOTE-2).",
    placeholders: [
      { token: "{{patron.first_name}}", meaning: "borrower's first name" },
      { token: "{{#items}} … {{/items}}", meaning: "repeat the lines between for each book" },
      { token: "{{item.title}}", meaning: "title of the book (inside the repeat)" },
      { token: "{{item.author}}", meaning: "author of the book, first name first (inside the repeat)" },
    ],
    required: [],
    subject: "Library notice",
    body: "{{patron.first_name}}\n{{#items}}{{item.title}}\n{{/items}}",
  },
  {
    kind: "sign_in",
    name: "Sign-in link",
    when: "Sent when a borrower or staff member asks to sign in by email.",
    placeholders: [
      { token: "{{link}}", meaning: "the one-time sign-in link (required)" },
      { token: "{{minutes}}", meaning: "how long the link works" },
      { token: "{{library.name}}", meaning: "library name" },
    ],
    required: ["{{link}}"],
    subject: "Sign in to {{library.name}}",
    body: [
      "Use this link to sign in to {{library.name}}:",
      "",
      "{{link}}",
      "",
      "It works once and expires in {{minutes}} minutes.",
      "If you didn't ask to sign in, you can ignore this email.",
    ].join("\n"),
  },
];

export function templateDefinition(kind: string): TemplateDefinition | undefined {
  return TEMPLATES.find((template) => template.kind === kind);
}

/** Problems that stop a template being saved: empty parts, or a required placeholder removed. */
export function templateProblems(kind: TemplateKind, subject: string, body: string): string[] {
  const problems: string[] = [];
  if (!subject.trim()) problems.push("The subject is empty.");
  if (!body.trim()) problems.push("The message is empty.");
  for (const token of templateDefinition(kind)?.required ?? []) {
    if (!body.includes(token)) problems.push(`The message must keep ${token}.`);
  }
  return problems;
}

const TOKEN = /\{\{\s*([a-z0-9_.]+)\s*\}\}/gi;

function substitute(text: string, values: Record<string, string>): string {
  return text.replace(TOKEN, (match, key: string) => (key in values ? (values[key] ?? "").trim() : match));
}

/**
 * Fill `{{name}}` placeholders. Book details come from `items`: the lines between `{{#items}}` and `{{/items}}`
 * repeat for each book, and so does any other line that mentions `{{item.…}}` or the older `{{hold.…}}` names
 * (so a one-book wording still lists every book). A line whose placeholders all came out empty is dropped (e.g. the address line when
 * no address is set), and runs of blank lines collapse to one.
 */
export function fillTemplate(text: string, values: Record<string, string>, items: Record<string, string>[] = []): string {
  const looped = text.replace(/\{\{#items\}\}([\s\S]*?)\{\{\/items\}\}\n?/g, (_match, inner: string) =>
    items.map((item) => {
      const filled = substitute(inner, item);
      return filled.endsWith("\n") ? filled : `${filled}\n`;
    }).join(""),
  );
  const repeated = looped.split("\n").flatMap((line) =>
    /\{\{\s*(item|hold)\./i.test(line) ? items.map((item) => substitute(line, item)) : [line],
  );
  const lines = repeated.flatMap((line) => {
    const tokens = [...line.matchAll(TOKEN)];
    if (tokens.length === 0) return [line];
    const filled = tokens.map((token) => (values[token[1]!] ?? "").trim());
    if (filled.every((value) => value === "")) return [];
    return [line.replace(TOKEN, (_match, key: string) => (values[key] ?? "").trim())];
  });
  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

/** One-line subject: placeholders filled, no line breaks. */
export function fillSubject(text: string, values: Record<string, string>): string {
  return text.replace(/\{\{\s*([a-z0-9_.]+)\s*\}\}/gi, (_match, key: string) => (values[key] ?? "").trim()).replace(/\s+/g, " ").trim();
}

/** Tags a template may use. Everything else in a template is shown as text, never as HTML. */
export const ALLOWED_TAGS_HINT = "<em>, <strong>, <b>, <i>, <u>, <br> and <a href=\"https://…\">";

const ALLOWED_TAG = /<\/?(?:em|strong|b|i|u)>|<br\s*\/?>|<a\s+href="(?:https?:|mailto:)[^"<>]*"\s*>|<\/a>/gi;

function escapeText(text: string): string {
  return text.replace(/&(?![a-z]+;|#\d+;)/gi, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** Keep the allowed tags; escape everything else, including any tag-like text that came from a placeholder. */
function sanitiseInline(text: string): string {
  let out = "";
  let last = 0;
  for (const match of text.matchAll(ALLOWED_TAG)) {
    out += escapeText(text.slice(last, match.index));
    out += match[0].replace(/^<(\/?)(\w+)/, (_m, slash: string, tag: string) => `<${slash}${tag.toLowerCase()}`);
    last = match.index! + match[0].length;
  }
  return out + escapeText(text.slice(last));
}

/** Plain-text version: tags removed, a link shown as "label (address)". */
function toPlainText(source: string): string {
  return source
    .replace(/<a\s+href="((?:https?:|mailto:)[^"<>]*)"\s*>([\s\S]*?)<\/a>/gi, (_m, href: string, label: string) => (label.trim() === href ? href : `${label} (${href.replace(/^mailto:/, "")})`))
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/?(?:em|strong|b|i|u)>/gi, "")
    .replace(/[ \t]+\n/g, "\n")
    .trim();
}

/**
 * NOTE-8: one filled template (or the text staff typed on a preview) becomes an email with both parts.
 * Blank lines start paragraphs; single line breaks stay line breaks. A paragraph that is just `button.url`
 * becomes a button (the sign-in link).
 */
export function renderEmailBody(source: string, options: { button?: { url: string; label: string } } = {}): { text: string; html: string } {
  const text = toPlainText(source);
  const paragraphs = source.replace(/\r\n/g, "\n").trim().split(/\n{2,}/);
  const body = paragraphs
    .map((paragraph) => {
      if (options.button && paragraph.trim() === options.button.url) {
        const href = escapeText(options.button.url).replace(/"/g, "&quot;");
        return `<p><a href="${href}" style="display:inline-block;padding:10px 16px;background:#1A1A18;color:#FFFFFF;text-decoration:none">${escapeText(options.button.label)}</a></p>\n<p style="color:#55534D">Or paste this address into your browser:<br>${href}</p>`;
      }
      return `<p>${paragraph.split("\n").map(sanitiseInline).join("<br>")}</p>`;
    })
    .join("\n");
  const html = `<div style="font-family:system-ui,-apple-system,'Segoe UI',sans-serif;font-size:16px;line-height:1.5;color:#1A1A18">\n${body}\n</div>`;
  return { text, html };
}
