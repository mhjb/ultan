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
