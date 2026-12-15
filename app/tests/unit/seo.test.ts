import { describe, expect, it } from "vitest";
import { withLibraryIdentity } from "../../src/lib/brand.ts";
import { homeDescription, recordDescription } from "../../src/web/seo.tsx";

describe("SEO-8 record descriptions", () => {
  it("SEO-8 leads with the subtitle, then imprint, then up to four subjects", () => {
    const text = recordDescription({
      author: "A. Example",
      pub_year: "2017",
      publisher: "Example Press",
      subtitle: "an introduction /",
      subjects: ["Theology.", "Bible", "Ethics", "Prayer", "Mission"],
    });
    expect(text).toBe("An introduction. A. Example · 2017 · Example Press. Subjects: Theology; Bible; Ethics; Prayer.");
  });

  it("SEO-8 keeps descriptions under 200 characters at a word boundary", () => {
    const text = recordDescription({ author: "A. Example", pub_year: "", publisher: "", subtitle: "word ".repeat(80) });
    expect(text.length).toBeLessThanOrEqual(200);
    expect(text.endsWith("word…")).toBe(true);
  });

  it("SEO-8 falls back to the catalogue sentence when the record has nothing to say", () => {
    withLibraryIdentity("Example Library", "Example", () => {
      expect(recordDescription({ author: "", pub_year: "", publisher: "" })).toBe("Search the Example Library catalogue.");
    });
  });
});

describe("SEO-7 home description", () => {
  it("SEO-7 counts titles, and a custom description wins", () => {
    withLibraryIdentity("Example Library", "Example", () => {
      expect(homeDescription({ titles: 5341 })).toBe(
        "Search 5,341 titles in the Example Library catalogue, see what is on the shelf, and reserve books to borrow.",
      );
      expect(homeDescription({ titles: 0 })).toContain("Search the Example Library catalogue");
      expect(homeDescription({ titles: 10, custom: "  Our library.  " })).toBe("Our library.");
    });
  });
});
