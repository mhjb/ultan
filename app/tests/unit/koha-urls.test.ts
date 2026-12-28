import { describe, expect, it } from "vitest";
import { isRetiredKohaSearch, kohaSearchPath, kohaTarget } from "../../src/domain/koha-urls.ts";

const qs = (s: string) => new URLSearchParams(s);

describe("KOHA-4 old Koha URLs", () => {
  it("KOHA-4 maps OPAC record pages to the biblionumber", () => {
    for (const script of ["opac-detail.pl", "opac-MARCdetail.pl", "opac-ISBDdetail.pl", "opac-reserve.pl"]) {
      expect(kohaTarget(script, qs("biblionumber=123"))).toEqual({ kind: "bib", biblionumber: 123, staff: false });
    }
    expect(kohaTarget("catalogue/detail.pl", qs("biblionumber=9"))).toEqual({ kind: "bib", biblionumber: 9, staff: true });
    expect(kohaTarget("opac-detail.pl", qs("biblionumber=abc"))).toEqual({ kind: "path", to: "/" });
  });

  it("KOHA-4 maps Koha searches to Ultan queries", () => {
    expect(kohaSearchPath(qs("q=theology"))).toBe("/?q=theology");
    expect(kohaSearchPath(qs("idx=kw&q=pacific+theology"))).toBe("/?q=pacific+theology");
    expect(kohaSearchPath(qs("idx=au,wrdl&q=Smith"))).toBe("/?q=au%3ASmith");
    expect(kohaSearchPath(qs("q=su-to:{Bible}"))).toBe("/?q=su%3ABible");
    expect(kohaSearchPath(qs('q=ti,phr:"New Testament"'))).toBe("/?q=ti%3A%22New+Testament%22");
    expect(kohaSearchPath(qs("idx=ti&q=Grace&idx=au&q=Barth"))).toBe("/?q=ti%3AGrace+au%3ABarth");
    expect(kohaSearchPath(qs("q=an:4760"))).toBe("/");
    expect(kohaSearchPath(qs(""))).toBe("/");
  });

  it("KOHA-4 maps account and home pages", () => {
    expect(kohaTarget("opac-main.pl", qs(""))).toEqual({ kind: "path", to: "/" });
    expect(kohaTarget("opac-user.pl", qs(""))).toEqual({ kind: "path", to: "/account" });
    expect(kohaTarget("opac-readingrecord.pl", qs(""))).toEqual({ kind: "path", to: "/account" });
    expect(kohaTarget("opac-something-new.pl", qs(""))).toEqual({ kind: "path", to: "/" });
    expect(kohaTarget("", qs(""))).toEqual({ kind: "path", to: "/" });
    expect(kohaTarget("circ/circulation.pl", qs("borrowernumber=5"))).toEqual({ kind: "path", to: "/staff/checkout" });
    expect(kohaTarget("mainpage.pl", qs(""))).toEqual({ kind: "path", to: "/staff" });
  });

  it("KOHA-5 retires filter, paging and ccl links but keeps plain searches and record links", () => {
    const opac = "/cgi-bin/koha/opac-search.pl";
    expect(isRetiredKohaSearch(opac, qs("q=ccl%3Dsu%3ABible&limit=au:Smith"))).toBe(true);
    expect(isRetiredKohaSearch(opac, qs("q=theology&offset=20"))).toBe(true);
    expect(isRetiredKohaSearch("/cgi-bin/koha/catalogue/search.pl", qs("q=ccl=an:4"))).toBe(true);
    expect(isRetiredKohaSearch("/", qs("q=ccl%3Dsu+Bible"))).toBe(true);
    expect(isRetiredKohaSearch("/cgi-bin/koha/opac-export.pl", qs("bib=4&format=ris&op=export"))).toBe(true);
    expect(isRetiredKohaSearch(opac, qs("idx=ti&q=grace"))).toBe(false);
    expect(isRetiredKohaSearch("/cgi-bin/koha/opac-detail.pl", qs("biblionumber=4"))).toBe(false);
    expect(isRetiredKohaSearch("/", qs("q=theology&offset=50"))).toBe(false);
  });
});
