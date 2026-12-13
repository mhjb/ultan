import { describe, expect, it } from "vitest";
import {
  choicesFromForm,
  defaultMergeChoices,
  findDuplicateGroups,
  normaliseName,
  planMerge,
  type MergePatron,
} from "../../src/domain/patron-merge.ts";

function patron(overrides: Partial<MergePatron>): MergePatron {
  return {
    id: 1,
    card_number: "C0001",
    surname: "Example",
    first_name: "Ada",
    preferred_name: "",
    category: "COMMUNITY",
    email: "",
    phone: "",
    expiry: null,
    staff_note: "",
    restriction_note: "",
    restricted_until: null,
    phone_circ_enabled: 0,
    notices_enabled: 0,
    status: "active",
    extra: "{}",
    photo_key: null,
    koha_borrowernumber: null,
    ...overrides,
  };
}

describe("PAT-6 merge borrowers", () => {
  it("PAT-6 defaults to the Koha card and fills each field from whichever side has it", () => {
    const signedUp = patron({ id: 9, card_number: "C1001", email: "ada@example.org.nz", photo_key: "patrons/9/photo", category: "STAFF" });
    const koha = patron({ id: 2, card_number: "1235", koha_borrowernumber: 77, phone: "555", expiry: "2027-01-01", category: "LIBSTAFF" });
    const choices = defaultMergeChoices(signedUp, koha);
    expect(choices).toEqual({ card: "b", name: "b", category: "b", email: "a", phone: "b", expiry: "b", photo: "a" });
  });

  it("PAT-6 keeps the record whose card is chosen and combines notes, restrictions and switches", () => {
    const a = patron({ id: 1, card_number: "1235", staff_note: "Koha note", restricted_until: "2026-12-01", restriction_note: "Lost book", koha_borrowernumber: 5, extra: '{"x":1}' });
    const b = patron({ id: 2, card_number: "C1001", first_name: "Ada B.", email: "ada@example.org.nz", restricted_until: "2027-02-01", phone_circ_enabled: 1, photo_key: "patrons/2/photo", status: "pending", extra: '{"x":2,"y":3}' });
    const plan = planMerge(a, b, { card: "a", name: "b", category: "a", email: "b", phone: "a", expiry: "a", photo: "b" }, "2026-12-14");
    expect(plan.keepId).toBe(1);
    expect(plan.dropId).toBe(2);
    expect(plan.fields.first_name).toBe("Ada B.");
    expect(plan.fields.email).toBe("ada@example.org.nz");
    expect(plan.fields.staff_note).toBe("Koha note\nMerged with card C1001 on 2026-12-14.");
    expect(plan.fields.restricted_until).toBe("2027-02-01");
    expect(plan.fields.restriction_note).toBe("Lost book");
    expect(plan.fields.phone_circ_enabled).toBe(1);
    expect(plan.fields.status).toBe("active");
    expect(JSON.parse(plan.fields.extra)).toEqual({ x: 1, y: 3 });
    expect(plan.fields.koha_borrowernumber).toBe(5);
    expect(plan.photoFrom).toBe(2);
  });

  it("PAT-6 moves the Koha borrowernumber to the survivor unless it already has one", () => {
    const a = patron({ id: 1, card_number: "C1001" });
    const b = patron({ id: 2, card_number: "1235", koha_borrowernumber: 77 });
    const plan = planMerge(a, b, { ...defaultMergeChoices(a, b), card: "a" }, "2026-12-14");
    expect(plan.fields.koha_borrowernumber).toBe(77);
    expect(plan.dropKohaBorrowernumber).toBeNull();
    const both = planMerge(patron({ id: 1, koha_borrowernumber: 5 }), b, { ...defaultMergeChoices(a, b), card: "a" }, "2026-12-14");
    expect(both.dropKohaBorrowernumber).toBe(77);
  });

  it("PAT-6 ignores invalid form choices", () => {
    const defaults = { card: "a", name: "a", category: "a", email: "a", phone: "a", expiry: "a", photo: "a" } as const;
    expect(choicesFromForm({ card: "b", name: "x" }, defaults)).toEqual({ ...defaults, card: "b" });
  });

  it("PAT-6 finds likely duplicates by name or email", () => {
    expect(normaliseName("  Kúng,  HANS ")).toBe("kung hans");
    const groups = findDuplicateGroups([
      { id: 1, surname: "Example", first_name: "Ada", preferred_name: "", email: "ada@example.org.nz" },
      { id: 2, surname: "example", first_name: "ada m.", preferred_name: "", email: "" },
      { id: 3, surname: "Reader", first_name: "Bea", preferred_name: "", email: "ADA@example.org.nz" },
      { id: 4, surname: "Other", first_name: "Cy", preferred_name: "", email: "cy@example.org.nz" },
      { id: 5, surname: "Other", first_name: "Di", preferred_name: "", email: "" },
    ]);
    expect(groups).toEqual([{ ids: [1, 2, 3], reasons: ["email", "name"] }]);
  });
});
