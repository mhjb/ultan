import { describe, expect, it } from "vitest";
import { type OverdueLoan, organizeOverdues, overdueLabel, overduesToCsv } from "../../src/domain/overdues.ts";

const now = new Date("2026-11-23T00:00:00.000Z");
const daysAgo = (days: number) => new Date(now.getTime() - days * 86_400_000).toISOString();
const loan = (over: Partial<OverdueLoan>): OverdueLoan => ({
  loanId: 1,
  dueAt: daysAgo(3),
  checkedOutAt: daysAgo(31),
  renewals: 0,
  barcode: "B1",
  callNumber: "BR 100",
  branch: "MAIN",
  recordId: 1,
  title: "A title",
  author: "",
  patronId: 1,
  patronName: "Ada Reader",
  patronCard: "C1",
  patronEmail: "ada@example.org.nz",
  patronPhone: "",
  lastNoticeAt: null,
  waiting: 0,
  ...over,
});

describe("overdues report", () => {
  it("OVD-1 groups loans by borrower and bands them by the oldest overdue item", () => {
    const data = organizeOverdues(
      [
        loan({ loanId: 1, dueAt: daysAgo(5) }),
        loan({ loanId: 2, dueAt: daysAgo(400), barcode: "B2" }),
        loan({ loanId: 3, patronId: 2, patronName: "Bo", dueAt: daysAgo(60), waiting: 1 }),
        loan({ loanId: 4, patronId: 3, patronName: "Cy", dueAt: daysAgo(10) }),
        loan({ loanId: 5, patronId: 4, patronName: "Di", dueAt: daysAgo(20), waiting: 2 }),
      ],
      now,
    );
    expect(data.itemCount).toBe(5);
    expect(data.borrowerCount).toBe(4);
    expect(data.waitingCount).toBe(2);
    const [recent, months, year] = data.bands;
    expect(recent!.borrowers.map((b) => b.patronName)).toEqual(["Di", "Cy"]);
    expect(months!.borrowers.map((b) => b.patronName)).toEqual(["Bo"]);
    expect(year!.borrowers).toHaveLength(1);
    expect(year!.borrowers[0]!.loans.map((l) => l.loanId)).toEqual([2, 1]);
  });

  it("OVD-2 labels ages briefly and exports every column as CSV", () => {
    expect(overdueLabel(1)).toBe("1 day");
    expect(overdueLabel(20)).toBe("2 weeks");
    expect(overdueLabel(100)).toBe("3 months");
    expect(overdueLabel(400)).toBe("1 year 1 month");
    const csv = overduesToCsv([loan({ title: 'Quote "me", please' })], now);
    expect(csv.split("\n")[0]).toContain("days_overdue");
    expect(csv).toContain('"Quote ""me"", please"');
  });
});
