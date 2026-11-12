import { describe, expect, it } from "vitest";
import { displayCode, mapFromRows } from "../../src/web/labels.ts";

describe("UX-11 human labels for codes", () => {
  it("uses the lookup label when present", () => {
    const labels = mapFromRows([{ code: "NORTH", label: "North Branch" }]);
    expect(displayCode("NORTH", labels)).toBe("North Branch");
  });

  it("marks unnamed codes", () => {
    expect(displayCode("CVC", new Map())).toBe("CVC (code)");
  });
});
