import { describe, expect, it } from "vitest";
import { displayTitle } from "../../src/domain/text.ts";
import { formatDate } from "../../src/domain/clock.ts";

describe("UX-74 displayTitle", () => {
  it("cleans ISBD punctuation", () => {
    expect(displayTitle("Judas and the Gospel of Jesus : have we misunderstood")).toBe(
      "Judas and the Gospel of Jesus: have we misunderstood",
    );
    expect(displayTitle("A title /")).toBe("A title");
    expect(displayTitle("Series title [series]")).toBe("Series title");
  });

  it("collapses a duplicated subtitle in denormalised titles", () => {
    expect(displayTitle("Faith and reason: an introduction: an introduction")).toBe(
      "Faith and reason: an introduction",
    );
    expect(displayTitle("Title : Sub : Sub")).toBe("Title: Sub");
  });
});

describe("UX-78 formatDate", () => {
  it("formats in en-NZ without the year when current", () => {
    expect(formatDate("2026-12-10", "Pacific/Auckland", new Date("2026-11-12T00:00:00Z"))).toMatch(/Dec/);
    expect(formatDate("2026-12-10", "Pacific/Auckland", new Date("2026-11-12T00:00:00Z"))).not.toMatch(/2026/);
  });
});
