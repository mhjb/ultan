import { describe, expect, it } from "vitest";
import {
  authorClusterKey,
  authorClusterGroups,
  proposeTitleCase,
  titleNeedsCleanup,
} from "../../src/domain/cleanup.ts";

describe("CAT-16 catalogue clean-up", () => {
  it("CAT-16 proposes bibliographic title case, colons, and en-dashes", () => {
    expect(proposeTitleCase("Saint francis of assisi")).toBe("Saint Francis of Assisi");
    expect(
      proposeTitleCase("Jesus & the rise of early Christianity : a history of New Testament times"),
    ).toBe("Jesus & the Rise of Early Christianity: A History of New Testament Times");
    expect(proposeTitleCase("The legacy of guilt; : a life of Thomas Kendall")).toBe(
      "The Legacy of Guilt: A Life of Thomas Kendall",
    );
    expect(proposeTitleCase("The Thames Journals of Vicesimus Lush, 1868-82")).toBe(
      "The Thames Journals of Vicesimus Lush, 1868–82",
    );
    expect(titleNeedsCleanup("Saint francis of assisi")).toBe(true);
    expect(titleNeedsCleanup("Jesus and the Victory of God")).toBe(false);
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
