import { calendarDate, diffDays } from "./clock.ts";

export function noticeForLoan(
  dueAtIso: string,
  now: Date,
  timeZone: string,
  dueSoonDays: number,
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

/** NOTE-6: the "your hold is ready" email staff send from the Holds report. Plain text, no library names baked in. */
export function holdReadyEmail(input: {
  firstName: string;
  title: string;
  pickupBranch: string;
  expires?: string;
  libraryName: string;
  address?: string;
  contactEmail?: string;
}): { subject: string; text: string } {
  const lines = [input.firstName.trim() ? `Kia ora ${input.firstName.trim()},` : "Kia ora,", ""];
  lines.push(`"${input.title}" is ready for you to pick up at ${input.pickupBranch}.`);
  if (input.expires) lines.push(`We'll keep it for you until ${input.expires}.`);
  if (input.address?.trim()) lines.push("", input.address.trim());
  if (input.contactEmail?.trim()) lines.push("", "If you no longer need it, or have any questions, reply to this email.");
  lines.push("", "Ngā mihi,", input.libraryName);
  return { subject: `Your hold is ready at ${input.libraryName}`, text: lines.join("\n") };
}

/**
 * NOTE-7: a borrower gets email notices when notices are on for everyone (Settings), or when staff
 * have switched them on for that one borrower, so emails can be tried out a person at a time.
 */
export function noticesAllowed(libraryWide: boolean, borrowerSwitch: number | boolean | null | undefined): boolean {
  return libraryWide || borrowerSwitch === 1 || borrowerSwitch === true;
}
