export type HoldStatus = "queued" | "waiting" | "filled" | "cancelled" | "expired";

export type HoldRow = {
  id: number;
  recordId: number;
  patronId: number;
  status: HoldStatus;
  placedAt: string;
  priority: number;
  /** The copy set aside, once the hold is waiting. */
  itemId?: number | null;
};

const byPlace = (a: HoldRow, b: HoldRow) => a.placedAt.localeCompare(b.placedAt) || a.priority - b.priority || a.id - b.id;

export function nextQueuedHold(holds: HoldRow[]): HoldRow | null {
  return holds.filter((hold) => hold.status === "queued").sort(byPlace)[0] ?? null;
}

/**
 * CIRC-3: whether lending this copy would jump the queue. It would if the copy is set aside for someone else, or if
 * someone is queued ahead of this borrower. A copy already set aside for this borrower is theirs, whoever else waits.
 */
export function heldForSomeoneElse(holds: HoldRow[], input: { patronId: number; itemId: number }): boolean {
  const setAside = holds.filter((hold) => hold.status === "waiting" && hold.itemId === input.itemId);
  if (setAside.length > 0) return setAside.every((hold) => hold.patronId !== input.patronId);
  const next = nextQueuedHold(holds);
  return next != null && next.patronId !== input.patronId;
}

export function canPlaceHold(input: {
  copies: { notForLoan: number; itemTypeNotForLoan: boolean; withdrawn: boolean; lost: boolean }[];
  existingHoldCount: number;
  holdsAllowed: number | null;
  /** ACCT-5: the borrower already has a queued or waiting hold on this record. */
  alreadyHolding?: boolean;
}): { ok: true } | { ok: false; message: string } {
  const borrowable = input.copies.some(
    (copy) => !copy.withdrawn && !copy.lost && copy.notForLoan === 0 && !copy.itemTypeNotForLoan,
  );
  if (!borrowable) return { ok: false, message: "Every copy is for library use only." };
  if (input.alreadyHolding) return { ok: false, message: "This borrower already has a hold on this book." };
  if (input.holdsAllowed != null && input.existingHoldCount >= input.holdsAllowed) {
    return { ok: false, message: "This borrower is at the hold limit." };
  }
  return { ok: true };
}

export function queuePosition(holds: HoldRow[], holdId: number): number | null {
  const queued = holds
    .filter((hold) => hold.status === "queued")
    .sort((a, b) => a.placedAt.localeCompare(b.placedAt) || a.priority - b.priority || a.id - b.id);
  const index = queued.findIndex((hold) => hold.id === holdId);
  return index === -1 ? null : index + 1;
}

/**
 * ACCT-4: one plain line telling a borrower where their hold stands, for the account page.
 * Waiting holds say where to collect and until when; queued ones say their place and the pickup branch.
 */
export function holdStatusText(input: {
  status: HoldStatus;
  position: number | null;
  pickup: string;
  /** Already formatted for display, e.g. "Thu 4 Dec". */
  expires?: string;
}): string {
  const pickup = input.pickup.trim();
  if (input.status === "waiting") {
    const where = pickup ? ` at ${pickup}` : "";
    return input.expires ? `Ready to collect${where} until ${input.expires}` : `Ready to collect${where}`;
  }
  const place = input.position === 1 ? "First in the queue" : input.position ? `Number ${input.position} in the queue` : "In the queue";
  return pickup ? `${place} · collect from ${pickup}` : place;
}

export type StaffHoldItem = {
  holdId: number;
  recordId: number;
  patronId: number;
  patronCard: string;
  patronName: string;
  patronPhone?: string;
  patronEmail?: string;
  title: string;
  author: string;
  status: HoldStatus;
  pickupBranch: string;
  placedAt: string;
  waitingSince?: string | null;
  expiresAt?: string | null;
  priority: number;
  itemId?: number | null;
  barcode?: string;
  callNumber?: string;
  location?: string;
  collection?: string;
  queuePosition?: number | null;
  totalInQueue?: number;
  earliestDue?: string | null;
  availableOnShelf: boolean;
};

export type StaffHoldsReportData = {
  waiting: StaffHoldItem[];
  toPull: StaffHoldItem[];
  onLoan: StaffHoldItem[];
  totalCount: number;
};

export function organizeStaffHolds(holds: StaffHoldItem[]): StaffHoldsReportData {
  const waiting = holds
    .filter((h) => h.status === "waiting")
    .sort((a, b) => (a.patronName || "").localeCompare(b.patronName || "") || a.placedAt.localeCompare(b.placedAt));

  const queued = holds.filter((h) => h.status === "queued");

  const toPull = queued
    .filter((h) => h.availableOnShelf)
    .sort((a, b) => (a.callNumber || "").localeCompare(b.callNumber || "") || a.placedAt.localeCompare(b.placedAt));

  const onLoan = queued
    .filter((h) => !h.availableOnShelf)
    .sort((a, b) => (a.earliestDue || "").localeCompare(b.earliestDue || "") || a.placedAt.localeCompare(b.placedAt));

  return {
    waiting,
    toPull,
    onLoan,
    totalCount: holds.length,
  };
}

export function holdsToCsv(holds: StaffHoldItem[]): string {
  const headers = [
    "hold_id",
    "status",
    "title",
    "call_number",
    "barcode",
    "location",
    "pickup_branch",
    "patron_card",
    "patron_name",
    "placed_at",
    "waiting_since",
    "expires_at",
    "queue_position",
    "availability",
  ];
  const escapeCsv = (val: string | number | null | undefined) => {
    if (val == null) return "";
    const str = String(val);
    if (str.includes(",") || str.includes('"') || str.includes("\n")) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };
  const rows = holds.map((h) => [
    escapeCsv(h.holdId),
    escapeCsv(h.status),
    escapeCsv(h.title),
    escapeCsv(h.callNumber ?? ""),
    escapeCsv(h.barcode ?? ""),
    escapeCsv(h.location ?? ""),
    escapeCsv(h.pickupBranch),
    escapeCsv(h.patronCard),
    escapeCsv(h.patronName),
    escapeCsv(h.placedAt),
    escapeCsv(h.waitingSince ?? ""),
    escapeCsv(h.expiresAt ?? ""),
    escapeCsv(h.queuePosition ? `${h.queuePosition} of ${h.totalInQueue ?? h.queuePosition}` : ""),
    escapeCsv(
      h.status === "waiting"
        ? "Waiting for pickup"
        : h.availableOnShelf
          ? "Available on shelf"
          : h.earliestDue
            ? `On loan (due ${h.earliestDue.slice(0, 10)})`
            : "On loan",
    ),
  ]);
  return [headers.join(","), ...rows.map((r) => r.join(","))].join("\n");
}
