import { describe, expect, it } from "vitest";
import { displayAuthor } from "../../src/domain/text.ts";

describe("NOTE-8 author names in borrower emails read first name first", () => {
  it.each([
    ["Nelson, James B", "James B Nelson"],
    ["Nelson, James B.", "James B. Nelson"],
    ["Smith, John.", "John Smith"],
    ["Hiebert, D. Edmond ", "D. Edmond Hiebert"],
    ["Gordon, R.P", "R.P Gordon"],
    ["Geering, Lloyd,", "Lloyd Geering"],
    ["Wesley, John, 1703-1791", "John Wesley"],
    ["Wright, N. T., 1948-", "N. T. Wright"],
    ["Veitch, James, ed", "James Veitch"],
    ["Hess, Richard S., ed.", "Richard S. Hess"],
    ["Kaiser, Walter C., Jr", "Walter C. Kaiser Jr"],
    ["King, Martin Luther, Jr., 1929-1968.", "Martin Luther King Jr."],
    ["Kee, Howard, Clark", "Howard Clark Kee"],
    ["Moorman, John, R. H", "John R. H Moorman"],
    ["Aquinas, Thomas, St", "St Thomas Aquinas"],
    ["Augustine, Saint, Bp. of Hippo", "Saint Augustine"],
  ])("%s → %s", (heading, shown) => {
    expect(displayAuthor(heading)).toBe(shown);
  });

  it.each([
    "Catholic Church",
    "Ethics and Public Policy Center (Washington, D.C.)",
    "Bible. O.T. Samuel - Criticism, Interpretation, Etc",
    "Plato",
    "",
  ])("leaves %j as it is", (heading) => {
    expect(displayAuthor(heading)).toBe(heading);
  });
});
