import { describe, expect, it } from "vitest";
import {
  buildCqlQuery,
  cleanImportedMarc,
  createRateLimiter,
  deduplicateAndRankHits,
  defaultCopySources,
  formatCopyRevisionSource,
  normaliseCopyQuery,
  parseCopySources,
  recordQuality,
} from "../../src/domain/copy-cataloguing.ts";
import { duplicateWarning, extractRecord, marcXmlToRecord, subfield, tagOf, type MarcRecord } from "../../src/domain/marc.ts";
import { hitsFromMarcXml, readTextWithLimit, searchCatalogueSources, sruAdapter, type ResponseCache } from "../../src/services/sru.ts";

function makeRecord(opts: {
  control001?: string;
  control003?: string;
  isbn?: string;
  lccn?: string;
  title: string;
  author?: string;
  call050?: [string, string];
  call090?: [string, string];
  subjects?: string[];
  publisher?: string;
  year?: string;
  edition?: string;
  withLocal?: boolean;
}): MarcRecord {
  const fields: MarcRecord["fields"] = [];
  if (opts.control001) fields.push({ "001": opts.control001 });
  if (opts.control003) fields.push({ "003": opts.control003 });
  if (opts.lccn) fields.push({ "010": { ind1: " ", ind2: " ", subfields: [{ a: opts.lccn }] } });
  if (opts.isbn) fields.push({ "020": { ind1: " ", ind2: " ", subfields: [{ a: opts.isbn }] } });
  if (opts.call050) fields.push({ "050": { ind1: " ", ind2: "4", subfields: [{ a: opts.call050[0] }, { b: opts.call050[1] }] } });
  if (opts.call090) fields.push({ "090": { ind1: " ", ind2: " ", subfields: [{ a: opts.call090[0] }, { b: opts.call090[1] }] } });
  if (opts.author) fields.push({ "100": { ind1: "1", ind2: " ", subfields: [{ a: opts.author }] } });
  fields.push({ "245": { ind1: "1", ind2: "0", subfields: [{ a: opts.title }] } });
  if (opts.edition) fields.push({ "250": { ind1: " ", ind2: " ", subfields: [{ a: opts.edition }] } });
  if (opts.publisher || opts.year) {
    fields.push({
      "264": {
        ind1: " ",
        ind2: "1",
        subfields: [
          ...(opts.publisher ? [{ b: opts.publisher }] : []),
          ...(opts.year ? [{ c: opts.year }] : []),
        ],
      },
    });
  }
  for (const subject of opts.subjects ?? []) {
    fields.push({ "650": { ind1: " ", ind2: "0", subfields: [{ a: subject }] } });
  }
  if (opts.withLocal) {
    fields.push({ "852": { ind1: " ", ind2: " ", subfields: [{ b: "MAIN" }, { h: "BX100" }] } });
    fields.push({ "952": { ind1: " ", ind2: " ", subfields: [{ p: "SRC-123" }] } });
    fields.push({ "999": { ind1: " ", ind2: " ", subfields: [{ c: "42" }] } });
  }
  return { leader: "00000nam a2200000 i 4500", fields };
}

describe("COPY-6..COPY-13 copy cataloguing domain & SRU", () => {
  it("COPY-10 builds CQL queries for ISBN, LCCN, and older books without ISBN", () => {
    const loc = defaultCopySources[0]!;
    const k10 = defaultCopySources[1]!;
    const dnb = defaultCopySources[2]!;

    const isbnQ = normaliseCopyQuery({ q: "978-0-306-40615-7" });
    expect(isbnQ.kind).toBe("isbn");
    expect(buildCqlQuery(isbnQ, loc)).toBe('bath.isbn="9780306406157"');
    expect(buildCqlQuery(isbnQ, k10)).toBe('pica.isb="9780306406157"');

    const lccnQ = normaliseCopyQuery({ q: "72-123456" });
    expect(lccnQ.kind).toBe("lccn");
    expect(buildCqlQuery(lccnQ, loc)).toBe('bath.lccn="72-123456"');
    expect(buildCqlQuery(lccnQ, dnb)).toBeNull();

    const oldBookQ = normaliseCopyQuery({ title: "Church Dogmatics", author: "Barth", year: "1957" });
    expect(oldBookQ.kind).toBe("bibliographic");
    expect(buildCqlQuery(oldBookQ, k10)).toBe('pica.tit="Church Dogmatics" and pica.aut="Barth" and pica.jah="1957"');
    expect(buildCqlQuery(oldBookQ, dnb)).toBe('dnb.tit="Church Dogmatics" and dnb.per="Barth" and dnb.jhr="1957"');
  });

  it("COPY-11 parses namespaced MARCXML, sends maximumRecords=10, and caps oversized XML at 2 MB", async () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
      <srw:searchRetrieveResponse xmlns:srw="http://www.loc.gov/zing/srw/">
        <srw:records>
          <srw:record>
            <srw:recordData>
              <marc:record xmlns:marc="http://www.loc.gov/MARC21/slim">
                <marc:leader>00000nam a2200000 i 4500</marc:leader>
                <marc:controlfield tag="001">987654</marc:controlfield>
                <marc:controlfield tag="003">DE-101</marc:controlfield>
                <marc:datafield tag="100" ind1="1" ind2=" "><marc:subfield code="a">Beispiel, Hans</marc:subfield></marc:datafield>
                <marc:datafield tag="245" ind1="1" ind2="0"><marc:subfield code="a">Theologie heute /</marc:subfield></marc:datafield>
              </marc:record>
            </srw:recordData>
          </srw:record>
        </srw:records>
      </srw:searchRetrieveResponse>`;
    const hits = hitsFromMarcXml(xml);
    expect(hits).toHaveLength(1);
    expect(hits[0]!.title).toBe("Theologie heute");
    expect(hits[0]!.author).toBe("Beispiel, Hans");
    expect(marcXmlToRecord(xml).fields.some((f) => tagOf(f) === "001")).toBe(true);

    let requestedUrl = "";
    const outcome = await sruAdapter.search(
      normaliseCopyQuery({ q: "Theologie" }),
      defaultCopySources[2]!,
      {
        bypassCache: true,
        fetch: async (input) => {
          requestedUrl = String(input);
          return new Response(xml);
        },
      },
    );
    expect(requestedUrl).toContain("maximumRecords=10");
    expect(outcome.ok).toBe(true);
    expect(outcome.hits).toHaveLength(1);

    const bigResponse = new Response("x".repeat(2 * 1024 * 1024 + 10));
    await expect(readTextWithLimit(bigResponse)).rejects.toThrow(/limit/i);
  });

  it("COPY-7 queries sources in parallel, isolates timeouts, caches 24h, and enforces 30/min rate limit", async () => {
    const cacheStore = new Map<string, Response>();
    const fakeCache: ResponseCache = {
      match: async (req: Request) => cacheStore.get(req.url)?.clone(),
      put: async (req: Request, res: Response) => {
        cacheStore.set(req.url, res.clone());
      },
    };

    let fetchCount = 0;
    const sources = [defaultCopySources[0]!, defaultCopySources[1]!];
    const mockFetch: typeof fetch = async (input, init) => {
      fetchCount += 1;
      const url = String(input);
      if (url.includes("k10plus")) {
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(new DOMException("Aborted", "AbortError"));
          });
        });
      }
      return new Response(`<record><datafield tag="245" ind1="1" ind2="0"><subfield code="a">Fast Hit</subfield></datafield></record>`);
    };

    const first = await searchCatalogueSources({ q: "Fast Hit" }, sources, {
      fetch: mockFetch,
      cache: fakeCache,
      timeoutMs: 30,
    });
    expect(first.candidates).toHaveLength(1);
    expect(first.outcomes.find((o) => o.source.id === "loc")?.ok).toBe(true);
    const k10Outcome = first.outcomes.find((o) => o.source.id === "k10plus");
    expect(k10Outcome?.ok).toBe(false);
    expect(k10Outcome?.timedOut).toBe(true);
    expect(cacheStore.size).toBe(1); // Only the successful source is cached.

    // Second call serves LOC from Cache API without hitting fetch for LOC again.
    const callsBefore = fetchCount;
    const second = await searchCatalogueSources({ q: "Fast Hit" }, [defaultCopySources[0]!], {
      fetch: mockFetch,
      cache: fakeCache,
    });
    expect(fetchCount).toBe(callsBefore);
    expect(second.outcomes[0]?.fromCache).toBe(true);

    const limiter = createRateLimiter({ limit: 30, windowMs: 60_000 });
    for (let i = 0; i < 30; i += 1) {
      expect(limiter.check("staff@example.org.nz", 1000 + i).allowed).toBe(true);
    }
    const blocked = limiter.check("staff@example.org.nz", 2000);
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSeconds).toBeGreaterThan(0);
    expect(limiter.check("staff@example.org.nz", 62_000).allowed).toBe(true);
  });

  it("COPY-8 deduplicates shared ISBN/LCCN hits and ranks records with 050/090 and 6XX first", () => {
    const bare = makeRecord({ isbn: "9780306406157", title: "Example Work", author: "Author A" });
    const subjectsOnly = makeRecord({ isbn: "9780306406157", title: "Example Work", subjects: ["Theology"], publisher: "Press" });
    const rich = makeRecord({
      isbn: "0306406152", // ISBN-10 of 9780306406157
      lccn: "75-12345",
      title: "Example Work",
      author: "Author A",
      call050: ["BS2095", ".H86"],
      subjects: ["Bible", "Hermeneutics"],
      publisher: "Academic Press",
      year: "1975",
      edition: "2nd ed.",
    });
    const lccnTwin = makeRecord({ lccn: "75-12345", title: "Example Work", call090: ["BS2095", ".H86"] });
    const otherBook = makeRecord({ title: "Other Book", call050: ["BT100", ".O8"] });

    expect(recordQuality(rich).hasLcCallNumber).toBe(true);
    expect(recordQuality(rich).hasSubjects).toBe(true);
    expect(recordQuality(bare).hasLcCallNumber).toBe(false);

    const ranked = deduplicateAndRankHits([
      { source: { id: "k10plus", code: "DE-627", name: "K10plus", sortOrder: 2 }, title: "Example Work", author: "Author A", isbn: "9780306406157", marc: bare },
      { source: { id: "dnb", code: "DE-101", name: "DNB", sortOrder: 3 }, title: "Example Work", author: "", isbn: "9780306406157", marc: subjectsOnly },
      { source: { id: "loc", code: "DLC", name: "Library of Congress", sortOrder: 1 }, title: "Example Work", author: "Author A", isbn: "0306406152", marc: rich },
      { source: { id: "other", code: "OTH", name: "Other", sortOrder: 4 }, title: "Example Work", author: "", isbn: "", marc: lccnTwin },
      { source: { id: "loc", code: "DLC", name: "Library of Congress", sortOrder: 1 }, title: "Other Book", author: "", isbn: "", marc: otherBook },
    ]);

    expect(ranked).toHaveLength(2);
    expect(ranked[0]!.title).toBe("Example Work");
    expect(ranked[0]!.sources.map((s) => s.id)).toEqual(["loc", "other", "dnb", "k10plus"]);
    expect(ranked[0]!.quality.hasLcCallNumber).toBe(true);
    expect(ranked[0]!.quality.hasSubjects).toBe(true);
    expect(ranked[0]!.publisher).toBe("Academic Press");
    expect(ranked[0]!.edition).toBe("2nd ed.");
    expect(ranked[1]!.title).toBe("Other Book");
  });

  it("COPY-9 strips 9XX/852, moves 001/003 into 035, extracts 090 fallback, and checks LCCN duplicates", () => {
    const raw = makeRecord({
      control001: "ocm123456",
      control003: "OCoLC",
      lccn: "2020-999999",
      title: "Clean Import",
      call090: ["BV600", ".C54"],
      withLocal: true,
    });
    const cleaned = cleanImportedMarc(raw, "DLC");
    const tags = cleaned.fields.map(tagOf);
    expect(tags).not.toContain("001");
    expect(tags).not.toContain("003");
    expect(tags).not.toContain("852");
    expect(tags).not.toContain("952");
    expect(tags).not.toContain("999");
    expect(tags).toContain("035");
    const f035 = cleaned.fields.find((f) => tagOf(f) === "035")!;
    expect(subfield(f035, "a")).toBe("(OCoLC)ocm123456");

    expect(extractRecord(cleaned).callNumber).toBe("BV600 .C54");
    expect(formatCopyRevisionSource("Library of Congress")).toBe("Copied from Library of Congress");

    const dup = duplicateWarning(
      [{ id: 10, title: "Different", author: "", isbns: [], lccn: "2020-999999" }],
      { id: 0, title: "Clean Import", author: "", isbns: [], lccn: "2020-999999" },
    );
    expect(dup).toContain("LCCN already on record 10");
  });

  it("COPY-12 & COPY-13 parses legacy 6-field copy_sources JSON alongside new fields", () => {
    const legacy = JSON.stringify([
      {
        name: "Custom SRU",
        baseUrl: "https://example.org.nz/sru",
        isbnIndex: "bath.isbn",
        titleIndex: "bath.title",
        authorIndex: "bath.author",
        schema: "marcxml",
      },
    ]);
    const parsed = parseCopySources(legacy);
    expect(parsed).toHaveLength(1);
    expect(parsed[0]!.protocol).toBe("sru");
    expect(parsed[0]!.enabled).toBe(true);
    expect(parsed[0]!.id).toBe("custom-sru");

    expect(parseCopySources(null).map((s) => s.id)).toEqual(["loc", "k10plus", "dnb"]);
  });
});
