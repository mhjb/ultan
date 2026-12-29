import { calendarDate, dueInstant } from "./clock.ts";

export type ItemFlags = {
  barcode: string | null;
  notForLoan: number;
  itemTypeNotForLoan: boolean;
  lost: boolean;
  withdrawn: boolean;
  damaged: boolean;
};

export type PatronFlags = {
  id: number;
  expiry: string | null;
  restrictionNote: string;
  restrictedUntil: string | null;
  status: string;
};

export type LoanRule = {
  loanDays: number;
  renewals: number;
  renewalDays: number;
  maxLoans: number | null;
  holdsAllowed: number | null;
};

export type OpenLoan = {
  patronId: number;
  dueAt: string;
  renewals: number;
  checkedOutAt: string;
};

export const BLOCK_CODES = [
  "UNKNOWN_BARCODE",
  "NOT_FOR_LOAN",
  "ITEM_LOST",
  "WTHDRAWN",
  "EXPIRED",
  "DEBARRED",
  "TOO_MANY",
] as const;

export const CONFIRM_CODES = ["ISSUED_TO_ANOTHER", "RESERVED", "RESERVE_WAITING", "NO_MORE_RENEWALS"] as const;

export type BlockCode = (typeof BLOCK_CODES)[number];
export type ConfirmCode = (typeof CONFIRM_CODES)[number];

export type CheckoutDecision =
  /** CIRC-5: this borrower already has the copy, so scanning it again renews that loan. */
  | { outcome: "renew"; dueAt: string; renewals: number }
  /** Scanned twice on the day it was lent: nothing to change. */
  | { outcome: "already"; dueAt: string }
  | { outcome: "block"; code: BlockCode | ConfirmCode; message: string }
  | { outcome: "confirm"; code: ConfirmCode; message: string }
  | { outcome: "ok"; dueAt: string };

const MESSAGES: Record<BlockCode | ConfirmCode, string> = {
  UNKNOWN_BARCODE: "That barcode is not in the catalogue.",
  NOT_FOR_LOAN: "Reference — library use only.",
  ITEM_LOST: "This copy is marked lost.",
  WTHDRAWN: "This copy is withdrawn.",
  EXPIRED: "This borrower's membership has expired.",
  DEBARRED: "This borrower is restricted.",
  TOO_MANY: "This borrower is at the loan limit.",
  ISSUED_TO_ANOTHER: "This copy is on loan to someone else. Lending it will check it in from them first.",
  RESERVED: "This copy is on hold for another borrower.",
  RESERVE_WAITING: "This borrower has overdue items.",
  NO_MORE_RENEWALS: "This borrower already has this copy, with no renewals left.",
};

export function isRestricted(patron: PatronFlags, todayYmd: string): boolean {
  if (!patron.restrictionNote.trim() && !patron.restrictedUntil) return false;
  if (!patron.restrictedUntil) return true;
  return patron.restrictedUntil >= todayYmd;
}

/** REF-1: the item type or the item itself can mark a copy not for loan. */
export function isReference(item: ItemFlags): boolean {
  return item.itemTypeNotForLoan || item.notForLoan !== 0;
}

export type ItemStatusName = "withdrawn" | "lost" | "not_for_loan" | "on_loan" | "on_hold" | "available";

export function itemStatus(
  item: ItemFlags,
  openLoan: { dueAt: string } | null,
  waitingHold: { patronId: number } | null,
): { name: ItemStatusName; until?: string } {
  if (item.withdrawn) return { name: "withdrawn" };
  if (item.lost) return { name: "lost" };
  if (isReference(item)) return { name: "not_for_loan" };
  if (openLoan) return { name: "on_loan", until: openLoan.dueAt };
  if (waitingHold) return { name: "on_hold" };
  return { name: "available" };
}

export function lookupLoanRule(
  rules: (LoanRule & { category: string; itemType: string; branch: string | null })[],
  category: string,
  itemType: string,
  branch: string | null,
): LoanRule | null {
  const rank = (rule: { category: string; itemType: string; branch: string | null }) => {
    if (rule.branch && rule.branch !== branch) return -1;
    const categoryMatch = rule.category === category ? 2 : rule.category === "*" ? 0 : -1;
    const typeMatch = rule.itemType === itemType ? 2 : rule.itemType === "*" ? 0 : -1;
    if (categoryMatch < 0 || typeMatch < 0) return -1;
    const branchMatch = rule.branch === branch ? 1 : rule.branch == null ? 0 : -1;
    return categoryMatch * 10 + typeMatch * 4 + branchMatch;
  };
  let best: (typeof rules)[number] | null = null;
  let bestRank = -1;
  for (const rule of rules) {
    const score = rank(rule);
    if (score > bestRank) {
      best = rule;
      bestRank = score;
    }
  }
  return best;
}

export type CheckoutInput = {
  item: ItemFlags | null;
  patron: PatronFlags;
  openLoan: OpenLoan | null;
  heldForOther: boolean;
  overdueCount: number;
  openLoanCount: number;
  rule: LoanRule | null;
  closedDays: ReadonlySet<string>;
  now: Date;
  timeZone: string;
  channel: "desk" | "phone";
  staffOverride: boolean;
  overrideDueAt: string | null;
};

export function decideCheckout(input: CheckoutInput): CheckoutDecision {
  const today = calendarDate(input.now, input.timeZone);
  const block = (code: BlockCode): CheckoutDecision => ({ outcome: "block", code, message: MESSAGES[code] });
  const confirm = (code: ConfirmCode): CheckoutDecision => {
    if (input.channel === "phone") {
      return { outcome: "block", code, message: "Please ask at the desk." };
    }
    if (input.staffOverride) {
      return okDue(input, today);
    }
    return { outcome: "confirm", code, message: MESSAGES[code] };
  };

  if (!input.item || !input.item.barcode) return block("UNKNOWN_BARCODE");
  if (input.item.withdrawn) return block("WTHDRAWN");
  if (input.item.lost) return block("ITEM_LOST");
  if (isReference(input.item)) {
    if (input.channel === "desk" && input.staffOverride && input.overrideDueAt) {
      return { outcome: "ok", dueAt: input.overrideDueAt };
    }
    return block("NOT_FOR_LOAN");
  }
  if (input.patron.status === "pending") {
    return { outcome: "block", code: "EXPIRED", message: "This registration is waiting for staff approval." };
  }
  if (input.patron.status !== "active") return block("EXPIRED");
  if (input.patron.expiry && input.patron.expiry < today) return block("EXPIRED");
  if (isRestricted(input.patron, today)) return block("DEBARRED");
  if (!input.rule) return block("TOO_MANY");
  if (input.openLoan && input.openLoan.patronId === input.patron.id) {
    const loan = input.openLoan;
    if (!input.overrideDueAt && calendarDate(new Date(loan.checkedOutAt), input.timeZone) === today) return { outcome: "already", dueAt: loan.dueAt };
    if (input.staffOverride) {
      const dueAt = input.overrideDueAt ?? dueInstant(today, input.rule.renewalDays, input.closedDays, input.timeZone);
      return { outcome: "renew", dueAt, renewals: loan.renewals + 1 };
    }
    const renewal = decideRenewal({ ...input, openLoan: loan, rule: input.rule });
    return renewal.outcome === "ok" ? { ...renewal, outcome: "renew" } : confirm(renewal.code);
  }
  if (input.rule.maxLoans != null && input.openLoanCount >= input.rule.maxLoans) return block("TOO_MANY");
  if (input.openLoan) return confirm("ISSUED_TO_ANOTHER");
  if (input.heldForOther) return confirm("RESERVED");
  if (input.overdueCount > 0) return confirm("RESERVE_WAITING");
  return okDue(input, today);
}

function okDue(input: CheckoutInput, today: string): CheckoutDecision {
  if (input.overrideDueAt) return { outcome: "ok", dueAt: input.overrideDueAt };
  const days = input.rule?.loanDays ?? 0;
  return { outcome: "ok", dueAt: dueInstant(today, days, input.closedDays, input.timeZone) };
}

export type RenewDecision =
  | { outcome: "block"; code: "NO_MORE_RENEWALS" | "RESERVED"; message: string }
  | { outcome: "ok"; dueAt: string; renewals: number };

export function decideRenewal(input: {
  openLoan: Pick<OpenLoan, "renewals">;
  rule: LoanRule;
  heldForOther: boolean;
  closedDays: ReadonlySet<string>;
  now: Date;
  timeZone: string;
}): RenewDecision {
  if (input.heldForOther) {
    return { outcome: "block", code: "RESERVED", message: "Another borrower is waiting for this copy." };
  }
  if (input.openLoan.renewals >= input.rule.renewals) {
    return { outcome: "block", code: "NO_MORE_RENEWALS", message: "No renewals left." };
  }
  const today = calendarDate(input.now, input.timeZone);
  return {
    outcome: "ok",
    dueAt: dueInstant(today, input.rule.renewalDays, input.closedDays, input.timeZone),
    renewals: input.openLoan.renewals + 1,
  };
}
