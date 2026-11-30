import { describe, expect, it } from "vitest";
import { holdReadyEmail, noticesAllowed } from "../../src/domain/notices.ts";

describe("NOTE-6 one hold email per borrower", () => {
  it("lists every book waiting, where to collect it and until when", () => {
    const message = holdReadyEmail({
      firstName: "Ada",
      items: [
        { title: "Example title", pickupBranch: "North Branch", expires: "Mon, 7 Dec" },
        { title: "Second book", pickupBranch: "South Branch", expires: "Tue, 8 Dec" },
      ],
      libraryName: "Example Library",
      address: "1 Example Street",
    });
    expect(message.subject).toBe("Ready to pick up at Example Library");
    expect(message.text).toBe([
      "Kia ora Ada,",
      "",
      "Ready for you to pick up:",
      "• Example title: collect from North Branch by Mon, 7 Dec",
      "• Second book: collect from South Branch by Tue, 8 Dec",
      "",
      "1 Example Street",
      "",
      "If you no longer need any of these, or have any questions, reply to this email.",
      "",
      "Ngā mihi,",
      "Example Library",
    ].join("\n"));
  });

  it("leaves out what it does not know", () => {
    const message = holdReadyEmail({ firstName: " ", items: [{ title: "T", pickupBranch: "North" }], libraryName: "Example Library" });
    expect(message.text.startsWith("Kia ora,")).toBe(true);
    expect(message.text).not.toMatch(/\n\n\n/);
    expect(message.text).not.toContain("1 Example Street");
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
  const items = [
    { title: "Example title", pickupBranch: "North Branch" },
    { title: "Second book", pickupBranch: "North Branch" },
  ];
  it("repeats the lines inside {{#items}} for each book", () => {
    const message = holdReadyEmail(
      { firstName: "Ada", items, libraryName: "Example Library" },
      { subject: "Ready, {{patron.first_name}}", body: "Hi {{patron.first_name}}\n{{#items}}- {{item.title}}\n{{/items}}Bye" },
    );
    expect(message.subject).toBe("Ready, Ada");
    expect(message.text).toBe("Hi Ada\n- Example title\n- Second book\nBye");
  });

  it("repeats any line mentioning a book, so a one-book wording still lists them all", () => {
    const message = holdReadyEmail(
      { firstName: "Ada", items, libraryName: "Example Library" },
      { subject: "S", body: "Hi {{patron.first_name}}, {{item.title}} is at {{item.pickup_branch}}.\nAddress: {{library.address}}" },
    );
    expect(message.text).toBe("Hi Ada, Example title is at North Branch.\nHi Ada, Second book is at North Branch.");
  });
});

describe("NOTE-8 hold email shows the author first name first", () => {
  it("turns the catalogue heading round for {{item.author}}", () => {
    const message = holdReadyEmail(
      { firstName: "Ada", items: [{ title: "Example title", author: "Example, Ada B., 1950-", pickupBranch: "North" }], libraryName: "Example Library" },
      { subject: "S", body: "<em>{{item.title}}</em> by {{item.author}} is at {{item.pickup_branch}}." },
    );
    expect(message.text).toBe("Example title by Ada B. Example is at North.");
    expect(message.html).toContain("<em>Example title</em> by Ada B. Example");
  });
});
