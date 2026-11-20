/** Compare a Koha export with a transformed load. A printed report is counts and ids only. */

export type KohaExport = {
  borrowers: { borrowernumber: number; cardnumber: string }[];
  items: { itemnumber: number; barcode: string | null }[];
  issues: { issue_id: number; itemnumber: number; borrowernumber: number | null; date_due: string }[];
  oldIssues: { issue_id: number; itemnumber: number; borrowernumber: number | null; issuedate: string }[];
  reserves: { reserve_id: number; biblionumber: number; priority: number }[];
  oldReserves: { reserve_id: number }[];
  statistics: { datetime: string }[];
  records: { biblionumber: number; title: string; author: string; authorityIds: string[] }[];
  authorities: { authid: number }[];
};

export type LoadedLibrary = {
  patrons: { koha_borrowernumber: number; card_number: string }[];
  items: { koha_itemnumber: number; barcode: string }[];
  loans: {
    koha_issue_id: string;
    koha_itemnumber: number;
    koha_borrowernumber: number | null;
    checked_out_at?: string;
    due_at: string;
    renewals?: number;
    returned_at: string | null;
  }[];
  holds: { koha_reserve_id: string; koha_biblionumber?: number; biblionumber?: number; priority: number; open: boolean }[];
  records: { koha_biblionumber: number; title: string; author: string; authorityIds: string[] }[];
  authorities: { koha_authid: number }[];
  statistics: { at: string }[];
};

export type ReconcileProblem = { check: string; ids: string[] };

export type ReconcileReport = {
  ok: boolean;
  counts: { table: string; source: number; loaded: number }[];
  problems: ReconcileProblem[];
  reports: ReconcileProblem[];
};

function yearOf(value: string): string {
  return value.slice(0, 4);
}

function tally(values: string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return counts;
}

function sameTally(left: Map<string, number>, right: Map<string, number>): string[] {
  const keys = new Set([...left.keys(), ...right.keys()]);
  return [...keys].filter((key) => (left.get(key) ?? 0) !== (right.get(key) ?? 0)).sort();
}

export function reconcile(source: KohaExport, loaded: LoadedLibrary): ReconcileReport {
  const problems: ReconcileProblem[] = [];
  const reports: ReconcileProblem[] = [];
  const openLoaded = loaded.loans.filter((loan) => loan.returned_at == null);
  const historyLoaded = loaded.loans.filter((loan) => loan.returned_at != null);
  const openHolds = loaded.holds.filter((hold) => hold.open);
  const historyHolds = loaded.holds.filter((hold) => !hold.open);
  const counts = [
    { table: "patrons", source: source.borrowers.length, loaded: loaded.patrons.length },
    { table: "items", source: source.items.length, loaded: loaded.items.length },
    { table: "open_loans", source: source.issues.length, loaded: openLoaded.length },
    { table: "history_loans", source: source.oldIssues.length, loaded: historyLoaded.length },
    { table: "open_holds", source: source.reserves.length, loaded: openHolds.length },
    { table: "history_holds", source: source.oldReserves.length, loaded: historyHolds.length },
    { table: "records", source: source.records.length, loaded: loaded.records.length },
    { table: "authorities", source: source.authorities.length, loaded: loaded.authorities.length },
    { table: "statistics", source: source.statistics.length, loaded: loaded.statistics.length },
  ];
  for (const count of counts) {
    if (count.source !== count.loaded) problems.push({ check: `count:${count.table}`, ids: [String(count.source), String(count.loaded)] });
  }

  const missing = source.items.filter((item) => !item.barcode).map((item) => String(item.itemnumber));
  const seen = new Map<string, number>();
  for (const item of source.items) {
    if (!item.barcode) continue;
    seen.set(item.barcode, (seen.get(item.barcode) ?? 0) + 1);
  }
  const duplicates = [...seen.entries()].filter((entry) => entry[1] > 1).map((entry) => entry[0]);
  if (missing.length > 0 || duplicates.length > 0) problems.push({ check: "barcodes", ids: [...missing, ...duplicates] });
  const loadedBarcodes = new Set(loaded.items.map((item) => item.barcode));
  const absent = [...seen.keys()].filter((barcode) => !loadedBarcodes.has(barcode));
  if (absent.length > 0) problems.push({ check: "barcodes-missing-after-load", ids: absent });

  const loadedOpen = new Map(openLoaded.map((loan) => [loan.koha_issue_id, loan.due_at]));
  const dueMismatches = source.issues
    .filter((issue) => loadedOpen.get(String(issue.issue_id)) !== issue.date_due)
    .map((issue) => String(issue.issue_id));
  if (dueMismatches.length > 0) problems.push({ check: "open-loan-due", ids: dueMismatches });

  const yearMismatches = sameTally(
    tally(source.oldIssues.map((row) => yearOf(row.issuedate))),
    tally(historyLoaded.map((loan) => yearOf(loan.returned_at ?? ""))),
  );
  const statisticYears = sameTally(
    tally(source.statistics.map((row) => yearOf(row.datetime))),
    tally(loaded.statistics.map((row) => yearOf(row.at))),
  );
  if (yearMismatches.length > 0 || statisticYears.length > 0) {
    problems.push({ check: "per-year", ids: [...yearMismatches, ...statisticYears] });
  }

  const sourceItems = tally([
    ...source.issues.map((row) => String(row.itemnumber)),
    ...source.oldIssues.map((row) => String(row.itemnumber)),
  ]);
  const loadedItems = tally(loaded.loans.map((row) => String(row.koha_itemnumber)));
  const itemTotals = sameTally(sourceItems, loadedItems);
  if (itemTotals.length > 0) problems.push({ check: "item-loan-totals", ids: itemTotals });

  const sourcePatrons = tally([
    ...source.issues.filter((row) => row.borrowernumber != null).map((row) => String(row.borrowernumber)),
    ...source.oldIssues.filter((row) => row.borrowernumber != null).map((row) => String(row.borrowernumber)),
  ]);
  const loadedPatrons = tally(
    loaded.loans.filter((row) => row.koha_borrowernumber != null).map((row) => String(row.koha_borrowernumber)),
  );
  const patronTotals = sameTally(sourcePatrons, loadedPatrons);
  if (patronTotals.length > 0) problems.push({ check: "patron-loan-totals", ids: patronTotals });

  const sourceQueue = [...source.reserves]
    .sort((left, right) => left.priority - right.priority || left.reserve_id - right.reserve_id)
    .map((row) => String(row.reserve_id));
  const loadedQueue = [...openHolds]
    .sort((left, right) => left.priority - right.priority || Number(left.koha_reserve_id) - Number(right.koha_reserve_id))
    .map((row) => row.koha_reserve_id);
  if (sourceQueue.join(",") !== loadedQueue.join(",")) problems.push({ check: "hold-queue", ids: sourceQueue });

  const authorityIds = new Set(source.authorities.map((row) => String(row.authid)));
  const linked = source.records.flatMap((record) => record.authorityIds);
  const unresolved = [...new Set(linked.filter((id) => !authorityIds.has(id)))];
  if (unresolved.length > 0) problems.push({ check: "authority-links", ids: unresolved });
  const used = new Set(linked);
  const orphans = [...authorityIds].filter((id) => !used.has(id));
  const duplicateAuthorities = source.authorities
    .map((row) => String(row.authid))
    .filter((id, index, all) => all.indexOf(id) !== index);
  if (orphans.length > 0 || duplicateAuthorities.length > 0) {
    reports.push({ check: "authorities", ids: [...new Set([...orphans, ...duplicateAuthorities])] });
  }

  const loadedByBiblio = new Map(loaded.records.map((record) => [record.koha_biblionumber, record]));
  const fieldMismatches = source.records.slice(0, 30)
    .filter((record) => {
      const match = loadedByBiblio.get(record.biblionumber);
      return !match || match.title !== record.title || match.author !== record.author;
    })
    .map((record) => String(record.biblionumber));
  if (fieldMismatches.length > 0) problems.push({ check: "record-fields", ids: fieldMismatches });

  return { ok: problems.length === 0, counts, problems, reports };
}

export function formatReconcileReport(report: ReconcileReport): string {
  const lines = report.counts.map((count) => `${count.table} ${count.source} ${count.loaded}`);
  for (const problem of report.problems) lines.push(`problem ${problem.check} ${problem.ids.join(" ")}`.trim());
  for (const reportLine of report.reports) lines.push(`report ${reportLine.check} ${reportLine.ids.join(" ")}`.trim());
  lines.push(report.ok ? "ok" : "failed");
  return `${lines.join("\n")}\n`;
}
