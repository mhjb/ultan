/** Staff overdues report: one row per open overdue loan, grouped by borrower and by how long overdue. */

export type OverdueLoan = {
  loanId: number;
  dueAt: string;
  checkedOutAt: string;
  renewals: number;
  barcode: string;
  callNumber: string;
  branch: string;
  recordId: number;
  title: string;
  author: string;
  patronId: number | null;
  patronName: string;
  patronCard: string;
  patronEmail: string;
  patronPhone: string;
  lastNoticeAt: string | null;
  waiting: number;
};

export type OverdueBorrower = {
  patronId: number | null;
  patronName: string;
  patronCard: string;
  patronEmail: string;
  patronPhone: string;
  lastNoticeAt: string | null;
  oldestDays: number;
  loans: (OverdueLoan & { daysOverdue: number })[];
};

export type OverdueBand = { key: "recent" | "months" | "year"; label: string; hint: string; borrowers: OverdueBorrower[] };

export type OverduesReportData = {
  bands: OverdueBand[];
  itemCount: number;
  borrowerCount: number;
  waitingCount: number;
};

const DAY = 24 * 60 * 60 * 1000;

export function daysOverdue(dueAt: string, now: Date): number {
  return Math.max(0, Math.floor((now.getTime() - new Date(dueAt).getTime()) / DAY));
}

/** "3 days", "5 weeks", "4 months", "1 year 2 months": short, for a table cell. */
export function overdueLabel(days: number): string {
  if (days < 1) return "Due today";
  if (days < 14) return `${days} ${days === 1 ? "day" : "days"}`;
  if (days < 60) return `${Math.floor(days / 7)} weeks`;
  const months = Math.floor(days / 30.44);
  if (months < 12) return `${months} months`;
  const years = Math.floor(months / 12);
  const rest = months % 12;
  return `${years} ${years === 1 ? "year" : "years"}${rest ? ` ${rest} ${rest === 1 ? "month" : "months"}` : ""}`;
}

export function organizeOverdues(loans: OverdueLoan[], now: Date): OverduesReportData {
  const byBorrower = new Map<string, OverdueBorrower>();
  for (const loan of loans) {
    const key = loan.patronId == null ? `none:${loan.loanId}` : String(loan.patronId);
    const days = daysOverdue(loan.dueAt, now);
    const borrower = byBorrower.get(key) ?? {
      patronId: loan.patronId,
      patronName: loan.patronName,
      patronCard: loan.patronCard,
      patronEmail: loan.patronEmail,
      patronPhone: loan.patronPhone,
      lastNoticeAt: loan.lastNoticeAt,
      oldestDays: 0,
      loans: [],
    };
    borrower.loans.push({ ...loan, daysOverdue: days });
    borrower.oldestDays = Math.max(borrower.oldestDays, days);
    byBorrower.set(key, borrower);
  }
  const borrowers = [...byBorrower.values()];
  for (const borrower of borrowers) borrower.loans.sort((a, b) => a.dueAt.localeCompare(b.dueAt) || a.loanId - b.loanId);
  // Within a band, people with someone waiting come first, then the longest overdue.
  const waitingIn = (b: OverdueBorrower) => b.loans.reduce((n, loan) => n + (loan.waiting > 0 ? 1 : 0), 0);
  const order = (a: OverdueBorrower, b: OverdueBorrower) =>
    waitingIn(b) - waitingIn(a) || b.oldestDays - a.oldestDays || a.patronName.localeCompare(b.patronName);
  const band = (key: OverdueBand["key"], label: string, hint: string, test: (days: number) => boolean): OverdueBand => ({
    key,
    label,
    hint,
    borrowers: borrowers.filter((b) => test(b.oldestDays)).sort(order),
  });
  return {
    bands: [
      band("recent", "Up to 4 weeks overdue", "Reminders go out automatically when notices are on. Follow up if a book is wanted.", (d) => d <= 28),
      band("months", "1 to 12 months overdue", "Worth a personal email or phone call.", (d) => d > 28 && d <= 365),
      band("year", "More than a year overdue", "Probably lost. Check the shelf, then mark the copy lost.", (d) => d > 365),
    ],
    itemCount: loans.length,
    borrowerCount: borrowers.filter((b) => b.patronId != null).length,
    waitingCount: loans.filter((loan) => loan.waiting > 0).length,
  };
}

export function overduesToCsv(loans: OverdueLoan[], now: Date): string {
  const cell = (value: string | number | null | undefined) => {
    const text = value == null ? "" : String(value);
    return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  const header = [
    "due_at",
    "days_overdue",
    "title",
    "author",
    "call_number",
    "barcode",
    "branch",
    "patron_card",
    "patron_name",
    "patron_email",
    "patron_phone",
    "checked_out_at",
    "renewals",
    "holds_waiting",
    "last_notice_at",
  ];
  const rows = loans.map((loan) =>
    [
      loan.dueAt,
      daysOverdue(loan.dueAt, now),
      loan.title,
      loan.author,
      loan.callNumber,
      loan.barcode,
      loan.branch,
      loan.patronCard,
      loan.patronName,
      loan.patronEmail,
      loan.patronPhone,
      loan.checkedOutAt,
      loan.renewals,
      loan.waiting,
      loan.lastNoticeAt ?? "",
    ].map(cell).join(","),
  );
  return [header.join(","), ...rows].join("\n");
}
