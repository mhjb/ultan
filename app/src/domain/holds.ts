export type HoldStatus = "queued" | "waiting" | "filled" | "cancelled" | "expired";

export type HoldRow = {
  id: number;
  recordId: number;
  patronId: number;
  status: HoldStatus;
  placedAt: string;
  priority: number;
};

export function nextQueuedHold(holds: HoldRow[]): HoldRow | null {
  return (
    holds
      .filter((hold) => hold.status === "queued")
      .sort((a, b) => a.placedAt.localeCompare(b.placedAt) || a.priority - b.priority || a.id - b.id)[0] ?? null
  );
}

export function canPlaceHold(input: {
  copies: { notForLoan: number; itemTypeNotForLoan: boolean; withdrawn: boolean; lost: boolean }[];
  existingHoldCount: number;
  holdsAllowed: number | null;
}): { ok: true } | { ok: false; message: string } {
  const borrowable = input.copies.some(
    (copy) => !copy.withdrawn && !copy.lost && copy.notForLoan === 0 && !copy.itemTypeNotForLoan,
  );
  if (!borrowable) return { ok: false, message: "Every copy is for library use only." };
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
