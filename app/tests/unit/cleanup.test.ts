import { describe, expect, it } from "vitest";
import {
  authorClusterKey,
  authorClusterGroups,
  proposeTitleCase,
  titleNeedsCleanup,
} from "../../src/domain/cleanup.ts";

describe("CAT-16 catalogue clean-up", () => {
  it("CAT-16 proposes title case for oddly capitalised titles", () => {
    expect(proposeTitleCase("Saint francis of assisi")).toBe("Saint Francis of Assisi");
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
