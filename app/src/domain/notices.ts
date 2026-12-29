import { fillSubject, fillTemplate, renderEmailBody, templateDefinition } from "./email-templates.ts";
import { calendarDate, diffDays } from "./clock.ts";
import { displayAuthor } from "./text.ts";

/** NOTE-1: "1, 14, 28" or the older "[1,14,28]" as whole days, smallest first. Blank is none; null means it can't be read. */
export function parseNoticeDays(value: string): number[] | null {
  const parts = value.replace(/^\s*\[|\]\s*$/g, "").split(/[\s,]+/).filter(Boolean);
  if (!parts.every((part) => /^\d{1,3}$/.test(part))) return null;
  return [...new Set(parts.map(Number))].sort((a, b) => a - b);
}

export function noticeForLoan(
  dueAtIso: string,
  now: Date,
  timeZone: string,
  dueSoonDays: number | null,
  overdueDays: readonly number[],
): "due_soon" | "overdue" | null {
  const today = calendarDate(now, timeZone);
  const due = calendarDate(new Date(dueAtIso), timeZone);
  const until = diffDays(today, due);
  if (until === dueSoonDays) return "due_soon";
  const overdueFor = -until;
  if (overdueFor > 0 && overdueDays.includes(overdueFor)) return "overdue";
  return null;
}

export function renderNotice(body: string, patron: Record<string, string>, items: Record<string, string>[]): string {
  const withItems = body.replace(/\{\{#items\}\}([\s\S]*?)\{\{\/items\}\}/g, (_match, inner: string) =>
    items
      .map((item) => inner.replace(/\{\{item\.([a-z0-9_]+)\}\}/g, (_token, key: string) => item[key] ?? ""))
      .join(""),
  );
  return withItems.replace(/\{\{patron\.([a-z0-9_]+)\}\}/g, (_token, key: string) => patron[key] ?? "");
}

/** NOTE-6 / NOTE-8: one "ready to pick up" email per borrower, listing every hold waiting for them. */
export function holdReadyEmail(
  input: {
    firstName: string;
    items: { title: string; author?: string; pickupBranch: string; expires?: string }[];
    libraryName: string;
    address?: string;
  },
  template?: { subject: string; body: string },
): { subject: string; text: string; html: string; source: string } {
  const chosen = template ?? templateDefinition("hold_ready")!;
  const values = {
    "patron.first_name": input.firstName,
    "library.name": input.libraryName,
    "library.address": input.address ?? "",
  };
  const items = input.items.map((item) => ({
    "item.title": item.title,
    "item.author": displayAuthor(item.author ?? ""),
    "item.pickup_branch": item.pickupBranch,
    "item.expires": item.expires ?? "",
    // Names used before holds were grouped per borrower (v0.10–0.11), kept so saved wording still works.
    "hold.pickup_branch": item.pickupBranch,
    "hold.expires": item.expires ?? "",
  }));
  // No name on file: take the name (and the space before it) out, so "Kia ora {{patron.first_name}}," reads "Kia ora,"
  // instead of the whole greeting line being dropped as empty.
  const body = input.firstName.trim() ? chosen.body : chosen.body.replace(/ ?\{\{\s*patron\.first_name\s*\}\}/g, "");
  const first = items[0] ?? {};
  const source = fillTemplate(body, values, items);
  return { subject: fillSubject(chosen.subject, { ...values, ...first }), source, ...renderEmailBody(source) };
}

/**
 * NOTE-7: a borrower gets email notices when notices are on for everyone (Settings), or when staff
 * have switched them on for that one borrower, so emails can be tried out a person at a time.
 */
export function noticesAllowed(libraryWide: boolean, borrowerSwitch: number | boolean | null | undefined): boolean {
  return libraryWide || borrowerSwitch === 1 || borrowerSwitch === true;
}
