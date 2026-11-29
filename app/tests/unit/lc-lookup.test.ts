import { describe, expect, it } from "vitest";
import { cleanLcCallNumber, lcFromHarvard, lcFromOpenLibrary, splitLcFor050 } from "../../src/domain/lc-lookup.ts";
import { findLcCallNumber } from "../../src/services/call-number-lookup.ts";

describe("CAT-11 LC call numbers from Harvard Library and Open Library", () => {
  it("reads Open Library's classifications", () => {
    const payload = { "ISBN:9780000000000": { title: "T", classifications: { lc_classifications: ["ML3176 .M4 1993"], dewey_decimal_class: ["264"] } } };
    expect(lcFromOpenLibrary(payload)).toBe("ML3176 .M4 1993");
    expect(lcFromOpenLibrary({ "ISBN:1": { title: "T" } })).toBeNull();
    expect(lcFromOpenLibrary({})).toBeNull();
  });

  it("reads Harvard's MODS classification whether one record or many", () => {
    const one = { items: { mods: { classification: { "@authority": "lcc", "#text": "BT743 .N35 1992" } } } };
    expect(lcFromHarvard(one)).toBe("BT743 .N35 1992");
    const many = {
      items: {
        mods: [
          { classification: [{ "@authority": "ddc", "#text": "264/.05" }] },
          { classification: [{ "@authority": "ddc", "#text": "264" }, { "@authority": "lcc", "#text": "ML3176 .M4 1993" }] },
        ],
      },
    };
    expect(lcFromHarvard(many)).toBe("ML3176 .M4 1993");
    expect(lcFromHarvard({ pagination: { numFound: 0 } })).toBeNull();
  });

  it("tidies LC numbers and rejects anything that is not LC", () => {
    expect(cleanLcCallNumber("z695.z8l5226 2005")).toBe("Z695.Z8 L5226 2005");
    expect(cleanLcCallNumber("BT 743 .N35")).toBe("BT743 .N35");
    expect(cleanLcCallNumber("264/.0513702")).toBeNull();
    expect(splitLcFor050("BT743 .N35 1992")).toEqual({ a: "BT743", b: ".N35 1992" });
  });

  it("tries Harvard then Open Library by ISBN, then Harvard by title and author with this book's year", async () => {
    const asked: string[] = [];
    const respond = (body: unknown) => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
    const fake = (answers: Record<string, unknown>) =>
      (async (input: string | URL | Request) => {
        const url = new URL(String(input));
        asked.push(`${url.hostname}${url.search}`);
        const key = Object.keys(answers).find((k) => `${url.hostname}${url.search}`.includes(k));
        return respond(key ? answers[key] : {});
      }) as typeof fetch;

    const byHarvard = await findLcCallNumber(
      { isbns: ["9780664251802"], title: "T", author: "A" },
      fake({ "identifier=9780664251802": { items: { mods: { classification: { "@authority": "lcc", "#text": "ML3176 .M4 1993" } } } } }),
    );
    expect(byHarvard).toEqual({ callNumber: "ML3176 .M4 1993", source: "Harvard Library", matchedBy: "ISBN" });

    const byOpenLibrary = await findLcCallNumber(
      { isbns: ["9780664251802"], title: "T", author: "A" },
      fake({ "ISBN%3A9780664251802": { "ISBN:9780664251802": { classifications: { lc_classifications: ["ML3176 .M4 1993"] } } } }),
    );
    expect(byOpenLibrary?.source).toBe("Open Library");

    asked.length = 0;
    const byTitle = await findLcCallNumber(
      { isbns: [], title: "Body theology: a study", author: "Nelson, James B.", year: "2001" },
      fake({ "title=Body+theology": { items: { mods: { classification: { "@authority": "lcc", "#text": "BT743 .N35 1992" } } } } }),
    );
    expect(byTitle).toEqual({ callNumber: "BT743 .N35 2001", source: "Harvard Library", matchedBy: "title and author" });
    expect(asked[0]).toContain("name=Nelson");

    expect(await findLcCallNumber({ isbns: ["9780664251802"], title: "T", author: "A" }, fake({}))).toBeNull();
    const failing = (async () => { throw new Error("offline"); }) as typeof fetch;
    expect(await findLcCallNumber({ isbns: ["9780664251802"], title: "T", author: "A" }, failing)).toBeNull();
  });
});
