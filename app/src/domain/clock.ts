export function addDays(ymd: string, days: number): string {
  const [year, month, day] = ymd.split("-").map(Number);
  const date = new Date(Date.UTC(year!, (month ?? 1) - 1, day));
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export function diffDays(fromYmd: string, toYmd: string): number {
  const from = Date.parse(`${fromYmd}T00:00:00Z`);
  const to = Date.parse(`${toYmd}T00:00:00Z`);
  return Math.round((to - from) / 86_400_000);
}

export function calendarDate(instant: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-NZ", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(instant);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

function zoneOffsetMinutes(instantMs: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-NZ", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(instantMs));
  const get = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? "0");
  const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
  return Math.round((asUtc - instantMs) / 60_000);
}

/** A wall-clock time in a time zone, as a UTC instant. */
export function zonedTimeToUtc(ymd: string, time: string, timeZone: string): Date {
  const [year, month, day] = ymd.split("-").map(Number);
  const [hour, minute, second] = time.split(":").map(Number);
  let utc = Date.UTC(year!, (month ?? 1) - 1, day, hour ?? 0, minute ?? 0, second ?? 0);
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const next = Date.UTC(year!, (month ?? 1) - 1, day, hour ?? 0, minute ?? 0, second ?? 0) - zoneOffsetMinutes(utc, timeZone) * 60_000;
    if (next === utc) break;
    utc = next;
  }
  return new Date(utc);
}

export function localHour(instant: Date, timeZone: string): number {
  const hour = new Intl.DateTimeFormat("en-NZ", {
    timeZone,
    hour: "2-digit",
    hourCycle: "h23",
  }).format(instant);
  return Number(hour);
}

/** Cron fires at both UTC hours that can be 07:00 in Pacific/Auckland. Act only then. */
export function shouldRunDailyJob(instant: Date, localHourWanted: number, timeZone: string): boolean {
  return localHour(instant, timeZone) === localHourWanted;
}

export function dueInstant(
  todayYmd: string,
  loanDays: number,
  closedDays: ReadonlySet<string>,
  timeZone: string,
): string {
  let due = addDays(todayYmd, loanDays);
  for (let guard = 0; guard < 366 && closedDays.has(due); guard += 1) {
    due = addDays(due, 1);
  }
  return zonedTimeToUtc(due, "23:59:59", timeZone).toISOString();
}

/** Human date for UI (UX-78). Keep ISO in CSV and datetime attributes. */
export function formatDate(iso: string, timeZone: string, now = new Date()): string {
  const instant = new Date(iso.length <= 10 ? `${iso}T12:00:00.000Z` : iso);
  if (Number.isNaN(instant.getTime())) return iso.slice(0, 10);
  const year = new Intl.DateTimeFormat("en-NZ", { timeZone, year: "numeric" }).format(instant);
  const thisYear = new Intl.DateTimeFormat("en-NZ", { timeZone, year: "numeric" }).format(now);
  return new Intl.DateTimeFormat("en-NZ", {
    timeZone,
    weekday: "short",
    day: "numeric",
    month: "short",
    ...(year === thisYear ? {} : { year: "numeric" as const }),
  }).format(instant);
}
