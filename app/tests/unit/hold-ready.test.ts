import { describe, expect, it } from "vitest";
import { holdReadyEmail, noticesAllowed } from "../../src/domain/notices.ts";

describe("NOTE-6 hold ready email", () => {
  it("says what is ready, where, and until when", () => {
    const message = holdReadyEmail({
      firstName: "Ada",
      title: "Example title",
      pickupBranch: "North Branch",
      expires: "Mon, 7 Dec",
      libraryName: "Example Library",
      address: "1 Example Street",
    });
    expect(message.subject).toBe("Your hold is ready at Example Library");
    expect(message.text).toContain("Kia ora Ada,");
    expect(message.text).toContain('"Example title" is ready for you to pick up at North Branch.');
    expect(message.text).toContain("until Mon, 7 Dec");
    expect(message.text).toContain("1 Example Street");
    expect(message.text).toContain("reply to this email");
    expect(message.text.trim().endsWith("Example Library")).toBe(true);
  });

  it("leaves out what it does not know", () => {
    const message = holdReadyEmail({ firstName: " ", title: "T", pickupBranch: "North", libraryName: "Example Library" });
    expect(message.text.startsWith("Kia ora,")).toBe(true);
    expect(message.text).not.toContain("keep it for you");
    expect(message.text).not.toMatch(/\n\n\n/);
  });
});

describe("NOTE-7 notices for one borrower at a time", () => {
  it("allows a borrower when notices are on for everyone, or switched on for them", () => {
    expect(noticesAllowed(false, 0)).toBe(false);
    expect(noticesAllowed(false, 1)).toBe(true);
    expect(noticesAllowed(true, 0)).toBe(true);
    expect(noticesAllowed(false, null)).toBe(false);
  });
});

describe("NOTE-8 hold email from an edited template", () => {
  it("uses the stored wording with the same placeholders", () => {
    const message = holdReadyEmail(
      { firstName: "Ada", title: "Example title", pickupBranch: "North Branch", libraryName: "Example Library" },
      { subject: "Ready: {{item.title}}", body: "Hi {{patron.first_name}}, collect it at {{hold.pickup_branch}}.\nAddress: {{library.address}}" },
    );
    expect(message.subject).toBe("Ready: Example title");
    expect(message.text).toBe("Hi Ada, collect it at North Branch.");
  });
});
