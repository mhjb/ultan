import { describe, expect, it } from "vitest";
import {
  authorClusterKey,
  authorClusterGroups,
  proposeTitleCleanup,
  replaceTitle245,
  titleNeedsCleanup,
} from "../../src/domain/cleanup.ts";
import { extractRecord, type MarcRecord } from "../../src/domain/marc.ts";

function marc245(a: string, b?: string, c?: string): MarcRecord {
  const subfields: Record<string, string>[] = [{ a }];
  if (b !== undefined) subfields.push({ b });
  if (c !== undefined) subfields.push({ c });
  return {
    leader: "00000nam a2200000 i 4500",
    fields: [{ "245": { ind1: "1", ind2: "0", subfields } }],
  } as MarcRecord;
}

describe("UX-110 / CAT-16 catalogue clean-up", () => {
  it("UX-110 proposes dropping a duplicated subtitle from 245 $a, without title case", () => {
    const marc = marc245(
      "Jesus & the Rise of Early Christianity: A History of New Testament Times : ",
      "a history of New Testament times",
    );
    const proposal = proposeTitleCleanup(marc);
    expect(proposal).not.toBeNull();
    expect(proposal!.proposed).toBe(
      "Jesus & the Rise of Early Christianity: a history of New Testament times",
    );
    // No mid-title case change: "Rise" stays, subtitle stays lower as stored in $b.
    expect(proposal!.proposed).not.toMatch(/A History of New Testament Times$/);
    expect(titleNeedsCleanup(marc)).toBe(true);
  });

  it("UX-110 tidies stray ISBD '; :' without changing word case", () => {
    const marc = marc245("The legacy of guilt; : ", "a life of Thomas Kendall");
    const proposal = proposeTitleCleanup(marc);
    expect(proposal).not.toBeNull();
    expect(proposal!.proposed).toBe("The legacy of guilt: a life of Thomas Kendall");
    const words = proposal!.proposed.split(/\s+/);
    expect(words.some((w) => w === "Legacy")).toBe(false);
  });

  it("UX-110 strips a trailing full stop when there is no $c", () => {
    const marc = marc245("Who was Jesus?.");
    const proposal = proposeTitleCleanup(marc);
    expect(proposal).not.toBeNull();
    expect(proposal!.proposed).toBe("Who was Jesus?");
  });

  it("UX-110 does not suggest title case for sentence-case titles", () => {
    const marc = marc245("The atheist syndrome");
    expect(proposeTitleCleanup(marc)).toBeNull();
    expect(titleNeedsCleanup(marc)).toBe(false);
  });

  it("CAT-16 replaceTitle245 writes $a and $b without duplicating the subtitle", () => {
    const marc = marc245(
      "Jesus & the rise of early Christianity : ",
      "a history of New Testament times",
    );
    const next = replaceTitle245(
      marc,
      "Jesus & the rise of early Christianity: a history of New Testament times",
    );
    const extracted = extractRecord(next);
    expect(extracted.title).toBe(
      "Jesus & the rise of early Christianity: a history of New Testament times",
    );
    expect(titleNeedsCleanup(next)).toBe(false);
  });

  it("AUTH-4 clusters Chesterton name variants", () => {
    expect(authorClusterKey("Chesterton, Gilbert K")).toBe(authorClusterKey("Chesterton, G.K"));
    const groups = authorClusterGroups([
      { id: 1, heading: "Chesterton, Gilbert K" },
      { id: 2, heading: "Chesterton, G.K" },
      { id: 3, heading: "Wright, N. T." },
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0]!.ids).toEqual([1, 2]);
  });
});
