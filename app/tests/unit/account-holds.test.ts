import { describe, expect, it } from "vitest";
import { holdStatusText } from "../../src/domain/holds.ts";

describe("ACCT-4 hold status on the account page", () => {
  it("ACCT-4 says where a waiting hold can be collected and until when", () => {
    expect(holdStatusText({ status: "waiting", position: null, pickup: "North Branch", expires: "Thu 4 Dec" }))
      .toBe("Ready to collect at North Branch until Thu 4 Dec");
    expect(holdStatusText({ status: "waiting", position: null, pickup: "North Branch" })).toBe("Ready to collect at North Branch");
  });

  it("ACCT-4 gives a queued hold its place in plain words and the pickup branch", () => {
    expect(holdStatusText({ status: "queued", position: 1, pickup: "North Branch" })).toBe("First in the queue · collect from North Branch");
    expect(holdStatusText({ status: "queued", position: 3, pickup: "North Branch" })).toBe("Number 3 in the queue · collect from North Branch");
    expect(holdStatusText({ status: "queued", position: null, pickup: "" })).toBe("In the queue");
  });
});
