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
    name: "Hold ready for pickup",
    when: "Sent from the Holds report when staff press Email on a hold waiting for pickup. Staff can still change the words for one email before sending.",
    placeholders: [
      { token: "{{patron.first_name}}", meaning: "borrower's preferred or first name" },
      { token: "{{item.title}}", meaning: "title of the book" },
      { token: "{{hold.pickup_branch}}", meaning: "branch to collect from" },
      { token: "{{hold.expires}}", meaning: "last day it is kept, e.g. Mon, 7 Dec" },
      { token: "{{library.name}}", meaning: "library name" },
      { token: "{{library.address}}", meaning: "address from Settings" },
    ],
    required: [],
    subject: "Your hold is ready at {{library.name}}",
    body: [
      "Kia ora {{patron.first_name}},",
      "",
      '"{{item.title}}" is ready for you to pick up at {{hold.pickup_branch}}.',
      "We'll keep it for you until {{hold.expires}}.",
      "",
      "{{library.address}}",
      "",
      "If you no longer need it, or have any questions, reply to this email.",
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

/**
 * Fill `{{name}}` placeholders. A line whose placeholders all came out empty is dropped
 * (e.g. the address line when no address is set), and runs of blank lines collapse to one.
 */
export function fillTemplate(text: string, values: Record<string, string>): string {
  const lines = text.split("\n").flatMap((line) => {
    const tokens = [...line.matchAll(/\{\{\s*([a-z0-9_.]+)\s*\}\}/gi)];
    if (tokens.length === 0) return [line];
    const filled = tokens.map((token) => (values[token[1]!] ?? "").trim());
    if (filled.every((value) => value === "")) return [];
    return [line.replace(/\{\{\s*([a-z0-9_.]+)\s*\}\}/gi, (_match, key: string) => (values[key] ?? "").trim())];
  });
  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

/** One-line subject: placeholders filled, no line breaks. */
export function fillSubject(text: string, values: Record<string, string>): string {
  return text.replace(/\{\{\s*([a-z0-9_.]+)\s*\}\}/gi, (_match, key: string) => (values[key] ?? "").trim()).replace(/\s+/g, " ").trim();
}
