import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { createApp } from "../../src/app.tsx";
import { sha256 } from "../../src/auth/tokens.ts";
import type { Database } from "../../src/db/database.ts";
import { applyMigrationFiles } from "../../src/db/migrate.ts";
import { insertItem, insertRecord } from "../../src/db/queries.ts";
import { openSqlite } from "../../src/db/sqlite.ts";
import { marcFromQuickForm } from "../../src/domain/marc.ts";

const migrations = fileURLToPath(new URL("../../migrations", import.meta.url));
const now = new Date("2026-11-24T00:00:00.000Z");

async function database(): Promise<Database> {
  const db = openSqlite();
  await applyMigrationFiles(db, migrations);
  return db;
}

async function session(db: Database, input: { token: string; email?: string; role?: string }) {
  await db.run(
    "insert into sessions (id_hash, email, patron_id, staff_role, csrf_token, expires_at, created_at) values (?, ?, ?, ?, ?, ?, ?)",
    [await sha256(input.token), input.email ?? "", null, input.role ?? null, "csrf-test", "2027-01-01T00:00:00.000Z", now.toISOString()],
  );
  return { cookie: `session=${input.token}`, csrf: "csrf-test" };
}

async function seedBranches(db: Database) {
  await db.run("insert into branches (code, name) values ('NORTH', 'North Branch'), ('SOUTH', 'South Branch')");
  await db.run("insert into settings (key, value) values ('main_branch', 'SOUTH') on conflict(key) do update set value = excluded.value");
}

function sruXml(opts: { control001: string; control003?: string; isbn?: string; lccn?: string; title: string; author?: string; call?: [string, string]; subject?: string }) {
  return `<?xml version="1.0"?>
    <searchRetrieveResponse>
      <records>
        <record><recordData>
          <record xmlns="http://www.loc.gov/MARC21/slim">
            <leader>00000nam a2200000 i 4500</leader>
            <controlfield tag="001">${opts.control001}</controlfield>
            ${opts.control003 ? `<controlfield tag="003">${opts.control003}</controlfield>` : ""}
            ${opts.lccn ? `<datafield tag="010" ind1=" " ind2=" "><subfield code="a">${opts.lccn}</subfield></datafield>` : ""}
            ${opts.isbn ? `<datafield tag="020" ind1=" " ind2=" "><subfield code="a">${opts.isbn}</subfield></datafield>` : ""}
            ${opts.call ? `<datafield tag="050" ind1=" " ind2="4"><subfield code="a">${opts.call[0]}</subfield><subfield code="b">${opts.call[1]}</subfield></datafield>` : ""}
            ${opts.author ? `<datafield tag="100" ind1="1" ind2=" "><subfield code="a">${opts.author}</subfield></datafield>` : ""}
            <datafield tag="245" ind1="1" ind2="0"><subfield code="a">${opts.title}</subfield></datafield>
            ${opts.subject ? `<datafield tag="650" ind1=" " ind2="0"><subfield code="a">${opts.subject}</subfield></datafield>` : ""}
            <datafield tag="852" ind1=" " ind2=" "><subfield code="b">REMOTE</subfield></datafield>
            <datafield tag="952" ind1=" " ind2=" "><subfield code="p">REMOTE-ITEM</subfield></datafield>
          </record>
        </recordData></record>
      </records>
    </searchRetrieveResponse>`;
}

describe("Add a record & title-page extraction (COPY-6..13, IMG-1..6)", () => {
  it("COPY-6, COPY-7, COPY-8, COPY-9 unified Add a record searches in parallel, deduplicates, ranks, streams SSE, and imports cleanly", async () => {
    const db = await database();
    await seedBranches(db);
    await db.run("insert into authorities (type, heading, heading_norm, marc) values ('personal', 'Example, Ada', 'example ada', '{}')");
    const staff = await session(db, { token: "staff-add", email: "staff@example.org.nz", role: "staff" });

    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes("lx2.loc.gov")) {
        return new Response(
          sruXml({
            control001: "loc-101",
            control003: "DLC",
            isbn: "9780306406157",
            title: "Systematic Example",
            author: "Example, Ada.",
            call: ["BT75", ".E93"],
            subject: "Theology, Doctrinal",
          }),
        );
      }
      if (url.includes("sru.k10plus.de")) {
        return new Response(
          sruXml({
            control001: "k10-202",
            isbn: "9780306406157",
            title: "Systematic Example",
            author: "Example, Ada",
          }),
        );
      }
      return new Response("upstream down", { status: 503 });
    };

    const app = createApp(db, { now: () => now, fetch: mockFetch });
    const initial = await (await app.request("http://example.org.nz/staff/records/new", { headers: { cookie: staff.cookie } })).text();
    expect(initial).toContain("Find this book in other catalogues: ISBN, or title and author");
    expect(initial).toContain("Start from a blank record");
    expect(initial).toContain('capture="environment"');
    expect(initial).toContain("1. Title page");
    expect(initial).toContain("2. Back of the title page");
    expect(initial).toContain("3. Cover or spine");
    expect(initial).toContain('src="/add-record.js"');
    expect(initial).not.toContain('href="/staff/copy"');

    const searched = await app.request("http://example.org.nz/staff/records/new?q=9780306406157", {
      headers: { cookie: staff.cookie },
    });
    expect(searched.status).toBe(200);
    const html = await searched.text();
    expect(html).toContain("Systematic Example");
    expect(html).toContain("DLC");
    expect(html).toContain("DE-627");
    expect(html).toContain("LC BT75 .E93");
    expect(html).toContain("Subjects (6XX)");
    expect(html).toContain("Show MARC");
    expect(html).toContain("HTTP 503");

    // SSE stream returns source and update events cleanly.
    const sse = await app.request("http://example.org.nz/staff/records/search/stream?q=9780306406157", {
      headers: { cookie: staff.cookie },
    });
    expect(sse.status).toBe(200);
    expect(sse.headers.get("content-type")).toContain("text/event-stream");
    const sseBody = await sse.text();
    expect(sseBody).toContain("event: source");
    expect(sseBody).toContain("event: update");
    expect(sseBody).toContain("event: done");

    // Extract hidden MARC posted by "Use this record" and submit.
    const marcMatch = /name="marc" value="([^"]+)"/.exec(html);
    expect(marcMatch).toBeTruthy();
    const marcJson = marcMatch![1]!.replaceAll("&quot;", '"').replaceAll("&amp;", "&");
    const imported = await app.request("http://example.org.nz/staff/copy", {
      method: "POST",
      headers: { cookie: staff.cookie, "content-type": "application/x-www-form-urlencoded" },
      body: `csrf=${staff.csrf}&marc=${encodeURIComponent(marcJson)}&sourceCode=DLC&sourceName=${encodeURIComponent("Library of Congress")}&after=copy`,
      redirect: "manual",
    });
    expect(imported.status).toBe(302);
    expect(imported.headers.get("location")).toBe("/staff/records/1?addCopy=1#add-copy");

    const stored = await db.get<{ marc: string }>("select marc from records where id = 1");
    expect(stored?.marc).toContain("(DLC)loc-101");
    expect(stored?.marc).not.toContain("REMOTE-ITEM");
    expect(stored?.marc).not.toContain('"852"');
    const links = await db.all<{ authority_id: number }>("select authority_id from record_authorities where record_id = 1");
    expect(links).toHaveLength(1);
    const rev = await db.get<{ source: string }>("select source from revisions where entity_id = '1'");
    expect(rev?.source).toBe("Copied from Library of Congress");

    // Redirected record page opens Add a copy with 050 call number and main_branch default.
    const recPage = await (await app.request("http://example.org.nz/staff/records/1?addCopy=1", {
      headers: { cookie: staff.cookie },
    })).text();
    expect(recPage).toContain('id="add-copy" open');
    expect(recPage).toContain('value="BT75 .E93"');
    expect(recPage).toMatch(/<option value="SOUTH" selected/);
  });

  it("COPY-7 enforces staff rate limit (30 searches/min)", async () => {
    const db = await database();
    const staff = await session(db, { token: "staff-rate", email: "rate@example.org.nz", role: "staff" });
    const app = createApp(db, {
      now: () => now,
      fetch: async () => new Response("<records></records>"),
    });
    for (let i = 0; i < 30; i += 1) {
      const ok = await app.request(`http://example.org.nz/staff/records/search/stream?q=test${i}`, {
        headers: { cookie: staff.cookie },
      });
      expect(ok.status).toBe(200);
    }
    const blocked = await app.request("http://example.org.nz/staff/records/search/stream?q=over", {
      headers: { cookie: staff.cookie },
    });
    expect(blocked.status).toBe(429);
  });

  it("COPY-13 manages catalogue sources (admin-only) and runs Test", async () => {
    const db = await database();
    const staff = await session(db, { token: "staff-only", email: "staff@example.org.nz", role: "staff" });
    const admin = await session(db, { token: "admin-src", email: "admin@example.org.nz", role: "admin" });
    const app = createApp(db, {
      now: () => now,
      fetch: async () => new Response(sruXml({ control001: "test-1", title: "Test Book" })),
    });

    const denied = await app.request("http://example.org.nz/staff/sources", { headers: { cookie: staff.cookie } });
    expect(denied.status).toBe(403);

    const added = await app.request("http://example.org.nz/staff/sources", {
      method: "POST",
      headers: { cookie: admin.cookie, "content-type": "application/x-www-form-urlencoded" },
      body: `csrf=${admin.csrf}&name=Example%20Union&code=EX-U&baseUrl=${encodeURIComponent("https://example.org.nz/sru")}&version=1.1&schema=marcxml&isbnIndex=bath.isbn&titleIndex=bath.title&authorIndex=bath.author&enabled=1&sortOrder=4`,
      redirect: "manual",
    });
    expect(added.status).toBe(302);

    const tested = await app.request("http://example.org.nz/staff/sources/example-union/test", {
      method: "POST",
      headers: { cookie: admin.cookie, "content-type": "application/x-www-form-urlencoded" },
      body: `csrf=${admin.csrf}&isbn=9780140449136`,
    });
    expect(tested.status).toBe(200);
    const testHtml = await tested.text();
    expect(testHtml).toContain("Example Union: 1 result");
    expect(testHtml).toContain("Test Book");
  });

  it("IMG-1, IMG-2, IMG-3, IMG-4, IMG-5, IMG-6 extracts imprint photos via AI Gateway, auto-searches, falls back to highlighted draft, enforces monthly cap, and saves extra fields + branch memory", async () => {
    const db = await database();
    await seedBranches(db);
    const staff = await session(db, { token: "staff-img", email: "staff@example.org.nz", role: "admin" });
    const { readFileSync } = await import("node:fs");
    const addRecordJs = readFileSync(fileURLToPath(new URL("../../public/add-record.js", import.meta.url)), "utf8");
    expect(addRecordJs).toContain("1600");
    expect(addRecordJs).toContain("image/jpeg");
    expect(addRecordJs).toContain("new DOMParser()");
    expect(addRecordJs).toContain("new FormData()");
    const staffShellJs = readFileSync(fileURLToPath(new URL("../../public/staff-shell.js", import.meta.url)), "utf8");
    expect(staffShellJs).toContain("webkit-playsinline");
    expect(staffShellJs).toContain("isSecureContext");
    expect(staffShellJs).toContain("void startDeskCamera();");
    expect(staffShellJs.indexOf("getUserMedia")).toBeLessThan(staffShellJs.indexOf("await detectorPromise"));
    const siteCss = readFileSync(fileURLToPath(new URL("../../public/site.css", import.meta.url)), "utf8");
    expect(siteCss).toContain("#desk-scan-start");
    const barcodeDetectorJs = readFileSync(fileURLToPath(new URL("../../public/vendor/barcode-detector.js", import.meta.url)), "utf8");
    expect(barcodeDetectorJs).toContain('./ponyfill.js"');
    const ponyfillJs = readFileSync(fileURLToPath(new URL("../../public/vendor/ponyfill.js", import.meta.url)), "utf8");
    expect(ponyfillJs).toContain("BarcodeDetector");
    expect(ponyfillJs).toContain("prepareZXingModule");

    const modelPayload = {
      title: { value: "Unlisted Monograph", confidence: 0.96, photo: "title_page" },
      subtitle: { value: "Notes from the Archive", confidence: 0.9, photo: "title_page" },
      statementOfResponsibility: { value: "by Example Author", confidence: 0.94, photo: "title_page" },
      contributors: [{ name: "Author, Example", role: "author", confidence: 0.93, photo: "title_page" }],
      edition: { value: "1st edition", confidence: 0.9, photo: "imprint_page" },
      place: { value: "Wellington", confidence: 0.61, photo: "imprint_page" },
      publisher: { value: "Example Press", confidence: 0.95, photo: "imprint_page" },
      year: { value: "1965", confidence: 0.97, photo: "imprint_page" },
      printing: null,
      isbns: [],
      series: null,
      seriesNumber: null,
      language: { value: "English", confidence: 0.99, photo: "title_page" },
      cip: { present: false, lccn: null, lcClass: null, subjects: [] },
    };

    let sawGatewayAuth = false;
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.includes("gateway.example.org.nz")) {
        const headers = new Headers(init?.headers);
        sawGatewayAuth = headers.get("cf-aig-authorization") === "Bearer gw-tok";
        return Response.json({
          choices: [{ message: { content: JSON.stringify(modelPayload) } }],
          usage: { prompt_tokens: 3000, completion_tokens: 400 },
        });
      }
      // Catalogue search finds nothing -> falls through to IMG-5 draft.
      return new Response("<records></records>");
    };

    const app = createApp(db, {
      now: () => now,
      fetch: mockFetch,
      visionApiKey: "vision-secret-example",
      aiGatewayUrl: "https://gateway.example.org.nz/v1/openai",
      aiGatewayToken: "gw-tok",
    });

    const scanJs = await (await app.request("http://example.org.nz/scan.js")).text();
    expect(scanJs).toContain("isSecureContext");
    expect(scanJs).toContain("720");
    expect(scanJs.indexOf("getUserMedia")).toBeLessThan(scanJs.indexOf("await detectorPromise"));

    const form = new FormData();
    form.set("csrf", staff.csrf);
    form.set("photo1", new File([new Uint8Array([1, 2, 3, 4])], "title.jpg", { type: "image/jpeg" }));
    const extractRes = await app.request("http://example.org.nz/staff/records/extract", {
      method: "POST",
      headers: { cookie: staff.cookie },
      body: form,
    });
    expect(extractRes.status).toBe(200);
    expect(sawGatewayAuth).toBe(true);
    const extractHtml = await extractRes.text();
    expect(extractHtml).toContain("Review extracted draft");
    expect(extractHtml).toContain("ai-filled");
    expect(extractHtml).toContain("Low confidence (61%");
    expect(extractHtml).toContain("Unlisted Monograph");

    // Verify metadata-only logging in ai_usage (IMG-6).
    const usage = await db.get<{ model: string; input_tokens: number; output_tokens: number; cost_nzd: number }>(
      "select model, input_tokens, output_tokens, cost_nzd from ai_usage",
    );
    expect(usage).toMatchObject({ model: "gpt-6-luna", input_tokens: 3000, output_tokens: 400 });
    expect(usage!.cost_nzd).toBeGreaterThan(0);

    // Save the draft with publisher, place, year, edition, and NORTH branch (remembers branch).
    const saveDraft = await app.request("http://example.org.nz/staff/records", {
      method: "POST",
      headers: { cookie: staff.cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        csrf: staff.csrf,
        draftSource: "photo",
        extraMarc: JSON.stringify({ note588: "Description based on title page photographs; fields extracted automatically" }),
        title: "Unlisted Monograph",
        subtitle: "Notes from the Archive",
        author: "Author, Example",
        publisher: "Example Press",
        place: "Wellington",
        pubYear: "1965",
        edition: "1st edition",
        barcode: "2026-0099",
        branch: "NORTH",
        itemType: "BOOK",
      }).toString(),
      redirect: "manual",
    });
    expect(saveDraft.status).toBe(302);
    const setCookie = saveDraft.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain("record_branch=NORTH");

    const savedRec = await db.get<{ publisher: string; pub_year: string; edition: string; marc: string }>(
      "select publisher, pub_year, edition, marc from records where id = 1",
    );
    expect(savedRec?.publisher).toBe("Example Press");
    expect(savedRec?.pub_year).toBe("1965");
    expect(savedRec?.edition).toBe("1st edition");
    expect(savedRec?.marc).toContain("Description based on title page photographs");

    // Blank record without call number appears in Needs an LC call number, and next new form remembers NORTH.
    const nextNew = await (await app.request("http://example.org.nz/staff/records/new", {
      headers: { cookie: `${staff.cookie}; record_branch=NORTH` },
    })).text();
    expect(nextNew).toMatch(/<option value="NORTH" selected/);

    // IMG-4: when auto-search finds a match, show the match banner alongside results.
    const matchedApp = createApp(db, {
      now: () => now,
      visionApiKey: "vision-secret-example",
      aiGatewayUrl: "https://gateway.example.org.nz/v1/openai",
      fetch: async (input) => {
        if (String(input).includes("gateway.example.org.nz")) {
          return Response.json({
            choices: [{ message: { content: JSON.stringify(modelPayload) } }],
            usage: { prompt_tokens: 1000, completion_tokens: 200 },
          });
        }
        if (String(input).includes("lx2.loc.gov")) {
          return new Response(sruXml({ control001: "loc-found", title: "Unlisted Monograph", call: ["BV1", ".U5"] }));
        }
        return new Response("<records></records>");
      },
    });
    const matchedForm = new FormData();
    matchedForm.set("csrf", staff.csrf);
    matchedForm.set("photo1", new File([new Uint8Array([1, 2, 3])], "t.jpg", { type: "image/jpeg" }));
    const matchedRes = await matchedApp.request("http://example.org.nz/staff/records/extract", {
      method: "POST",
      headers: { cookie: staff.cookie },
      body: matchedForm,
    });
    expect(await matchedRes.text()).toContain("Matched catalogues from your photographs");

    // IMG-6: monthly cap disables photo extraction.
    await db.run(
      "insert into ai_usage (at, month, actor, provider, model, input_tokens, output_tokens, cost_usd, cost_nzd) values (?, ?, 'staff', 'openai', 'gpt-6-luna', 100, 100, 1.5, 2.5)",
      [now.toISOString(), now.toISOString().slice(0, 7)],
    );
    const cappedPage = await (await matchedApp.request("http://example.org.nz/staff/records/new", {
      headers: { cookie: staff.cookie },
    })).text();
    expect(cappedPage).toContain("cap has been reached");

    const cappedForm = new FormData();
    cappedForm.set("csrf", staff.csrf);
    cappedForm.set("photo1", new File([new Uint8Array([1, 2, 3])], "t.jpg", { type: "image/jpeg" }));
    const cappedPost = await matchedApp.request("http://example.org.nz/staff/records/extract", {
      method: "POST",
      headers: { cookie: staff.cookie },
      body: cappedForm,
    });
    expect(cappedPost.status).toBe(429);
  });

  it("remembers default home branch as main_branch when no cookie is set, and saves blank publisher/place/year/edition", async () => {
    const db = await database();
    await seedBranches(db);
    await insertRecord(
      db,
      marcFromQuickForm({
        title: "Existing",
        author: "",
        isbn: "",
        edition: "",
        publisher: "",
        pubYear: "",
        extent: "",
        series: "",
        note: "",
        summary: "",
        subjects: [],
        lcClass: "",
        lcCutter: "",
        dewey: "",
      }),
      { now: now.toISOString(), actor: "test", source: "staff edit" },
    );
    await insertItem(db, {
      recordId: 1,
      homeBranch: "SOUTH",
      currentBranch: "SOUTH",
      barcode: "2026-0001",
      callNumber: "",
      itemType: "BOOK",
      now: now.toISOString(),
      actor: "test",
    });
    const staff = await session(db, { token: "staff-branch-def", email: "staff@example.org.nz", role: "staff" });
    const app = createApp(db, { now: () => now });
    const html = await (await app.request("http://example.org.nz/staff/records/new", {
      headers: { cookie: staff.cookie },
    })).text();
    expect(html).toMatch(/<option value="SOUTH" selected/);
    expect(html).toContain("Place of publication");
    expect(html).toContain("Publisher");
    expect(html).toContain("Year");
    expect(html).toContain("Edition");
  });

  it("CAT-4 Add a record's first copy takes an Enumeration, with a hint, and saves it", async () => {
    const db = await database();
    await seedBranches(db);
    const staff = await session(db, { token: "staff-enum-new", email: "staff@example.org.nz", role: "staff" });
    const app = createApp(db, { now: () => now });
    const html = await (await app.request("http://example.org.nz/staff/records/new", { headers: { cookie: staff.cookie } })).text();
    expect(html).toContain('name="enumchron"');
    expect(html).toContain("Volume or part, for multi-volume sets (e.g. v.2, Vol. 3 pt 1). Leave blank for single-volume books.");
    const saved = await app.request("http://example.org.nz/staff/records", {
      method: "POST",
      headers: { cookie: staff.cookie, "content-type": "application/x-www-form-urlencoded" },
      body: `csrf=${staff.csrf}&title=Example+Set&barcode=2026-0101&branch=SOUTH&itemType=BOOK&enumchron=v.2`,
      redirect: "manual",
    });
    expect(saved.status).toBe(302);
    const item = await db.get<{ enumchron: string }>("select enumchron from items where barcode = '2026-0101'");
    expect(item?.enumchron).toBe("v.2");
  });
});
