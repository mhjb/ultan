import { describe, expect, it } from "vitest";
import { sha256 } from "../../src/auth/tokens.ts";
import { createApp } from "../../src/app.tsx";
import type { Database } from "../../src/db/database.ts";
import { applyMigrationFiles } from "../../src/db/migrate.ts";
import { openSqlite } from "../../src/db/sqlite.ts";
import { marcFromQuickForm } from "../../src/domain/marc.ts";
import { insertItem, insertRecord } from "../../src/db/queries.ts";
import type { ObjectBucket } from "../../src/storage.ts";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const migrations = fileURLToPath(new URL("../../migrations", import.meta.url));
const now = new Date("2026-11-11T00:00:00.000Z");

async function database(): Promise<Database> {
  const db = openSqlite();
  await applyMigrationFiles(db, migrations);
  return db;
}

async function session(db: Database, input: { token: string; email?: string; patronId?: number; role?: string }) {
  await db.run(
    "insert into sessions (id_hash, email, patron_id, staff_role, csrf_token, expires_at, created_at) values (?, ?, ?, ?, ?, ?, ?)",
    [await sha256(input.token), input.email ?? "", input.patronId ?? null, input.role ?? null, "csrf-test", "2027-01-01T00:00:00.000Z", now.toISOString()],
  );
  return { cookie: `session=${input.token}`, csrf: "csrf-test" };
}

async function catalogue(db: Database) {
  const recordId = await insertRecord(db, marcFromQuickForm({
    title: "Example title",
    author: "A. Example",
    isbn: "9780306406157",
    edition: "",
    publisher: "Example Press",
    pubYear: "2017",
    extent: "",
    series: "",
    note: "",
    summary: "",
    subjects: ["Theology", "Bible"],
    lcClass: "BS2095",
    lcCutter: ".H86",
    dewey: "",
  }), { now: now.toISOString(), actor: "test", source: "staff edit" });
  await insertItem(db, {
    recordId,
    homeBranch: "NORTH",
    currentBranch: "NORTH",
    barcode: "2026-0001",
    callNumber: "BS2095 .H86 2017",
    itemType: "BOOK",
    now: now.toISOString(),
    actor: "test",
  });
  await db.run("insert into branches (code, name) values ('NORTH', 'North Branch')");
  await db.run("insert into lookups (kind, code, label, not_for_loan) values ('collection', 'GEN', 'General', 0)");
  await db.run(
    "insert into patrons (card_number, surname, first_name, preferred_name, category, email, expiry, status, phone_circ_enabled) values ('C0001', 'Example', 'Ada', 'Ada', 'STUDENT', 'ada@example.org.nz', '2027-01-01', 'active', 1)",
  );
  // LBL-4: these copies are on the shelf with labels, so they show in Recently added.
  await db.run("update items set labelled_at = date_acquired");
  return recordId;
}

describe("UI review behaviours", () => {
  it("UX-6 redirects signed-out staff to auth", async () => {
    const db = await database();
    const app = createApp(db, { now: () => now });
    const response = await app.request("http://example.org.nz/staff/checkout", { redirect: "manual" });
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toContain("/auth?next=");
  });

  it("UX-30 staff shell and UX-31 desk home", async () => {
    const db = await database();
    await catalogue(db);
    const staff = await session(db, { token: "staff-ux", email: "staff@example.org.nz", role: "admin" });
    const app = createApp(db, { now: () => now });
    const home = await (await app.request("http://example.org.nz/staff", { headers: { cookie: staff.cookie } })).text();
    expect(home).toContain("Today");
    expect(home).toContain("staff-nav");
    expect(home).toContain("Check out");
    expect(home).not.toContain(">Admin<");
  });

  it("REP-9 staff home warns until a backup is saved, and again when the last one is old", async () => {
    const db = await database();
    await catalogue(db);
    const staff = await session(db, { token: "staff-backup", email: "staff@example.org.nz", role: "admin" });
    const bucket = memoryBucket();
    let at = now;
    const app = createApp(db, { now: () => at, bucket });
    const home = async () => (await app.request("http://example.org.nz/staff", { headers: { cookie: staff.cookie } })).text();
    expect(await home()).toContain("No backup saved yet");
    const saved = await app.request("http://example.org.nz/staff/backup", {
      method: "POST", redirect: "manual", headers: { cookie: staff.cookie, "content-type": "application/x-www-form-urlencoded" }, body: `csrf=${staff.csrf}`,
    });
    expect(saved.status).toBe(302);
    expect(bucket.keys().some((key) => key.endsWith("/manifest.json"))).toBe(true);
    const fresh = await home();
    expect(fresh).not.toContain("No backup");
    expect(fresh).not.toContain("none yet");
    at = new Date(now.getTime() + 3 * 86_400_000);
    expect(await home()).toContain("No backup for more than two days");
  });

  it("UX-18 /app uses the borrower session", async () => {
    const db = await database();
    await catalogue(db);
    const patron = await session(db, { token: "patron-ux", email: "ada@example.org.nz", patronId: 1 });
    const app = createApp(db, { now: () => now });
    const html = await (await app.request("http://example.org.nz/app", { headers: { cookie: patron.cookie } })).text();
    expect(html).toContain("Scan to borrow");
    expect(html).not.toContain('href="/auth">Sign in</a>');
  });

  it("UX-113 signed-in account band has no Sign in link", async () => {
    const db = await database();
    await catalogue(db);
    const patron = await session(db, { token: "patron-band", email: "ada@example.org.nz", patronId: 1 });
    const app = createApp(db, { now: () => now });
    const html = await (await app.request("http://example.org.nz/account", { headers: { cookie: patron.cookie } })).text();
    const band = html.slice(html.indexOf('<header class="band">'), html.indexOf("</header>"));
    expect(band).not.toContain('href="/auth"');
    expect(band).toContain("Account");
    expect(html).toContain("Kia ora");
  });

  it("UX-111 record page puts the title before copies", async () => {
    const db = await database();
    await catalogue(db);
    const app = createApp(db, { now: () => now });
    const html = await (await app.request("http://example.org.nz/records/1")).text();
    expect(html).toContain("record-layout");
    expect(html).toContain("record-main");
    expect(html).not.toContain("copies-table");
    expect(html.indexOf("<h1")).toBeLessThan(html.indexOf("record-details"));
  });

  it("UX-134 hides the copies section for a single copy and UX-136 hides empty subjects", async () => {
    const db = await database();
    const recordId = await insertRecord(db, marcFromQuickForm({
      title: "No subjects",
      author: "Hart, David Bentley",
      isbn: "9780801039386",
      edition: "",
      publisher: "Example Press",
      pubYear: "2022",
      extent: "",
      series: "",
      note: "",
      summary: "",
      subjects: [],
      lcClass: "BT",
      lcCutter: ".H34",
      dewey: "",
    }), { now: now.toISOString(), actor: "test", source: "staff edit" });
    await insertItem(db, {
      recordId,
      homeBranch: "NORTH",
      currentBranch: "NORTH",
      barcode: "2026-0099",
      callNumber: "BT .H34 2022",
      itemType: "BOOK",
      now: now.toISOString(),
      actor: "test",
    });
    await db.run("insert into branches (code, name) values ('NORTH', 'North Branch')");
    const app = createApp(db, { now: () => now });
    const html = await (await app.request(`http://example.org.nz/records/${recordId}`)).text();
    expect(html).not.toContain("copies-table");
    expect(html).not.toContain(">Subjects<");
    const byline = html.slice(html.indexOf("record-byline"), html.indexOf("record-availability"));
    expect(byline).toContain("David Bentley Hart");
    expect(byline).not.toContain("Hart, David Bentley");
  });

  it("UX-134 shows copies table when more than one copy", async () => {
    const db = await database();
    const recordId = await insertRecord(db, marcFromQuickForm({
      title: "Several copies",
      author: "Example, A",
      isbn: "9780306406157",
      edition: "",
      publisher: "Example Press",
      pubYear: "2017",
      extent: "",
      series: "",
      note: "",
      summary: "",
      subjects: [],
      lcClass: "BS",
      lcCutter: ".E1",
      dewey: "",
    }), { now: now.toISOString(), actor: "test", source: "staff edit" });
    for (const [index, branch] of [["NORTH", "2026-0101"], ["SOUTH", "2026-0102"], ["NORTH", "2026-0103"]].entries()) {
      await insertItem(db, {
        recordId,
        homeBranch: branch[0]!,
        currentBranch: branch[0]!,
        barcode: branch[1]!,
        callNumber: `BS .E1 2017 c.${index + 1}`,
        itemType: "BOOK",
        now: now.toISOString(),
        actor: "test",
      });
    }
    await db.run("insert into branches (code, name) values ('NORTH', 'North Branch'), ('SOUTH', 'South Branch')");
    const app = createApp(db, { now: () => now });
    const html = await (await app.request(`http://example.org.nz/records/${recordId}`)).text();
    expect(html).toContain("copies-table");
    expect(html).toContain("Available · North Branch and South Branch");
    expect(html.match(/<tr>/g)?.length).toBeGreaterThanOrEqual(4);
  });

  it("UX-133 keeps record-main as a block column", async () => {
    const db = await database();
    await catalogue(db);
    const app = createApp(db, { now: () => now });
    const html = await (await app.request("http://example.org.nz/records/1")).text();
    expect(html).toContain('<div class="record-cover">');
    expect(html).toContain('<div class="record-main">');
    expect(html).toContain("record-byline");
  });

  it("UX-139 staff edit link is last in record-main and UX-142 back link keeps the search", async () => {
    const db = await database();
    await catalogue(db);
    const staff = await session(db, { token: "staff-record", email: "staff@example.org.nz", role: "admin" });
    const app = createApp(db, { now: () => now });
    const staffHtml = await (await app.request("http://example.org.nz/records/1", { headers: { cookie: staff.cookie } })).text();
    expect(staffHtml).toContain('class="record-staff-edit"');
    expect(staffHtml).not.toContain("Staff: edit this record");
    const pubHtml = await (await app.request("http://example.org.nz/records/1?from=%2F%3Fq%3DExample")).text();
    expect(pubHtml).toContain("Back to results");
    expect(pubHtml).toContain('href="/?q=Example"');
    const signedOut = await (await app.request("http://example.org.nz/records/1")).text();
    expect(signedOut).not.toContain("Edit record");
  });

  it("UX-112 cover img fades in and removes on error", async () => {
    const db = await database();
    await catalogue(db);
    const app = createApp(db, { now: () => now });
    const html = await (await app.request("http://example.org.nz/")).text();
    expect(html).toContain('data-cover="1"');
    expect(html).toContain('src="/covers.js"');
    expect(html).not.toMatch(/onload="[^"]*&#39;/);
    const missing = await app.request("http://example.org.nz/covers/record/1");
    expect(missing.status).toBe(404);
  });

  it("UX-121 search placeholder is short on phones", async () => {
    const db = await database();
    const app = createApp(db, { now: () => now });
    const html = await (await app.request("http://example.org.nz/")).text();
    expect(html).toContain('placeholder="Search the library"');
    expect(html).toContain("Borrow with your phone");
  });

  it("UX-126 manifest starts at /app with PNG icons", async () => {
    const db = await database();
    const app = createApp(db, { now: () => now });
    const manifest = await (await app.request("http://example.org.nz/manifest.webmanifest")).json() as {
      start_url: string;
      icons: { src: string; type: string }[];
    };
    expect(manifest.start_url).toBe("/app");
    expect(manifest.icons.some((icon) => icon.src.includes("icon-192.png"))).toBe(true);
    expect(manifest.icons.some((icon) => icon.src.includes("icon-maskable-512.png"))).toBe(true);
    const { existsSync } = await import("node:fs");
    const { fileURLToPath } = await import("node:url");
    expect(existsSync(fileURLToPath(new URL("../../public/apple-touch-icon.png", import.meta.url)))).toBe(true);
  });

  it("UX-127 register fields have autocomplete tokens", async () => {
    const db = await database();
    const app = createApp(db, { now: () => now });
    const { cookie } = await session(db, { token: "guest-token", email: "bea@example.org.nz" });
    const html = await (await app.request("http://example.org.nz/register", { headers: { cookie } })).text();
    expect(html).toContain('autocomplete="family-name"');
    expect(html).toContain('autocomplete="given-name"');
    expect(html).toContain('autocomplete="email"');
    expect(html).toContain('autocomplete="tel"');
  });

  it("UX-19 kiosk is QWERTY", async () => {
    const db = await database();
    const app = createApp(db, { now: () => now });
    const html = await (await app.request("http://example.org.nz/kiosk")).text();
    expect(html).toContain('data-key="Q"');
    expect(html).toContain('data-key="W"');
    expect(html).toContain("Borrow with your phone");
    const script = await (await app.request("http://example.org.nz/kiosk.js")).text();
    expect(script).toContain("Still there?");
    expect(script).toContain("90000");
  });

  it("UX-10 hides the facet wall on empty home and when a search has no facets, and UX-11 labels branches", async () => {
    const db = await database();
    await catalogue(db);
    const app = createApp(db, { now: () => now });
    const home = await (await app.request("http://example.org.nz/")).text();
    expect(home).toContain(">Browse</");
    expect(home).toContain("How to borrow");
    expect(home.indexOf("How to borrow")).toBeLessThan(home.indexOf(">Browse</"));
    expect(home).not.toContain("facet-groups");
    const search = await (await app.request("http://example.org.nz/?q=example")).text();
    expect(search).toContain("North Branch");
    expect(search).toMatch(/of 1 for|1–1 of 1/);
    expect(search).toContain('class="results-layout"');
    expect(search).not.toContain("no-facets");
    await insertRecord(db, marcFromQuickForm({
      title: "Solitary pamphlet",
      author: "B. Example",
      isbn: "",
      edition: "",
      publisher: "Example Press",
      pubYear: "2019",
      extent: "",
      series: "",
      note: "",
      summary: "",
      subjects: ["Hymns"],
      lcClass: "BV350",
      lcCutter: ".E93",
      dewey: "",
    }), { now: now.toISOString(), actor: "test", source: "staff edit" });
    const single = await (await app.request("http://example.org.nz/?q=solitary")).text();
    expect(single).toContain("Solitary pamphlet");
    expect(single).not.toContain("facet-groups");
    expect(single).toContain('class="results-layout no-facets"');
  });

  it("UX-13 subjects are separate links and UX-34 confirm anonymise", async () => {
    const db = await database();
    const id = await catalogue(db);
    const staff = await session(db, { token: "staff-confirm", email: "staff@example.org.nz", role: "admin" });
    const app = createApp(db, { now: () => now });
    const record = await (await app.request(`http://example.org.nz/records/${id}`)).text();
    expect(record).toContain("Subjects");
    expect(record).toContain("Theology");
    expect(record).toContain("Bible");
    const confirm = await (await app.request("http://example.org.nz/staff/patrons/1/anonymise/confirm", {
      headers: { cookie: staff.cookie },
    })).text();
    expect(confirm).toContain("cannot be undone");
    expect(confirm).toContain("btn danger");
  });

  it("UX-15 sign-in puts Google first", async () => {
    const db = await database();
    const app = createApp(db, { now: () => now, googleClientId: "client-example", mail: async () => ({ ok: true }) });
    const html = await (await app.request("http://example.org.nz/auth")).text();
    const google = html.indexOf("Sign in with Google");
    const email = html.indexOf("Email me a link");
    expect(google).toBeGreaterThan(-1);
    expect(email).toBeGreaterThan(google);
  });

  it("UX-12 shows availability on results", async () => {
    const db = await database();
    await catalogue(db);
    const app = createApp(db, { now: () => now });
    const html = await (await app.request("http://example.org.nz/?q=example")).text();
    expect(html).toContain("Available");
    expect(html).toContain('class="status good"');
  });

  it("UX-12 home and search use a non-empty call number or lc_class for LoC letters", async () => {
    const db = await database();
    const blankFirst = await insertRecord(db, marcFromQuickForm({
      title: "Blank first copy",
      author: "B. Example",
      isbn: "",
      edition: "",
      publisher: "Example Press",
      pubYear: "2018",
      extent: "",
      series: "",
      note: "",
      summary: "",
      subjects: ["Theology"],
      lcClass: "BT",
      lcCutter: ".A1",
      dewey: "",
    }), { now: now.toISOString(), actor: "test", source: "staff edit" });
    await insertItem(db, {
      recordId: blankFirst,
      homeBranch: "NORTH",
      currentBranch: "NORTH",
      barcode: "2026-loc-1",
      callNumber: "",
      itemType: "BOOK",
      now: now.toISOString(),
      actor: "test",
    });
    await insertItem(db, {
      recordId: blankFirst,
      homeBranch: "NORTH",
      currentBranch: "NORTH",
      barcode: "2026-loc-2",
      callNumber: "BT100 .A1 2018",
      itemType: "BOOK",
      now: now.toISOString(),
      actor: "test",
    });
    await db.run("insert into branches (code, name) values ('NORTH', 'North Branch')");
    const classOnly = await insertRecord(db, marcFromQuickForm({
      title: "Class only title",
      author: "C. Example",
      isbn: "",
      edition: "",
      publisher: "Example Press",
      pubYear: "2019",
      extent: "",
      series: "",
      note: "",
      summary: "",
      subjects: ["Theology"],
      lcClass: "BV",
      lcCutter: "",
      dewey: "",
    }), { now: "2026-11-12T00:00:00.000Z", actor: "test", source: "staff edit" });
    await insertItem(db, {
      recordId: classOnly,
      homeBranch: "NORTH",
      currentBranch: "NORTH",
      barcode: "2026-loc-3",
      callNumber: "",
      itemType: "BOOK",
      now: "2026-11-12T00:00:00.000Z",
      actor: "test",
    });
    await db.run("update items set labelled_at = date_acquired");
    const app = createApp(db, { now: () => now });
    const home = await (await app.request("http://example.org.nz/")).text();
    expect(home).toContain("cover-fallback");
    expect(home).toContain(">BT<");
    expect(home).toContain("BT100 .A1 2018");
    expect(home).toContain(">BV<");
    const results = await (await app.request("http://example.org.nz/?q=Blank")).text();
    expect(results).toContain("BT100 .A1 2018");
    expect(results).toContain(">BT<");
  });

  it("UX-32 / UX-62 suggests borrowers as a listbox", async () => {
    const db = await database();
    await catalogue(db);
    const staff = await session(db, { token: "staff-suggest", email: "staff@example.org.nz", role: "admin" });
    const app = createApp(db, { now: () => now });
    const html = await (await app.request("http://example.org.nz/staff/patrons/suggest?patron=Ada", {
      headers: { cookie: staff.cookie },
    })).text();
    expect(html).toContain("C0001");
    expect(html).toContain('role="listbox"');
    expect(html).toContain('id="patron-results"');
    expect(html).not.toContain("<html");
  });

  it("UX-60 HTMX checkout returns a fragment", async () => {
    const db = await database();
    await catalogue(db);
    const staff = await session(db, { token: "staff-htmx", email: "staff@example.org.nz", role: "admin" });
    const app = createApp(db, { now: () => now });
    const lookup = await app.request("http://example.org.nz/staff/checkout", {
      method: "POST",
      headers: {
        cookie: staff.cookie,
        "content-type": "application/x-www-form-urlencoded",
        "HX-Request": "true",
      },
      body: `csrf=${staff.csrf}&patron=C0001`,
    });
    expect(lookup.status).toBe(200);
    const html = await lookup.text();
    expect(html).toContain('id="desk"');
    expect(html).not.toContain("<html");
    expect(html).not.toContain("<header");
    expect(html).not.toContain('class="pane');
  });

  it("UX-61 returns 422 with an alert for an unknown borrower", async () => {
    const db = await database();
    await catalogue(db);
    const staff = await session(db, { token: "staff-422", email: "staff@example.org.nz", role: "admin" });
    const app = createApp(db, { now: () => now });
    const miss = await app.request("http://example.org.nz/staff/checkout", {
      method: "POST",
      headers: {
        cookie: staff.cookie,
        "content-type": "application/x-www-form-urlencoded",
        "HX-Request": "true",
      },
      body: `csrf=${staff.csrf}&patron=nobody-matches-this`,
    });
    expect(miss.status).toBe(422);
    const html = await miss.text();
    expect(html).toContain('role="alert"');
    expect(html).not.toContain("<html");
  });

  it("OPAC-2 subject headings that differ only by capitals are one filter, named by the commoner form", async () => {
    const db = await database();
    await catalogue(db);
    for (const [index, subject] of ["Christian Life", "Christian Life", "Christian life", "Prayer"].entries()) {
      await insertRecord(db, marcFromQuickForm({
        title: `Example ${index}`, author: "B. Example", isbn: "", edition: "", publisher: "", pubYear: "", extent: "",
        series: "", note: "", summary: "", subjects: [subject], lcClass: "", lcCutter: "", dewey: "",
      }), { now: now.toISOString(), actor: "test", source: "staff edit" });
    }
    const { searchRecords } = await import("../../src/services/search.ts");
    const { facets } = await searchRecords(db, "example", {});
    const subjects = facets.filter((facet) => facet.name === "subject");
    expect(subjects).toContainEqual({ name: "subject", value: "Christian Life", count: 3 });
    expect(subjects.map((facet) => facet.value)).not.toContain("Christian life");
    expect((await searchRecords(db, "example", { subject: "Christian Life" })).total).toBe(3);
  });

  it("UX-63 facets refine and stay in the DOM", async () => {
    const db = await database();
    await catalogue(db);
    const app = createApp(db, { now: () => now });
    const html = await (await app.request("http://example.org.nz/?q=example")).text();
    expect(html).toContain('id="facets"');
    expect(html).toContain('class="facets"');
    expect(html).toContain("href=\"/?q=example");
    expect(html).toMatch(/su=|au=|branch=/);
  });

  it("UX-65 kiosk keyboard uses rows", async () => {
    const db = await database();
    const app = createApp(db, { now: () => now });
    const html = await (await app.request("http://example.org.nz/kiosk")).text();
    expect(html).toContain("keys-row");
    expect(html).toContain("indent-half");
    expect(html).toContain("Point your phone");
    expect(html).not.toContain("Open the app");
  });

  it("UX-64 check-in defaults to main_branch", async () => {
    const db = await database();
    await catalogue(db);
    await db.run("insert into settings (key, value) values ('main_branch', 'NORTH') on conflict(key) do update set value = excluded.value");
    await db.run("insert into branches (code, name) values ('SOUTH', 'South') on conflict(code) do update set name = excluded.name");
    const staff = await session(db, { token: "staff-branch", email: "staff@example.org.nz", role: "admin" });
    const app = createApp(db, { now: () => now });
    const html = await (await app.request("http://example.org.nz/staff/checkin", { headers: { cookie: staff.cookie } })).text();
    expect(html).toMatch(/<option[^>]*value="NORTH"[^>]*selected/);
  });

  it("UX-6 lays out a missing borrower as an error page", async () => {
    const db = await database();
    await catalogue(db);
    const staff = await session(db, { token: "staff-missing", email: "staff@example.org.nz", role: "admin" });
    const app = createApp(db, { now: () => now });
    const missing = await app.request("http://example.org.nz/staff/patrons/999", { headers: { cookie: staff.cookie } });
    expect(missing.status).toBe(404);
    const html = await missing.text();
    expect(html).toContain("Borrower not found");
    expect(html).toContain('lang="en-NZ"');
    expect(html).toContain("Skip to content");
  });

  it("UX-7 flashes after a phone check-out", async () => {
    const db = await database();
    await catalogue(db);
    await db.run("insert into loan_rules (patron_category, item_type, loan_days, renewals, renewal_days, max_loans) values ('*', '*', 21, 2, 21, 20)");
    const patron = await session(db, { token: "patron-flash", email: "ada@example.org.nz", patronId: 1 });
    const app = createApp(db, { now: () => now });
    const checkout = await app.request("http://example.org.nz/app/checkout", {
      method: "POST",
      headers: { cookie: patron.cookie, "content-type": "application/x-www-form-urlencoded" },
      body: `csrf=${patron.csrf}&barcode=2026-0001`,
      redirect: "manual",
    });
    expect(checkout.status).toBe(302);
    expect(checkout.headers.get("set-cookie") ?? "").toContain("flash=");
  });

  it("OPAC-9 home: how to borrow, more newest, live search attrs, author/call links", async () => {
    const db = await database();
    const id = await catalogue(db);
    const app = createApp(db, { now: () => now });
    const home = await (await app.request("http://example.org.nz/")).text();
    expect(home).toContain("How to borrow");
    expect(home).toContain('href="/auth">Sign in</a>');
    expect(home).toContain('href="/?sort=newest"');
    expect(home).toContain("More recently added");
    expect(home).toContain('hx-get="/"');
    expect(home).toContain("og:title");
    expect(home).toContain('rel="icon"');
    expect(home).toContain("browse-aside");
    expect(home).toContain("cover-fallback");
    expect(home).toContain(">BS<");
    expect(home).toContain("BS2095 .H86 2017");
    expect(home).toContain('data-cover="1"');
    expect(home).toContain('src="/covers.js"');
    const patron = await session(db, { token: "patron-opac9", email: "ada@example.org.nz", patronId: 1 });
    const signedInHome = await (await app.request("http://example.org.nz/", { headers: { cookie: patron.cookie } })).text();
    const how = signedInHome.slice(signedInHome.indexOf("how-to-borrow"), signedInHome.indexOf(">Browse<"));
    expect(how).toContain("Scan to borrow");
    expect(how).not.toContain('href="/auth"');
    const results = await (await app.request("http://example.org.nz/?q=Example")).text();
    expect(results).toContain(`href="/?au=${encodeURIComponent("A. Example")}"`);
    expect(results).toContain("cn%3ABS2095");
    const record = await (await app.request(`http://example.org.nz/records/${id}`)).text();
    expect(record).toContain('property="og:type" content="book"');
    expect(record).toContain("citation_title");
  });

  it("SEO-2 serves robots, sitemap and favicon", async () => {
    const db = await database();
    await catalogue(db);
    const app = createApp(db, { now: () => now });
    const robots = await (await app.request("http://example.org.nz/robots.txt")).text();
    expect(robots).toContain("Disallow: /staff");
    expect(robots).toContain("Sitemap:");
    const sitemap = await (await app.request("http://example.org.nz/sitemap.xml")).text();
    expect(sitemap).toContain("/records/1");
    const icon = await app.request("http://example.org.nz/favicon.svg");
    expect(icon.status).toBe(200);
    expect(icon.headers.get("content-type")).toContain("image/svg+xml");
  });

  function memoryBucket(): ObjectBucket & { keys: () => string[] } {
    const stored = new Map<string, { body: Uint8Array; type: string }>();
    return {
      keys: () => [...stored.keys()],
      async put(key, value, options) {
        const bytes = typeof value === "string" ? new TextEncoder().encode(value) : new Uint8Array(value);
        stored.set(key, { body: bytes, type: options?.httpMetadata?.contentType ?? "" });
      },
      async get(key) {
        const hit = stored.get(key);
        if (!hit) return null;
        return {
          arrayBuffer: async () => hit.body.buffer.slice(hit.body.byteOffset, hit.body.byteOffset + hit.body.byteLength) as ArrayBuffer,
          httpMetadata: { contentType: hit.type },
        };
      },
      async delete(key) {
        stored.delete(key);
      },
    };
  }

  it("SEO-6 gives every public page a preview image: covers small, the site image large", async () => {
    const db = await database();
    const id = await catalogue(db);
    const bucket = memoryBucket();
    const app = createApp(db, { now: () => now, bucket });
    const home = await (await app.request("http://example.org.nz/")).text();
    expect(home).toContain('property="og:image" content="http://example.org.nz/social-default.png"');
    expect(home).toContain('property="og:image:width" content="1200"');
    expect(home).toContain('name="twitter:card" content="summary_large_image"');
    let record = await (await app.request(`http://example.org.nz/records/${id}`)).text();
    expect(record).toContain('property="og:image" content="http://example.org.nz/social-default.png"');
    // A cover cached under the record's ISBN counts, not only one stored for the record itself.
    await bucket.put("covers/isbn/9780306406157", Uint8Array.of(255, 216, 255), { httpMetadata: { contentType: "image/jpeg" } });
    record = await (await app.request(`http://example.org.nz/records/${id}`)).text();
    expect(record).toContain(`property="og:image" content="http://example.org.nz/covers/record/${id}"`);
    expect(record).toContain('property="og:image:alt" content="Cover of Example title"');
    expect(record).toContain('name="twitter:card" content="summary"');

    const fallback = await app.request("http://example.org.nz/social-image", { redirect: "manual" });
    expect(fallback.status).toBe(302);
    expect(fallback.headers.get("location")).toBe("/social-default.png");

    const staff = await session(db, { token: "staff-seo6", email: "staff@example.org.nz", role: "staff" });
    const settings = await (await app.request("http://example.org.nz/staff/settings", { headers: { cookie: staff.cookie } })).text();
    expect(settings).toContain('action="/staff/settings/social-image"');
    const rejected = new FormData();
    rejected.set("csrf", staff.csrf);
    rejected.set("image", new File([Uint8Array.of(1, 2, 3)], "preview.webp", { type: "image/webp" }));
    const bad = await app.request("http://example.org.nz/staff/settings/social-image", { method: "POST", headers: { cookie: staff.cookie }, body: rejected });
    expect(bad.status).toBe(400);
    const form = new FormData();
    form.set("csrf", staff.csrf);
    form.set("image", new File([Uint8Array.of(137, 80, 78, 71)], "preview.png", { type: "image/png" }));
    const upload = await app.request("http://example.org.nz/staff/settings/social-image", { method: "POST", headers: { cookie: staff.cookie }, body: form, redirect: "manual" });
    expect(upload.status).toBe(302);
    const served = await app.request("http://example.org.nz/social-image");
    expect(served.status).toBe(200);
    expect(served.headers.get("content-type")).toBe("image/png");
    const uploadedHome = await (await app.request("http://example.org.nz/")).text();
    expect(uploadedHome).toContain('property="og:image" content="http://example.org.nz/social-image"');

    const remove = new FormData();
    remove.set("csrf", staff.csrf);
    remove.set("remove", "1");
    await app.request("http://example.org.nz/staff/settings/social-image", { method: "POST", headers: { cookie: staff.cookie }, body: remove, redirect: "manual" });
    expect(bucket.keys()).not.toContain("site/social-image");
  });

  it("SEO-7 titles the home page with the library name and describes the catalogue", async () => {
    const db = await database();
    await catalogue(db);
    await db.run("insert into settings (key, value) values ('library_name', 'Example Library') on conflict(key) do update set value = excluded.value");
    await db.run("insert into settings (key, value) values ('library_short_name', 'Example') on conflict(key) do update set value = excluded.value");
    const app = createApp(db, { now: () => now });
    let home = await (await app.request("http://example.org.nz/")).text();
    expect(home).toContain("<title>Example Library catalogue</title>");
    expect(home).toContain('property="og:title" content="Example Library catalogue"');
    expect(home).toContain('name="description" content="Search 1 title in the Example Library catalogue');
    await db.run("insert into settings (key, value) values ('site_description', 'A small theological library in Wellington.')");
    home = await (await app.request("http://example.org.nz/")).text();
    expect(home).toContain('name="description" content="A small theological library in Wellington."');
    const results = await (await app.request("http://example.org.nz/?q=Example")).text();
    expect(results).toContain("<title>Catalogue — Example</title>");
  });

  it("OPAC-11 shows the welcome from Settings on the home page only, with a way to join, and nothing when blank", async () => {
    const db = await database();
    await catalogue(db);
    const app = createApp(db, { now: () => now });
    expect(await (await app.request("http://example.org.nz/")).text()).not.toContain("home-welcome");
    await db.run("insert into settings (key, value) values ('home_welcome', ?)", ["Everyone is welcome.\r\n\r\nMembership is <b>free</b>."]);
    const home = await (await app.request("http://example.org.nz/")).text();
    expect(home).toContain("<p>Everyone is welcome.</p><p>Membership is &lt;b&gt;free&lt;/b&gt;.</p>");
    expect(home).toContain('<a href="/register">Join the library</a>');
    expect(await (await app.request("http://example.org.nz/?q=example")).text()).not.toContain("home-welcome");
  });

  it("KOHA-8 answers old Koha filter links as gone without a query, and OPAC-10 keeps the home page to a few queries", async () => {
    const db = await database();
    await catalogue(db);
    await db.run("update items set labelled_at = ?", [now.toISOString()]);
    const queries: string[] = [];
    const counted: typeof db = {
      ...db,
      get: (sql, params) => (queries.push(sql), db.get(sql, params)),
      all: (sql, params) => (queries.push(sql), db.all(sql, params)),
      run: (sql, params) => (queries.push(sql), db.run(sql, params)),
    };
    const app = createApp(counted, { now: () => now });
    for (const path of ["/cgi-bin/koha/opac-search.pl?q=ccl%3Dsu%3ABible&limit=au:Smith", "/?q=ccl%3Dsu+Bible"]) {
      const gone = await app.request(`http://example.org.nz${path}`, { redirect: "manual" });
      expect(gone.status).toBe(410);
      expect(await gone.text()).toContain('href="/"');
    }
    expect(queries).toEqual([]);
    await app.request("http://example.org.nz/"); // fills the six-hourly counts
    queries.length = 0;
    const home = await (await app.request("http://example.org.nz/")).text();
    expect(home).toContain("Recently added");
    expect(home).toContain("Example title");
    expect(queries.length).toBeLessThan(30);
    expect(queries.filter((sql) => /count\(|json_each/.test(sql))).toEqual([]);
  });

  it("OPAC-12 a search with no match tries other spellings, then some of the words, then offers to ask the library", async () => {
    const db = await database();
    await catalogue(db);
    await db.run("insert into settings (key, value) values ('contact_email', 'library@example.org.nz') on conflict(key) do update set value = excluded.value");
    const app = createApp(db, { now: () => now });
    const page = async (q: string) => (await app.request(`http://example.org.nz/?q=${encodeURIComponent(q)}`, { headers: { "user-agent": "Mozilla/5.0 (Macintosh) Safari/605.1.15", "sec-fetch-site": "same-origin" } })).text();
    const spelling = await page("exmaple");
    expect(spelling).toContain('Showing results for <a href="/?q=example">example</a>');
    expect(spelling).toContain("Example title");
    const some = await page("example zebra");
    expect(some).toContain("Showing books that match some of them");
    expect(some).toContain("Example title");
    expect(await page("examples")).toContain("Example title");
    const none = await page("zebra");
    expect(none).toContain("No records matched.");
    expect(none).toContain('<a href="mailto:library@example.org.nz">Ask the library</a>');
    const zero = await db.all<{ label: string }>("select label from usage_days where kind = 'zero' order by label");
    expect(zero.map((row) => row.label)).toEqual(["example zebra", "exmaple", "zebra"]);
  });

  it("SEO-3 keeps crawlers out of staging and off the search link graph", async () => {
    const db = await database();
    await catalogue(db);
    const app = createApp(db, { now: () => now });
    const staging = await (await app.request("https://library-staging.example.workers.dev/robots.txt")).text();
    expect(staging).toBe("User-agent: *\nDisallow: /\n");
    const robots = await (await app.request("http://example.org.nz/robots.txt")).text();
    expect(robots).toContain("Disallow: /*?");
    expect(robots).toContain("Allow: /records/");
    const browser = { "user-agent": "Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 Safari/605.1.15", "sec-fetch-site": "same-origin" };
    const filtered = await (await app.request("http://example.org.nz/?q=example", { headers: browser })).text();
    expect(filtered).toContain('content="noindex,nofollow"');
    expect(filtered).toMatch(/rel="nofollow"/);
    await app.request("http://example.org.nz/?q=crawled", { headers: { "user-agent": "Mozilla/5.0 (compatible; GPTBot/1.2)" } });
    await app.request("http://example.org.nz/?q=example", { headers: browser });
    const logged = await db.all<{ label: string }>("select label from usage_days");
    expect(logged.map((row) => row.label)).not.toContain("crawled");
    expect(logged.map((row) => row.label)).toContain("example");
  });

  it("OPAC-13 a narrowed search opened from outside the site asks first, without searching", async () => {
    const db = await database();
    await catalogue(db);
    const second = await insertRecord(db, marcFromQuickForm({
      title: "Another example", author: "B. Example", isbn: "", edition: "", publisher: "Example Press", pubYear: "1998", extent: "",
      series: "", note: "", summary: "", subjects: ["Theology"], lcClass: "BT10", lcCutter: ".E9", dewey: "",
    }), { now: now.toISOString(), actor: "test", source: "staff edit" });
    expect(second).toBeGreaterThan(0);
    const queries: string[] = [];
    const app = createApp({ ...db, all: (sql, params) => { queries.push(sql); return db.all(sql, params); } }, { now: () => now });
    const agent = { "user-agent": "Mozilla/5.0 (Macintosh) Chrome/145.0.0.0 Safari/537.36" };
    const get = async (path: string, headers: Record<string, string> = {}) => (await app.request(`http://example.org.nz${path}`, { headers: { ...agent, ...headers } })).text();
    const deep = "/?q=example&su=Theology&decade=201";
    for (const headers of [{} as Record<string, string>, { "sec-fetch-site": "none" }, { "sec-fetch-site": "cross-site" }]) {
      const asked = await get(deep, headers);
      expect(asked).toContain("Show the books");
      expect(asked).toContain('name="su" value="Theology"');
      expect(asked).not.toContain("Example title");
    }
    expect(queries.filter((sql) => /records/.test(sql))).toEqual([]);
    expect(await db.all("select * from usage_days")).toEqual([]);
    expect(await get(deep, { "sec-fetch-site": "same-origin" })).toContain("Example title");
    expect(await get(`${deep}&show=1`)).toContain("Example title");
    const patron = await session(db, { token: "patron-deep", email: "ada@example.org.nz", patronId: 1 });
    expect(await get(deep, { cookie: patron.cookie })).toContain("Example title");
    // A plain search still opens from a bookmark or another site, with its filters one press away.
    const plain = await get("/?q=example");
    expect(plain).toContain("Example title");
    expect(plain).toContain("Show filters");
    expect(plain).not.toContain("facet-groups");
    const shown = await get("/?q=example&show=1");
    expect(shown).toContain("facet-groups");
    expect(shown).not.toContain("Show filters");
  });

  it("OPAC-10 KOHA-4 the home page and old record links read through indexes, not whole tables", async () => {
    const db = await database();
    const id = await catalogue(db);
    // Two copies of one title show once.
    await insertItem(db, { recordId: id, homeBranch: "NORTH", currentBranch: "NORTH", barcode: "2026-0002", callNumber: "BS2095 .H86 2017", itemType: "BOOK", now: now.toISOString(), actor: "test" });
    await db.run("update items set labelled_at = date_acquired");
    const { recentlyAdded } = await import("../../src/services/search.ts");
    let sql = "";
    const hits = await recentlyAdded({ ...db, all: (text, params) => { sql = text; return db.all(text, params); } });
    expect(hits.map((hit) => hit.id)).toEqual([id]);
    const plan = async (query: string) => (await db.all<{ detail: string }>(`explain query plan ${query}`, [1])).map((row) => row.detail).join("\n");
    expect(await plan(sql)).toContain("items_newest_labelled");
    expect(await plan("select id from records where koha_biblionumber = ?")).toContain("records_koha_biblionumber");
  });

  it("OPAC-14 the bookshelf shows a book among its neighbours by call number and carries on along the shelf", async () => {
    const db = await database();
    const add = async (title: string, callNumbers: string[]) => {
      const recordId = await insertRecord(db, marcFromQuickForm({
        title, author: "", isbn: "", edition: "", publisher: "", pubYear: "", extent: "", series: "", note: "", summary: "", subjects: [], lcClass: "", lcCutter: "", dewey: "",
      }), { now: now.toISOString(), actor: "test", source: "staff edit" });
      for (const [index, callNumber] of callNumbers.entries()) {
        await insertItem(db, { recordId, homeBranch: "NORTH", currentBranch: "NORTH", barcode: `S-${recordId}-${index}`, callNumber, itemType: "BOOK", now: now.toISOString(), actor: "test" });
      }
      return recordId;
    };
    // Added out of order: BX100 to BX129, then a title with three copies, one lost, one withdrawn and one unclassified.
    const ids = new Map<number, number>();
    for (let n = 29; n >= 0; n -= 1) ids.set(n, await add(`Shelf book ${n}`, [`BX${100 + n} .A1`]));
    const copies = await add("Three copies", ["BX114.5 .A1", "BX114.5 .A1", "BX114.5 .A1"]);
    const lost = await add("Lost book", ["BX114.6 .A1"]);
    const withdrawn = await add("Withdrawn book", ["BX114.7 .A1"]);
    const unclassified = await add("No call number", [""]);
    await db.run("update items set lost = 1 where record_id = ?", [lost]);
    await db.run("update items set withdrawn = 1 where record_id = ?", [withdrawn]);

    const app = createApp(db, { now: () => now });
    const get = (path: string, headers: Record<string, string> = { "x-shelf": "1" }) => app.request(`http://example.org.nz${path}`, { headers, redirect: "manual" });
    const shown = (html: string) => [...html.matchAll(/data-record="(\d+)"/g)].map((match) => Number(match[1]));
    const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, index) => ids.get(from + index)!);

    const middle = ids.get(15)!;
    const first = await (await get(`/records/${middle}/shelf`)).text();
    expect(shown(first)).toEqual([...range(6, 14), copies, ...range(15, 25)]);
    expect(first).toMatch(new RegExp(`data-record="${middle}" class="current" aria-current="true"`));
    expect(first).not.toContain(`href="/records/${middle}"`);
    const before = /data-before="(\d+)"/.exec(first)![1]!;
    const after = /data-after="(\d+)"/.exec(first)![1]!;

    const right = await (await get(`/records/${middle}/shelf?after=${after}`)).text();
    expect(shown(right)).toEqual(range(26, 29));
    expect(right).not.toContain("data-after");
    const left = await (await get(`/records/${middle}/shelf?before=${before}`)).text();
    expect(shown(left)).toEqual(range(0, 5));
    expect(left).not.toContain("data-before");

    // A lost book still shows where it would stand; an unclassified one has no shelf.
    expect(shown(await (await get(`/records/${lost}/shelf`)).text())).toEqual([...range(6, 14), copies, lost, ...range(15, 24)]);
    expect((await get(`/records/${unclassified}/shelf`)).status).toBe(204);
    expect((await get(`/records/${middle}/shelf?after=x`)).status).toBe(400);
    expect(await (await get(`/records/${middle}`, {})).text()).toContain(`data-shelf="/records/${middle}/shelf"`);
    expect(await (await get(`/records/${unclassified}`, {})).text()).not.toContain("data-shelf");
  });

  it("OPAC-7 the cover slot is a block, so a record page cover is drawn at full size", () => {
    const css = readFileSync(fileURLToPath(new URL("../../public/site.css", import.meta.url)), "utf8");
    expect(/^\.cover-slot \{[^}]*\}/m.exec(css)?.[0]).toContain("display: block;");
  });

  it("OPAC-14 gives crawlers no new links, and reads the shelf through an index", async () => {
    const db = await database();
    const id = await catalogue(db);
    const queries: string[] = [];
    const app = createApp({ ...db, all: (sql, params) => { queries.push(sql); return db.all(sql, params); } }, { now: () => now });
    const page = await (await app.request(`http://example.org.nz/records/${id}`)).text();
    expect(page).not.toMatch(/href="[^"]*\/shelf["?]/);
    queries.length = 0;
    const opened = await app.request(`http://example.org.nz/records/${id}/shelf`, { redirect: "manual" });
    expect(opened.headers.get("location")).toBe(`/records/${id}`);
    expect(queries.filter((sql) => /items|records/.test(sql))).toEqual([]);
    expect(await (await app.request("http://example.org.nz/robots.txt")).text()).toContain("Disallow: /records/*/shelf");

    const visits = await db.all("select * from usage_days");
    await app.request(`http://example.org.nz/records/${id}/shelf`, { headers: { "x-shelf": "1" } });
    expect(await db.all("select * from usage_days")).toEqual(visits);
    const runs = queries.filter((sql) => /call_number_sort, id\)/.test(sql));
    expect(runs).toHaveLength(2);
    for (const sql of runs) {
      const plan = (await db.all<{ detail: string }>(`explain query plan ${sql}`, ["BX", 1])).map((row) => row.detail).join("\n");
      expect(plan).toMatch(/SEARCH items USING COVERING INDEX items_shelf/);
      expect(plan).not.toContain("TEMP B-TREE");
    }
  });

  it("OPAC-9 reuses cached browse counts instead of scanning items on every home page", async () => {
    const db = await database();
    await catalogue(db);
    const app = createApp(db, { now: () => now });
    await app.request("http://example.org.nz/");
    const first = await db.get<{ value: string }>("select value from settings where key = 'cache:browse_counts'");
    expect(first?.value).toContain('"at":"2026-11-11');
    await db.run("update settings set value = ? where key = 'cache:browse_counts'", [JSON.stringify({ at: now.toISOString(), titles: 1, classes: { Z: 99 }, b: {} })]);
    const home = await (await app.request("http://example.org.nz/")).text();
    expect(home).toContain("99");
  });

  it("ACCT-6 stores no session for anonymous browsing, yet anonymous forms still pass CSRF and sign-in persists", async () => {
    const db = await database();
    await catalogue(db);
    const app = createApp(db, { now: () => now });
    const home = await app.request("http://example.org.nz/");
    const cookie = (home.headers.get("set-cookie") ?? "").split(";")[0]!;
    expect(cookie).toMatch(/^session=/);
    expect(await db.get("select count(*) as n from sessions")).toEqual({ n: 0 });
    const page = await (await app.request("http://localhost/auth", { headers: { cookie } })).text();
    const csrf = /name="csrf" value="([^"]+)"/.exec(page)?.[1] ?? "";
    expect(csrf).not.toBe("");
    expect(await db.get("select count(*) as n from sessions")).toEqual({ n: 0 });
    const sent = await app.request("http://localhost/auth/email", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: `csrf=${csrf}&email=reader%40example.org.nz`,
    });
    expect(sent.status).toBe(200);
    const link = /href="(\/auth\/link\/[^"?]+)/.exec(await sent.text())?.[1] ?? "";
    expect(link).not.toBe("");
    await app.request(`http://localhost${link}`, { headers: { cookie }, redirect: "manual" });
    expect(await db.get("select email from sessions")).toEqual({ email: "reader@example.org.nz" });
  });

  it("ACCT-7 sign-in moves the session to a fresh cookie so a planted one cannot be reused", async () => {
    const db = await database();
    await catalogue(db);
    const app = createApp(db, { now: () => now });
    const planted = "session=planted-token-chosen-by-someone-else";
    const page = await (await app.request("http://localhost/auth", { headers: { cookie: planted } })).text();
    const csrf = /name="csrf" value="([^"]+)"/.exec(page)?.[1] ?? "";
    const sent = await app.request("http://localhost/auth/email", {
      method: "POST",
      headers: { cookie: planted, "content-type": "application/x-www-form-urlencoded" },
      body: `csrf=${csrf}&email=reader%40example.org.nz`,
    });
    const link = /href="(\/auth\/link\/[^"?]+)/.exec(await sent.text())?.[1] ?? "";
    const signedIn = await app.request(`http://localhost${link}`, { headers: { cookie: planted }, redirect: "manual" });
    const fresh = (signedIn.headers.get("set-cookie") ?? "").split(";")[0]!;
    expect(fresh).toMatch(/^session=/);
    expect(fresh).not.toBe(planted);
    expect(await db.get("select email from sessions")).toEqual({ email: "reader@example.org.nz" });
    const reused = await app.request("http://localhost/account", { headers: { cookie: planted }, redirect: "manual" });
    expect(reused.headers.get("location")).toBe("/auth");
  });

  it("SEO-4 treats a missing user agent as a bot only when asked", async () => {
    const { isLikelyBot } = await import("../../src/app.tsx");
    expect(isLikelyBot(undefined)).toBe(false);
    expect(isLikelyBot(undefined, true)).toBe(true);
    expect(isLikelyBot("  ", true)).toBe(true);
    expect(isLikelyBot("Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 Safari/605.1.15", true)).toBe(false);
  });

  it("PRIV-1 serves a public privacy page that follows settings and is linked from every page", async () => {
    const db = await database();
    await catalogue(db);
    const app = createApp(db, { now: () => now });
    const page = await app.request("http://example.org.nz/privacy");
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain("Privacy Act 2020");
    expect(html).toContain("until you ask us to remove it");
    expect(html).not.toContain("noindex");
    await db.run("insert into settings (key, value) values ('retention_years', '7'), ('contact_email', 'desk@example.org.nz') on conflict(key) do update set value = excluded.value");
    const set = await (await app.request("http://example.org.nz/privacy")).text();
    expect(set).toContain("7 years after they are returned");
    expect(set).toContain('href="mailto:desk@example.org.nz"');
    const home = await (await app.request("http://example.org.nz/")).text();
    expect(home).toContain('href="/privacy"');
    const robots = await (await app.request("http://example.org.nz/robots.txt")).text();
    expect(robots).toContain("Allow: /privacy");
  });

  it("SEC-1 dev sign-in is only offered on loopback hosts and never when the Worker disallows it", async () => {
    const db = await database();
    await catalogue(db);
    const app = createApp(db, { now: () => now });
    for (const url of [
      "https://new-library.example.org.nz/auth?dev=1",
      "https://new-library.example.org.nz/auth?key=dev",
      "https://new-library.example.org.nz/auth?x=localhost",
      "https://localhost.attacker.example/auth",
    ]) {
      expect(await (await app.request(url)).text()).not.toContain("/auth/dev");
    }
    const forwarded = await app.request("https://new-library.example.org.nz/auth", { headers: { "x-forwarded-host": "localhost" } });
    expect(await forwarded.text()).not.toContain("/auth/dev");
    expect((await app.request("https://new-library.example.org.nz/auth/dev?dev=1")).status).toBe(404);
    expect(await (await app.request("http://localhost/auth")).text()).toContain("/auth/dev");
    const deployed = createApp(db, { now: () => now, allowDevSignIn: false });
    expect((await deployed.request("http://localhost/auth/dev")).status).toBe(404);
  });

  it("MAIL-1 emails sign-in links only to known borrowers and staff, at most every two minutes, and hides the form without mail", async () => {
    const db = await database();
    await catalogue(db);
    const bare = createApp(db, { now: () => now, allowDevSignIn: false });
    const noMail = await (await bare.request("https://new-library.example.org.nz/auth")).text();
    expect(noMail).not.toContain('action="/auth/email"');
    const sent: { to: string; subject: string; text: string; replyTo?: string }[] = [];
    const app = createApp(db, {
      now: () => now,
      allowDevSignIn: false,
      mail: async (message) => {
        sent.push(message);
        return { ok: true };
      },
    });
    const page = await app.request("https://new-library.example.org.nz/auth");
    const html = await page.text();
    expect(html).toContain('action="/auth/email"');
    const cookie = (page.headers.get("set-cookie") ?? "").split(";")[0]!;
    const csrf = /name="csrf" value="([^"]+)"/.exec(html)?.[1] ?? "";
    const ask = (email: string) =>
      app.request("https://new-library.example.org.nz/auth/email", {
        method: "POST",
        headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
        body: `csrf=${csrf}&email=${encodeURIComponent(email)}&next=%2Faccount`,
      });
    const patron = await db.get<{ email: string }>("select email from patrons where email != '' and anonymised_at is null limit 1");
    expect(patron?.email).toBeTruthy();
    const first = await ask(patron!.email.toUpperCase());
    expect(await first.text()).toContain("If that address belongs to a borrower");
    expect(sent).toHaveLength(1);
    expect(sent[0]!.to).toBe(patron!.email.toLowerCase());
    const link = /https:\/\/new-library\.example\.org\.nz\/auth\/link\/[A-Za-z0-9_-]+\?next=%2Faccount/.exec(sent[0]!.text)?.[0];
    expect(link).toBeTruthy();
    await ask(patron!.email);
    expect(sent).toHaveLength(1);
    const stranger = await ask("stranger@example.com");
    expect(await stranger.text()).toContain("If that address belongs to a borrower");
    expect(sent).toHaveLength(1);
    expect(await db.get("select count(*) as n from login_tokens where email = 'stranger@example.com'")).toEqual({ n: 0 });
    const signedIn = await app.request(link!, { headers: { cookie }, redirect: "manual" });
    expect(signedIn.headers.get("location")).toBe("/account");
  });

  it("NOTE-3 the nightly notices job sends nothing until staff switch notices on", async () => {
    const db = await database();
    await catalogue(db);
    const { runNotices } = await import("../../src/jobs/notices.ts");
    let calls = 0;
    const send = async () => {
      calls += 1;
      return { ok: true };
    };
    expect(await runNotices(db, now, send)).toEqual({ sent: 0, failed: 0, skipped: "disabled" });
    expect(calls).toBe(0);
    await db.run("insert into settings (key, value) values ('notices_enabled', '1') on conflict(key) do update set value = excluded.value");
    const enabled = await runNotices(db, now, send);
    expect(enabled.skipped).toBeUndefined();
  });

  it("OVD-3 the overdues report shows borrowers and titles, and Mark lost returns to the report", async () => {
    const db = await database();
    await catalogue(db);
    const staff = await session(db, { token: "staff-overdues", email: "staff@example.org.nz", role: "admin" });
    const item = await db.get<{ id: number; barcode: string }>("select id, barcode from items order by id limit 1");
    const patron = await db.get<{ id: number }>("select id from patrons order by id limit 1");
    await db.run("update loans set returned_at = ? where item_id = ? and returned_at is null", [now.toISOString(), item!.id]);
    await db.run(
      "insert into loans (item_id, patron_id, checked_out_at, due_at, channel) values (?, ?, '2024-01-01T00:00:00.000Z', '2024-02-01T00:00:00.000Z', 'desk')",
      [item!.id, patron!.id],
    );
    const app = createApp(db, { now: () => now });
    const html = await (await app.request("http://example.org.nz/staff/reports/overdues", { headers: { cookie: staff.cookie } })).text();
    expect(html).toContain("More than a year overdue");
    expect(html).toContain(`href="/staff/patrons/${patron!.id}"`);
    expect(html).toContain("Mark lost");
    const csv = await app.request("http://example.org.nz/staff/reports/overdues?format=csv", { headers: { cookie: staff.cookie } });
    expect(csv.headers.get("content-disposition")).toContain("overdues-");
    const marked = await app.request("http://example.org.nz/staff/items/lost", {
      method: "POST",
      headers: { cookie: staff.cookie, "content-type": "application/x-www-form-urlencoded" },
      body: `csrf=${staff.csrf}&barcode=${encodeURIComponent(item!.barcode)}&lost=1&back=%2Fstaff%2Freports%2Foverdues`,
      redirect: "manual",
    });
    expect(marked.headers.get("location")).toBe("/staff/reports/overdues");
    expect(await db.get("select count(*) as n from loans where item_id = ? and returned_at is null", [item!.id])).toEqual({ n: 0 });
  });

  it("SET-1 on/off settings are checkboxes, and unticking saves them off", async () => {
    const db = await database();
    await catalogue(db);
    const staff = await session(db, { token: "staff-settings", email: "staff@example.org.nz", role: "admin" });
    const app = createApp(db, { now: () => now });
    const html = await (await app.request("http://example.org.nz/staff/settings", { headers: { cookie: staff.cookie } })).text();
    expect(html).toMatch(/type="checkbox" name="notices_enabled" value="1"/);
    const save = (body: string) =>
      app.request("http://example.org.nz/staff/settings", {
        method: "POST",
        headers: { cookie: staff.cookie, "content-type": "application/x-www-form-urlencoded" },
        body: `csrf=${staff.csrf}&settings_form=1${body}`,
        redirect: "manual",
      });
    await save("&notices_enabled=1&library_name=Test%20Library");
    expect(await db.get("select value from settings where key = 'notices_enabled'")).toEqual({ value: "1" });
    await save("&library_name=Test%20Library");
    expect(await db.get("select value from settings where key = 'notices_enabled'")).toEqual({ value: "" });
    expect(await db.get("select value from settings where key = 'library_name'")).toEqual({ value: "Test Library" });
  });

  it("ACCT-6 nightly purge removes expired sessions in chunks", async () => {
    const db = await database();
    for (let i = 0; i < 5; i++) {
      await db.run("insert into sessions (id_hash, email, csrf_token, expires_at, created_at) values (?, '', 'x', ?, ?)", [`old${i}`, "2026-11-01T00:00:00.000Z", "2026-11-01T00:00:00.000Z"]);
    }
    await db.run("insert into sessions (id_hash, email, csrf_token, expires_at, created_at) values ('live', '', 'x', '2027-01-01T00:00:00.000Z', ?)", [now.toISOString()]);
    const { purgeExpiredSessions } = await import("../../src/index.ts");
    expect(await purgeExpiredSessions(db, now, 2, 10)).toBe(5);
    expect(await db.all("select id_hash from sessions")).toEqual([{ id_hash: "live" }]);
  });

  it("UX-113 staff on public pages get a Staff band link without the staff shell", async () => {
    const db = await database();
    await catalogue(db);
    const staff = await session(db, { token: "staff-nav", email: "staff@example.org.nz", role: "admin" });
    const app = createApp(db, { now: () => now });
    const html = await (await app.request("http://example.org.nz/", { headers: { cookie: staff.cookie } })).text();
    const band = html.slice(html.indexOf('<header class="band">'), html.indexOf("</header>"));
    expect(band).toContain("Search");
    expect(band).toContain('href="/staff">Staff</a>');
    expect(band).not.toContain('href="/auth"');
    expect(html).not.toContain('class="staff-shell"');
  });

  it("UX-110 / CAT-16 clean-up finds duplicated subtitles, not title case; staff header links to Catalogue", async () => {
    const db = await database();
    await catalogue(db);
    const marc = JSON.stringify({
      leader: "00000nam a2200000 i 4500",
      fields: [
        {
          "245": {
            ind1: "1",
            ind2: "0",
            subfields: [
              { a: "The Legacy of Guilt: A Life of Thomas Kendall : " },
              { b: "a life of Thomas Kendall" },
            ],
          },
        },
      ],
    });
    await db.run("update records set title = ?, marc = ? where id = 1", [
      "The Legacy of Guilt: A Life of Thomas Kendall: a life of Thomas Kendall",
      marc,
    ]);
    await db.run(
      "insert into authorities (type, heading, heading_norm, marc) values ('personal', 'Chesterton, G.K', 'chesterton g k', '{}'), ('personal', 'Chesterton, Gilbert K', 'chesterton gilbert k', '{}')",
    );
    const staff = await session(db, { token: "staff-cleanup", email: "staff@example.org.nz", role: "admin" });
    const app = createApp(db, { now: () => now });
    const html = await (await app.request("http://example.org.nz/staff/cleanup", { headers: { cookie: staff.cookie } })).text();
    expect(html).toContain("cleanup-queue");
    expect(html).toContain("Will become:");
    expect(html).toContain("The Legacy of Guilt: a life of Thomas Kendall");
    expect(html).not.toContain("Suggested: Saint Francis");
    expect(html).toContain(">Titles<");
    expect(html).toContain(">Authors<");
    expect(html).toContain("Merge into #");
    expect(html).toContain('href="/">Catalogue</a>');
  });

  it("PWA-8 shows a visible phone borrowing toggle on the patron page", async () => {
    const db = await database();
    await catalogue(db);
    const staff = await session(db, { token: "staff-phone", email: "staff@example.org.nz", role: "admin" });
    const app = createApp(db, { now: () => now });
    const html = await (await app.request("http://example.org.nz/staff/patrons/1", { headers: { cookie: staff.cookie } })).text();
    expect(html).toContain("May check out and return with own phone");
    expect(html).toContain("phone-circ-toggle");
    expect(html).toContain('hx-post="/staff/patrons/1/phone-circ"');
    expect(html).not.toContain(">Update</");
    expect(html).not.toContain("<summary>Details</summary>");
  });

  it("UX-98 reports use labelled tables and UX-99 sticky MARC save", async () => {
    const db = await database();
    await catalogue(db);
    const staff = await session(db, { token: "staff-polish", email: "staff@example.org.nz", role: "admin" });
    const app = createApp(db, { now: () => now });
    const reports = await (await app.request("http://example.org.nz/staff/reports", { headers: { cookie: staff.cookie } })).text();
    expect(reports).toContain("reports-table");
    expect(reports).toContain("Download CSV");
    expect(reports).toContain(">Book<");
    expect(reports).toContain(">Total<");
    expect(reports).not.toContain("Download counts");
    const editor = await (await app.request("http://example.org.nz/staff/records/1", { headers: { cookie: staff.cookie } })).text();
    expect(editor).toContain("sticky-actions");
    expect(editor).toContain("data-unsaved");
    expect(editor).toContain("data-cover-auto");
    expect(editor).toContain("copies-table");
    expect(editor).toContain("+ Add a copy");
    expect(editor).toContain('type="checkbox" name="notForLoan"');
    expect(editor).not.toContain("Upload cover");
    await db.run("update items set call_number = '' where barcode = '2026-0001'");
    const callNumbers = await (await app.request("http://example.org.nz/staff/call-numbers", { headers: { cookie: staff.cookie } })).text();
    expect(callNumbers).toContain("call-number-worklist");
    expect(callNumbers).toContain("2026-0001");
    const checkout = await (await app.request("http://example.org.nz/staff/checkout", { headers: { cookie: staff.cookie } })).text();
    expect(checkout).toContain("desk-scan-sheet");
    expect(checkout).toContain("data-desk-scan");
  });

  it("newest sort prefers date_acquired", async () => {
    const db = await database();
    const older = await insertRecord(db, marcFromQuickForm({
      title: "Older acquisition",
      author: "Zed",
      isbn: "",
      edition: "",
      publisher: "",
      pubYear: "2000",
      extent: "",
      series: "",
      note: "",
      summary: "",
      subjects: [],
      lcClass: "BS",
      lcCutter: ".A1",
      dewey: "",
    }), { now: now.toISOString(), actor: "test", source: "staff edit" });
    const newer = await insertRecord(db, marcFromQuickForm({
      title: "Newer acquisition",
      author: "Zed",
      isbn: "",
      edition: "",
      publisher: "",
      pubYear: "2001",
      extent: "",
      series: "",
      note: "",
      summary: "",
      subjects: [],
      lcClass: "BS",
      lcCutter: ".A2",
      dewey: "",
    }), { now: now.toISOString(), actor: "test", source: "staff edit" });
    await insertItem(db, {
      recordId: older,
      homeBranch: "NORTH",
      currentBranch: "NORTH",
      barcode: "OLD-1",
      callNumber: "BS .A1",
      itemType: "BOOK",
      now: now.toISOString(),
      actor: "test",
    });
    await insertItem(db, {
      recordId: newer,
      homeBranch: "NORTH",
      currentBranch: "NORTH",
      barcode: "NEW-1",
      callNumber: "BS .A2",
      itemType: "BOOK",
      now: now.toISOString(),
      actor: "test",
    });
    await db.run("update items set date_acquired = ? where barcode = ?", ["2010-01-01", "OLD-1"]);
    await db.run("update items set date_acquired = ? where barcode = ?", ["2024-06-01", "NEW-1"]);
    await db.run("update items set labelled_at = date_acquired");
    await db.run("insert into branches (code, name) values ('NORTH', 'North Branch')");
    const app = createApp(db, { now: () => now });
    const html = await (await app.request("http://example.org.nz/?sort=newest")).text();
    const newerAt = html.indexOf("Newer acquisition");
    const olderAt = html.indexOf("Older acquisition");
    expect(newerAt).toBeGreaterThan(-1);
    expect(olderAt).toBeGreaterThan(-1);
    expect(newerAt).toBeLessThan(olderAt);
  });

  it("OPAC-7 staff needs-a-cover queue suggests Google Books and Open Library covers and accepts either", async () => {
    const db = await database();
    const recordId = await insertRecord(db, marcFromQuickForm({
      title: "Archaeology and the old testament world",
      author: "Gray, John",
      isbn: "",
      edition: "",
      publisher: "Example Press",
      pubYear: "1962",
      extent: "",
      series: "",
      note: "",
      summary: "",
      subjects: ["Bible"],
      lcClass: "BS",
      lcCutter: "621",
      dewey: "",
    }), { now: now.toISOString(), actor: "test", source: "staff edit" });
    await insertItem(db, {
      recordId,
      homeBranch: "NORTH",
      currentBranch: "NORTH",
      barcode: "2026-cover-1",
      callNumber: "BS621",
      itemType: "BOOK",
      now: now.toISOString(),
      actor: "test",
    });
    const stored = new Map<string, { body: Uint8Array; type: string }>();
    const bucket = {
      async put(key: string, value: string | ArrayBuffer | Uint8Array, putOptions?: { httpMetadata?: { contentType?: string } }) {
        const bytes = typeof value === "string" ? new TextEncoder().encode(value) : new Uint8Array(value);
        stored.set(key, { body: bytes, type: putOptions?.httpMetadata?.contentType ?? "" });
      },
      async get(key: string) {
        const hit = stored.get(key);
        if (!hit) return null;
        return {
          arrayBuffer: async () => hit.body.buffer.slice(hit.body.byteOffset, hit.body.byteOffset + hit.body.byteLength) as ArrayBuffer,
          httpMetadata: { contentType: hit.type },
        };
      },
      async delete(key: string) {
        stored.delete(key);
      },
    };
    const jpeg = Uint8Array.of(0xff, 0xd8, 0xff);
    const png = Uint8Array.of(0x89, 0x50, 0x4e, 0x47);
    const staff = await session(db, { token: "staff-cover", email: "staff@example.org.nz", role: "admin" });
    const app = createApp(db, {
      now: () => now,
      bucket,
      fetch: async (input) => {
        const url = String(input);
        if (url.includes("openlibrary.org/search.json")) {
          return Response.json({
            docs: [{ title: "Archaeology and the Old Testament world", author_name: ["John Gray"], cover_i: 6638730 }],
          });
        }
        if (url.includes("covers.openlibrary.org/b/id/6638730")) {
          return new Response(jpeg, { headers: { "content-type": "image/jpeg" } });
        }
        if (url.includes("googleapis.com/books/v1/volumes")) {
          return Response.json({
            items: [{ id: "gbVolume01", volumeInfo: { title: "Archaeology and the Old Testament World", authors: ["John Gray"], imageLinks: { thumbnail: "http://books.google.com/books/content?id=gbVolume01" } } }],
          });
        }
        if (url.startsWith("https://books.google.com/books/content?id=gbVolume01")) {
          return new Response(png, { headers: { "content-type": "image/png" } });
        }
        return new Response("no", { status: 404 });
      },
    });
    const queue = await (await app.request("http://example.org.nz/staff/covers", { headers: { cookie: staff.cookie } })).text();
    expect(queue).toContain("Needs a cover");
    expect(queue).toContain("Archaeology");
    expect(queue).toContain(`/staff/records/${recordId}/cover/suggest`);
    const suggest = await (await app.request(`http://example.org.nz/staff/records/${recordId}/cover/suggest?next=covers`, {
      headers: { cookie: staff.cookie },
    })).text();
    expect(suggest).toContain("Use this");
    expect(suggest).toContain("/staff/covers/ol/6638730");
    expect(suggest).toContain("/staff/covers/gb/gbVolume01");
    expect(suggest).toContain("Google Books");
    expect(suggest).toContain("Open Library");
    const thumb = await app.request("http://example.org.nz/staff/covers/gb/gbVolume01", { headers: { cookie: staff.cookie } });
    expect(thumb.headers.get("content-type")).toBe("image/png");
    const pickGoogle = await app.request(`http://example.org.nz/staff/records/${recordId}/cover/suggest`, {
      method: "POST",
      headers: { cookie: staff.cookie, "content-type": "application/x-www-form-urlencoded" },
      body: `csrf=${staff.csrf}&googleId=gbVolume01`,
      redirect: "manual",
    });
    expect(pickGoogle.status).toBe(302);
    expect(stored.get(`covers/record/${recordId}`)?.type).toBe("image/png");
    const accept = await app.request(`http://example.org.nz/staff/records/${recordId}/cover/suggest`, {
      method: "POST",
      headers: { cookie: staff.cookie, "content-type": "application/x-www-form-urlencoded" },
      body: `csrf=${staff.csrf}&coverId=6638730&next=${encodeURIComponent("/staff/covers")}`,
      redirect: "manual",
    });
    expect(accept.status).toBe(302);
    expect(accept.headers.get("location")).toContain("/staff/covers");
    expect(stored.get(`covers/record/${recordId}`)?.type).toBe("image/jpeg");
    const after = await (await app.request("http://example.org.nz/staff/covers", { headers: { cookie: staff.cookie } })).text();
    expect(after).toContain("No covers needed on this page");
  });

  it("CIRC-11 finds an item by barcode whatever the case or spacing", async () => {
    const db = await database();
    const recordId = await catalogue(db);
    await insertItem(db, {
      recordId,
      homeBranch: "NORTH",
      currentBranch: "NORTH",
      barcode: "A05476",
      callNumber: "HM665 .W4513",
      itemType: "BOOK",
      now: now.toISOString(),
      actor: "test",
    });
    const staff = await session(db, { token: "staff-case", email: "staff@example.org.nz", role: "admin" });
    const app = createApp(db, { now: () => now });
    const post = (barcode: string) =>
      app.request("http://example.org.nz/staff/checkin", {
        method: "POST",
        headers: { cookie: staff.cookie, "content-type": "application/x-www-form-urlencoded", "HX-Request": "true" },
        body: `csrf=${staff.csrf}&branch=NORTH&barcode=${encodeURIComponent(barcode)}`,
      });
    for (const typed of ["a05476", "A05476", "  a05476 "]) {
      const response = await post(typed);
      expect(response.status).toBe(200);
      const html = await response.text();
      expect(html).not.toContain("not in the catalogue");
      expect(html).toContain(">A05476<");
      expect(html).toContain("Example title");
    }
    expect((await post("a99999")).status).toBe(422);
    const found = await app.request("http://example.org.nz/staff/search?q=a05476", { headers: { cookie: staff.cookie }, redirect: "manual" });
    expect(found.headers.get("location")).toBe(`/staff/records/${recordId}`);
  });

  it("CIRC-12 lists what is out now, overdue first, and a return removes it from the list", async () => {
    const db = await database();
    const recordId = await catalogue(db);
    await insertItem(db, {
      recordId,
      homeBranch: "NORTH",
      currentBranch: "NORTH",
      barcode: "A00002",
      callNumber: "BS2095 .H86 2018",
      itemType: "BOOK",
      now: now.toISOString(),
      actor: "test",
    });
    await db.run(
      "insert into loans (item_id, patron_id, checked_out_at, due_at, channel) values (1, 1, '2026-11-05T00:00:00.000Z', '2026-12-01T00:00:00.000Z', 'desk')",
    );
    await db.run(
      "insert into loans (item_id, patron_id, checked_out_at, due_at, channel) values (2, 1, '2026-10-20T00:00:00.000Z', '2026-11-05T00:00:00.000Z', 'desk')",
    );
    const staff = await session(db, { token: "staff-out", email: "staff@example.org.nz", role: "admin" });
    const app = createApp(db, { now: () => now });
    const html = await (await app.request("http://example.org.nz/staff/checkin", { headers: { cookie: staff.cookie } })).text();
    expect(html).toContain("Out now");
    expect(html).toContain("(2)");
    expect(html).toContain("Ada Example");
    expect(html).toContain('name="barcode" value="2026-0001"');
    expect(html).toContain('name="barcode" value="A00002"');
    expect(html).toContain("Overdue, due 2026-11-05");
    expect(html).toContain("Due 2026-12-01");
    expect(html.indexOf('data-out-barcode="A00002"')).toBeLessThan(html.indexOf('data-out-barcode="2026-0001"'));
    expect(html).toContain('data-scan-continuous="1"');
    const returned = await app.request("http://example.org.nz/staff/checkin", {
      method: "POST",
      headers: { cookie: staff.cookie, "content-type": "application/x-www-form-urlencoded" },
      body: `csrf=${staff.csrf}&branch=NORTH&barcode=2026-0001`,
    });
    const after = await returned.text();
    expect(after).toContain("from Ada Example");
    expect(after).toContain("Out now");
    expect(after).toContain("(1)");
    expect(after).not.toContain('name="barcode" value="2026-0001"');
    expect(after).toContain('name="barcode" value="A00002"');
  });

  it("CIRC-4 Enter in the check-in barcode box presses Return and the box clears for the next item", () => {
    const js = readFileSync(fileURLToPath(new URL("../../public/staff-shell.js", import.meta.url)), "utf8");
    expect(js).toContain('event.key !== "Enter"');
    expect(js).toContain('form.closest("#checkin-desk")');
    expect(js).toContain("form.requestSubmit(");
    expect(js).toContain('input.value = "";');
    // SCAN-4: 1-D codes need two matching reads; the sheet status separates barcode and result.
    expect(js).toContain('codes[0].format !== "qr_code"');
    expect(js).toContain('.join(" · ")');
  });

  it("SCAN-6 shows the Scan button on desktop too", () => {
    const css = readFileSync(fileURLToPath(new URL("../../public/site.css", import.meta.url)), "utf8");
    expect(css).toContain(".desk-scan-open { display: inline-flex; }");
    expect(css).not.toContain(".desk-scan-open { display: none; }");
    // Start camera and Torch are buttons with display: inline-flex; the hidden attribute must still hide them.
    expect(css).toContain("[hidden] { display: none !important; }");
  });

  it("NOTE-6 sends one email per borrower listing every book waiting, previewed first, and only when it should", async () => {
    const db = await database();
    const recordId = await catalogue(db);
    const second = await insertRecord(db, marcFromQuickForm({
      title: "Second book", author: "B. Example", isbn: "", edition: "", publisher: "", pubYear: "2020", extent: "", series: "",
      note: "", summary: "", subjects: [], lcClass: "", lcCutter: "", dewey: "",
    }), { now: now.toISOString(), actor: "test", source: "staff edit" });
    await insertItem(db, { recordId: second, homeBranch: "NORTH", currentBranch: "NORTH", barcode: "A00002", callNumber: "BX1 .B2", itemType: "BOOK", now: now.toISOString(), actor: "test" });
    await db.run("insert into patrons (card_number, surname, first_name, category, email, expiry, status) values ('C0002', 'Other', 'Bo', 'STUDENT', 'bo@example.org.nz', '2027-01-01', 'active')");
    await db.run("insert into settings (key, value) values ('contact_email', 'desk@example.org.nz') on conflict(key) do update set value = excluded.value");
    await db.run(
      "insert into holds (record_id, patron_id, pickup_branch, placed_at, status, priority, item_id, waiting_since, expires_at) values (?, 1, 'NORTH', ?, 'waiting', 0, 1, ?, '2026-11-18T00:00:00.000Z')",
      [recordId, now.toISOString(), now.toISOString()],
    );
    await db.run(
      "insert into holds (record_id, patron_id, pickup_branch, placed_at, status, priority, item_id, waiting_since, expires_at) values (?, 1, 'NORTH', ?, 'waiting', 0, 2, ?, '2026-11-18T00:00:00.000Z')",
      [second, now.toISOString(), now.toISOString()],
    );
    await db.run("insert into holds (record_id, patron_id, pickup_branch, placed_at, status, priority) values (?, 2, 'NORTH', ?, 'queued', 1)", [recordId, now.toISOString()]);
    const sent: { to: string; subject: string; text: string; replyTo?: string }[] = [];
    let outcome: { ok: boolean; error?: string } = { ok: true };
    const app = createApp(db, { now: () => now, mail: async (message) => { sent.push(message); return outcome; } });
    const staff = await session(db, { token: "staff-hold-mail", email: "staff@example.org.nz", role: "admin" });
    const post = (patron: number, body = "") =>
      app.request(`http://example.org.nz/staff/patrons/${patron}/holds-email`, {
        method: "POST",
        headers: { cookie: staff.cookie, "content-type": "application/x-www-form-urlencoded" },
        body: `csrf=${staff.csrf}${body}`,
        redirect: "manual",
      });
    const preview = async (patron: number) =>
      (await app.request(`http://example.org.nz/staff/patrons/${patron}/holds-email`, { headers: { cookie: staff.cookie } })).text();
    const flashOf = (response: Response) => decodeURIComponent(response.headers.get("set-cookie") ?? "");

    // The report groups Ada's two books under one Email button.
    const report = await (await app.request("http://example.org.nz/staff/reports/holds", { headers: { cookie: staff.cookie } })).text();
    expect(report.split('href="/staff/patrons/1/holds-email"').length - 1).toBe(1);
    expect(report).toContain('rowspan="2"');
    // An old per-hold link goes to the borrower's email.
    const old = await app.request("http://example.org.nz/staff/holds/1/email", { headers: { cookie: staff.cookie }, redirect: "manual" });
    expect(old.headers.get("location")).toBe("/staff/patrons/1/holds-email");

    // Notices are off: the preview shows the email but no Send.
    let page = await preview(1);
    expect(page).toContain("ada@example.org.nz");
    expect(page).toContain("desk@example.org.nz");
    expect(page).toContain("Ready to pick up at");
    expect(page).toContain("Kia ora Ada,");
    expect(page).toContain("• <em>Example title</em>: collect from North Branch by");
    expect(page).toContain("• <em>Second book</em>: collect from North Branch by");
    expect(page).toContain("not switched on for Ada Example");
    expect(page).toContain(`action="/staff/patrons/1/notices"`);
    expect(page).not.toContain(">Send<");
    expect(flashOf(await post(1))).toContain("Notices are off for everyone");
    expect(sent).toHaveLength(0);

    // NOTE-7: switching notices on for this one borrower from the preview comes back to it, ready to send.
    const switched = await app.request("http://example.org.nz/staff/patrons/1/notices", {
      method: "POST",
      headers: { cookie: staff.cookie, "content-type": "application/x-www-form-urlencoded" },
      body: `csrf=${staff.csrf}&notices_enabled=1&next=${encodeURIComponent("/staff/patrons/1/holds-email")}`,
      redirect: "manual",
    });
    expect(switched.headers.get("location")).toBe("/staff/patrons/1/holds-email");
    page = await preview(1);
    expect(page).toContain(">Send<");
    expect(page).toContain("all 2 books");

    // Bo's hold is only queued: nothing to tell them yet.
    await db.run("update patrons set notices_enabled = 1 where id = 2");
    expect(flashOf(await post(2))).toContain("nothing waiting for pickup");
    expect(sent).toHaveLength(0);

    // One email for both books; the default words when the form sends none.
    const ok = await post(1);
    expect(ok.status).toBe(302);
    expect(flashOf(ok)).toContain("Emailed Ada Example about 2 books");
    expect(sent).toHaveLength(1);
    expect(sent[0]!.to).toBe("ada@example.org.nz");
    expect(sent[0]!.replyTo).toBe("desk@example.org.nz");
    expect(sent[0]!.text).toContain("• Example title: collect from North Branch");
    expect(sent[0]!.text).toContain("Second book");
    expect(sent[0]!.text).not.toContain("<em>");
    expect((sent[0] as { html?: string }).html).toContain("<em>Example title</em>");
    const logged = await db.get<{ kind: string; status: string; n: number }>("select kind, status, (select count(*) from notices) as n from notices order by id desc limit 1");
    expect(logged).toEqual({ kind: "hold_ready", status: "sent", n: 1 });

    // NOTE-8: the preview's words can be changed for this one email; the log keeps what was sent.
    expect(page).toContain('name="body"');
    const edited = await post(1, `&subject=${encodeURIComponent("Your books are in")}&body=${encodeURIComponent("Kia ora Ada,\r\nBoth are on the shelf. PS see you <strong>Friday</strong>.")}`);
    expect(flashOf(edited)).toContain("Emailed Ada Example");
    expect(sent[1]!.subject).toBe("Your books are in");
    expect(sent[1]!.text).toBe("Kia ora Ada,\nBoth are on the shelf. PS see you Friday.");
    expect((sent[1] as { html?: string }).html).toContain("see you <strong>Friday</strong>.");
    expect(await db.get("select body from notices order by id desc limit 1")).toEqual({ body: sent[1]!.text });

    const after = await (await app.request("http://example.org.nz/staff/reports/holds", { headers: { cookie: staff.cookie } })).text();
    expect(after).toContain("Email again");
    expect(after).toContain("Emailed ");
    // The Holds report is a staff page: staff header and menu, not the public "Sign in".
    expect(after).toContain('id="staff-shell"');
    expect(after).toContain("Staff</p>");
    expect(after).not.toContain(">Sign in<");
    expect(await preview(1)).toContain(">Send again<");

    outcome = { ok: false, error: "boom" };
    expect(flashOf(await post(1))).toContain("failed: boom");
    const failed = await db.get<{ status: string; error: string }>("select status, error from notices order by id desc limit 1");
    expect(failed).toEqual({ status: "failed", error: "boom" });

    await db.run("update patrons set email = '' where id = 1");
    outcome = { ok: true };
    sent.length = 0;
    expect(flashOf(await post(1))).toContain("No email address");
    expect(sent).toHaveLength(0);
  });

  it("NOTE-7 switches email notices on for one borrower at a time, logged and shown on the borrower page", async () => {
    const db = await database();
    await catalogue(db);
    const staff = await session(db, { token: "staff-notices-one", email: "staff@example.org.nz", role: "admin" });
    const app = createApp(db, { now: () => now });
    let page = await (await app.request("http://example.org.nz/staff/patrons/1", { headers: { cookie: staff.cookie } })).text();
    expect(page).toContain("Send this borrower email notices");
    expect(page).toContain("Notices are off for everyone in Settings");
    const on = await app.request("http://example.org.nz/staff/patrons/1/notices", {
      method: "POST",
      headers: { cookie: staff.cookie, "content-type": "application/x-www-form-urlencoded", "HX-Request": "true" },
      body: `csrf=${staff.csrf}&notices_enabled=1`,
    });
    expect(await on.text()).toContain("Saved");
    expect(await db.get("select notices_enabled from patrons where id = 1")).toEqual({ notices_enabled: 1 });
    expect(await db.get("select action from audit_log where action like 'notices-%' order by id desc limit 1")).toEqual({ action: "notices-on" });

    // The morning run sends only to switched-on borrowers while notices are off for everyone.
    await db.run("insert into patrons (card_number, surname, first_name, category, email, expiry, status) values ('C0002', 'Other', 'Bo', 'STUDENT', 'bo@example.org.nz', '2027-01-01', 'active')");
    await insertItem(db, { recordId: 1, homeBranch: "NORTH", currentBranch: "NORTH", barcode: "2026-0002", callNumber: "X", itemType: "BOOK", now: now.toISOString(), actor: "test" });
    const due = "2026-11-10T00:00:00.000Z";
    await db.run("insert into loans (item_id, patron_id, checked_out_at, due_at, channel) values (1, 1, '2026-10-01T00:00:00.000Z', ?, 'desk')", [due]);
    await db.run("insert into loans (item_id, patron_id, checked_out_at, due_at, channel) values (2, 2, '2026-10-01T00:00:00.000Z', ?, 'desk')", [due]);
    await db.run("insert into settings (key, value) values ('timezone', 'UTC') on conflict(key) do update set value = excluded.value");
    const { runNotices } = await import("../../src/jobs/notices.ts");
    const to: string[] = [];
    const result = await runNotices(db, now, async (message) => { to.push(message.to); return { ok: true }; });
    expect(result.sent).toBe(1);
    expect(to).toEqual(["ada@example.org.nz"]);

    await db.run("insert into settings (key, value) values ('notices_enabled', '1') on conflict(key) do update set value = excluded.value");
    page = await (await app.request("http://example.org.nz/staff/patrons/1", { headers: { cookie: staff.cookie } })).text();
    expect(page).toContain("gets them either way");
  });

  it("CAT-4 the Add a copy form has no shelving Location field", async () => {
    const db = await database();
    await catalogue(db);
    const staff = await session(db, { token: "staff-no-location", email: "staff@example.org.nz", role: "admin" });
    const app = createApp(db, { now: () => now });
    const html = await (await app.request("http://example.org.nz/staff/records/1", { headers: { cookie: staff.cookie } })).text();
    expect(html).toContain("Add copy");
    expect(html).not.toContain('name="location"');
  });

  it("CAT-4 explains Enumeration on the Add a copy and Edit copy forms", async () => {
    const db = await database();
    const recordId = await catalogue(db);
    await insertItem(db, { recordId, homeBranch: "NORTH", currentBranch: "NORTH", barcode: "A00738", callNumber: "BT738.5", itemType: "BOOK", now: now.toISOString(), actor: "test" });
    const item = await db.get<{ id: number }>("select id from items where barcode = 'A00738'");
    const staff = await session(db, { token: "staff-enum-hint", email: "staff@example.org.nz", role: "admin" });
    const app = createApp(db, { now: () => now });
    const hint = "Volume or part, for multi-volume sets (e.g. v.2, Vol. 3 pt 1). Leave blank for single-volume books.";
    const record = await (await app.request(`http://example.org.nz/staff/records/${recordId}`, { headers: { cookie: staff.cookie } })).text();
    expect(record).toContain(hint);
    const edit = await (await app.request(`http://example.org.nz/staff/items/${item!.id}/edit`, { headers: { cookie: staff.cookie } })).text();
    expect(edit).toContain(hint);
  });

  it("CAT-4 edits a copy: barcode, call number and notes, with clash check and history", async () => {
    const db = await database();
    const recordId = await catalogue(db);
    await insertItem(db, { recordId, homeBranch: "NORTH", currentBranch: "NORTH", barcode: "A00737", callNumber: "BT738.5", itemType: "BOOK", now: now.toISOString(), actor: "test" });
    const item = await db.get<{ id: number }>("select id from items where barcode = 'A00737'");
    const staff = await session(db, { token: "staff-edit-copy", email: "staff@example.org.nz", role: "admin" });
    const app = createApp(db, { now: () => now });
    const record = await (await app.request(`http://example.org.nz/staff/records/${recordId}`, { headers: { cookie: staff.cookie } })).text();
    expect(record).toContain(`href="/staff/items/${item!.id}/edit"`);
    const form = await (await app.request(`http://example.org.nz/staff/items/${item!.id}/edit`, { headers: { cookie: staff.cookie } })).text();
    expect(form).toContain('value="A00737"');
    const save = (body: string) =>
      app.request(`http://example.org.nz/staff/items/${item!.id}`, {
        method: "POST",
        headers: { cookie: staff.cookie, "content-type": "application/x-www-form-urlencoded" },
        body: `csrf=${staff.csrf}&branch=NORTH&itemType=BOOK&${body}`,
        redirect: "manual",
      });
    // Another copy already has 2026-0001, in any case.
    const clash = await save("barcode=2026-0001&callNumber=BT738.5");
    expect(clash.status).toBe(422);
    expect(await clash.text()).toContain("already used by another copy");
    const ok = await save("barcode=+A00731+&callNumber=BT738.5+.F3+2001&staffNote=Label+checked");
    expect(ok.status).toBe(302);
    expect(decodeURIComponent(ok.headers.get("set-cookie") ?? "")).toContain("A00737 is now A00731");
    const row = await db.get<{ barcode: string; call_number: string; call_number_sort: string; staff_note: string }>(
      "select barcode, call_number, call_number_sort, staff_note from items where id = ?", [item!.id],
    );
    expect(row?.barcode).toBe("A00731");
    expect(row?.call_number).toBe("BT738.5 .F3 2001");
    expect(row?.call_number_sort).not.toBe("BT738.5 .F3 2001");
    expect(row?.staff_note).toBe("Label checked");
    const history = await db.get<{ before: string; after: string }>("select before, after from revisions where entity_type = 'items' order by id desc limit 1");
    expect(JSON.parse(history!.before).barcode).toBe("A00737");
    expect(JSON.parse(history!.after).barcode).toBe("A00731");
    // Check-in now finds it by the corrected barcode.
    const checkin = await app.request("http://example.org.nz/staff/checkin", {
      method: "POST",
      headers: { cookie: staff.cookie, "content-type": "application/x-www-form-urlencoded", "HX-Request": "true" },
      body: `csrf=${staff.csrf}&branch=NORTH&barcode=a00731`,
    });
    expect(checkin.status).toBe(200);
  });

  it("CAT-11 suggests an LC call number on Add a copy when the record has none", async () => {
    const db = await database();
    await insertRecord(db, marcFromQuickForm({
      title: "Body theology", author: "Nelson, James B.", isbn: "9780664251802", edition: "", publisher: "", pubYear: "1992",
      extent: "", series: "", note: "", summary: "", subjects: [], lcClass: "", lcCutter: "", dewey: "",
    }), { now: now.toISOString(), actor: "test", source: "staff edit" });
    const staff = await session(db, { token: "staff-cn", email: "staff@example.org.nz", role: "admin" });
    const fake = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes("api.lib.harvard.edu") && url.includes("identifier=")) {
        return new Response(JSON.stringify({ items: { mods: { classification: { "@authority": "lcc", "#text": "BT743 .N35 1992" } } } }));
      }
      return new Response("{}");
    }) as typeof fetch;
    const app = createApp(db, { now: () => now, fetch: fake });
    const page = await (await app.request("http://example.org.nz/staff/records/1", { headers: { cookie: staff.cookie } })).text();
    expect(page).toContain('hx-get="/staff/records/1/call-number-suggestion"');
    const hint = await (await app.request("http://example.org.nz/staff/records/1/call-number-suggestion", { headers: { cookie: staff.cookie } })).text();
    expect(hint).toContain('data-suggested-call-number="BT743 .N35 1992"');
    expect(hint).toContain("Harvard Library");
    // A record whose copy already has a call number reuses it and does not look anything up.
    await insertItem(db, { recordId: 1, homeBranch: "NORTH", currentBranch: "NORTH", barcode: "A00001", callNumber: "BT743 .N35 1992", itemType: "BOOK", now: now.toISOString(), actor: "test" });
    const again = await (await app.request("http://example.org.nz/staff/records/1", { headers: { cookie: staff.cookie } })).text();
    expect(again).not.toContain("call-number-suggestion");
    expect(again).toContain('name="callNumber" value="BT743 .N35 1992"');
  });

  it("UX-CSP switches and the sort menu submit through autosubmit.js, not inline handlers the policy blocks", () => {
    const pages = readFileSync(fileURLToPath(new URL("../../src/web/pages.tsx", import.meta.url)), "utf8");
    expect(pages).not.toMatch(/onchange="/);
    expect(pages).toContain("data-autosubmit");
    const layout = readFileSync(fileURLToPath(new URL("../../src/web/layout.tsx", import.meta.url)), "utf8");
    expect(layout).toContain("/autosubmit.js");
  });

  it("NOTE-8 keeps every email template on one page; admins edit, reset, and the hold email follows", async () => {
    const db = await database();
    await catalogue(db);
    await db.run("insert into settings (key, value) values ('notices_enabled', '1') on conflict(key) do update set value = excluded.value");
    await db.run(
      "insert into holds (record_id, patron_id, pickup_branch, placed_at, status, priority, item_id, waiting_since, expires_at) values (1, 1, 'NORTH', ?, 'waiting', 0, 1, ?, '2026-11-18T00:00:00.000Z')",
      [now.toISOString(), now.toISOString()],
    );
    const admin = await session(db, { token: "staff-templates", email: "staff@example.org.nz", role: "admin" });
    const desk = await session(db, { token: "desk-templates", email: "desk@example.org.nz", role: "staff" });
    const app = createApp(db, { now: () => now, mail: async () => ({ ok: true }) });
    const old = await app.request("http://example.org.nz/staff/notices/template", { headers: { cookie: admin.cookie }, redirect: "manual" });
    expect(old.headers.get("location")).toBe("/staff/notices/templates");
    const page = await (await app.request("http://example.org.nz/staff/notices/templates", { headers: { cookie: admin.cookie } })).text();
    for (const name of ["Holds ready for pickup", "Morning notices", "Sign-in link"]) expect(page).toContain(name);
    expect(page).toContain("{{item.expires}}");
    const save = (cookie: string, kind: string, body: string) =>
      app.request(`http://example.org.nz/staff/notices/templates/${kind}`, {
        method: "POST",
        headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
        body: `csrf=csrf-test&${body}`,
        redirect: "manual",
      });
    expect((await save(desk.cookie, "hold_ready", "action=save&subject=X&body=Y")).status).toBe(403);
    const noLink = await save(admin.cookie, "sign_in", `action=save&subject=S&body=${encodeURIComponent("no link")}`);
    expect(decodeURIComponent(noLink.headers.get("set-cookie") ?? "")).toContain("must keep {{link}}");
    expect(await db.get("select count(*) as n from notice_templates where kind = 'sign_in'")).toEqual({ n: 0 });
    const noItems = await save(admin.cookie, "hold_ready", `action=save&subject=S&body=${encodeURIComponent("Hi {{patron.first_name}}")}`);
    expect(decodeURIComponent(noItems.headers.get("set-cookie") ?? "")).toContain("must keep {{item.title}}");
    await save(admin.cookie, "hold_ready", `action=save&subject=${encodeURIComponent("Ready for {{patron.first_name}}")}&body=${encodeURIComponent("Hi {{patron.first_name}}, ready:\n- {{item.title}} at {{item.pickup_branch}}")}`);
    let preview = await (await app.request("http://example.org.nz/staff/patrons/1/holds-email", { headers: { cookie: admin.cookie } })).text();
    expect(preview).toContain("Ready for Ada");
    expect(preview).toContain("Hi Ada, ready:\n- Example title at North Branch");
    // Wording saved before holds were grouped (hold.* names) still fills in, once per book, and can use the author.
    await save(admin.cookie, "hold_ready", `action=save&subject=S&body=${encodeURIComponent("<em>{{item.title}}</em> by {{item.author}} is at {{hold.pickup_branch}}.\nKept until {{hold.expires}}.")}`);
    preview = await (await app.request("http://example.org.nz/staff/patrons/1/holds-email", { headers: { cookie: admin.cookie } })).text();
    expect(preview).toContain("<em>Example title</em> by A. Example is at North Branch.");
    expect(preview).toMatch(/Kept until [A-Z][a-z]{2}, \d+ [A-Z][a-z]+/);
    await save(admin.cookie, "hold_ready", "action=reset");
    preview = await (await app.request("http://example.org.nz/staff/patrons/1/holds-email", { headers: { cookie: admin.cookie } })).text();
    expect(preview).toContain("Kia ora Ada,");
  });

  it("UX-130 home page spacing: hours beside Advanced search, aligned column labels, rows that line up", async () => {
    const db = await database();
    await catalogue(db);
    await db.run("insert into settings (key, value) values ('opening_hours', '9.30am–3pm weekdays') on conflict(key) do update set value = excluded.value");
    const app = createApp(db, { now: () => now });
    const html = await (await app.request("http://example.org.nz/")).text();
    const meta = html.slice(html.indexOf('class="search-meta"'), html.indexOf('id="catalogue-live"'));
    expect(meta).toContain("Advanced search");
    expect(meta).toContain("9.30am–3pm weekdays");
    expect(html.indexOf("home-hours")).toBeLessThan(html.indexOf('id="catalogue-live"'));
    const css = readFileSync(fileURLToPath(new URL("../../public/site.css", import.meta.url)), "utf8");
    expect(css).toContain(".home-columns .label { margin-top: 0; }");
    expect(css).toContain("-webkit-line-clamp: 2;");
    expect(css).toContain("@container (min-width: 37rem)");
  });

  it("HOUSE-1 section labels are not underlined, so only links are", () => {
    const css = readFileSync(fileURLToPath(new URL("../../public/house-components.css", import.meta.url)), "utf8");
    const label = css.slice(css.indexOf(".label {"), css.indexOf("}", css.indexOf(".label {")));
    expect(label).not.toContain("border-bottom");
    expect(label).not.toContain("text-decoration");
  });

  it("OPAC-10 the home page lists recently returned titles that are back on the shelf, without dates or borrowers", async () => {
    const db = await database();
    const recordId = await catalogue(db);
    const second = await insertRecord(db, marcFromQuickForm({
      title: "Second book", author: "B. Example", isbn: "", edition: "", publisher: "", pubYear: "2020", extent: "", series: "",
      note: "", summary: "", subjects: [], lcClass: "BT738.5", lcCutter: ".F3", dewey: "",
    }), { now: now.toISOString(), actor: "test", source: "staff edit" });
    await insertItem(db, { recordId: second, homeBranch: "NORTH", currentBranch: "NORTH", barcode: "A00002", callNumber: "BT738.5 .F3 2020", itemType: "BOOK", now: now.toISOString(), actor: "test" });
    const third = await insertRecord(db, marcFromQuickForm({
      title: "Out again", author: "C. Example", isbn: "", edition: "", publisher: "", pubYear: "2020", extent: "", series: "",
      note: "", summary: "", subjects: [], lcClass: "", lcCutter: "", dewey: "",
    }), { now: now.toISOString(), actor: "test", source: "staff edit" });
    await insertItem(db, { recordId: third, homeBranch: "NORTH", currentBranch: "NORTH", barcode: "A00003", callNumber: "BX1 .C3", itemType: "BOOK", now: now.toISOString(), actor: "test" });
    const items = await db.all<{ id: number; barcode: string }>("select id, barcode from items");
    const id = (barcode: string) => items.find((row) => row.barcode === barcode)!.id;
    const loan = (item: number, returned: string | null) =>
      db.run("insert into loans (item_id, patron_id, checked_out_at, due_at, returned_at, channel) values (?, 1, '2026-10-01T00:00:00.000Z', '2026-10-20T00:00:00.000Z', ?, 'desk')", [item, returned]);
    await loan(id("2026-0001"), "2026-11-01T00:00:00.000Z");
    await loan(id("2026-0001"), "2026-11-09T00:00:00.000Z");
    await loan(id("A00002"), "2026-11-10T00:00:00.000Z");
    await loan(id("A00003"), "2026-11-08T00:00:00.000Z");
    await loan(id("A00003"), null); // borrowed again: not on the shelf
    const app = createApp(db, { now: () => now });
    const html = await (await app.request("http://example.org.nz/")).text();
    const section = html.slice(html.indexOf("Recently returned"));
    expect(section).toContain("Second book");
    expect(section).toContain("Example title");
    expect(section.indexOf("Second book")).toBeLessThan(section.indexOf("Example title"));
    expect(section.split(">Example title<").length - 1).toBe(1);
    expect(section).not.toContain("Out again");
    expect(section).not.toContain("Ada");
    expect(section).not.toContain("2026-11-");
    expect(recordId).toBeGreaterThan(0);
  });

  it("UX-143 UX-144 UX-145 UX-146 ACCT-4 account page rows: holds and loans with author, status and one action", async () => {
    const db = await database();
    const recordId = await catalogue(db);
    await db.run("update records set title = 'Tradition and apocalypse : an essay on the future of Christian belief', author = 'Hart, David Bentley' where id = ?", [recordId]);
    await db.run(
      "insert into patrons (card_number, surname, first_name, category, email, expiry, status) values ('C0002', 'Other', 'Bea', 'STUDENT', 'bea@example.org.nz', '2027-01-01', 'active')",
    );
    await db.run("insert into holds (record_id, patron_id, pickup_branch, placed_at, status, priority) values (?, 2, 'NORTH', '2026-11-01T00:00:00.000Z', 'queued', 0)", [recordId]);
    await db.run("insert into holds (record_id, patron_id, pickup_branch, placed_at, status, priority) values (?, 1, 'NORTH', ?, 'queued', 0)", [recordId, now.toISOString()]);
    await db.run(
      "insert into loans (item_id, patron_id, checked_out_at, due_at, channel) values (1, 1, '2026-10-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z', 'desk')",
    );
    const patron = await session(db, { token: "patron-account", email: "ada@example.org.nz", patronId: 1 });
    const app = createApp(db, { now: () => now });
    const html = await (await app.request("http://example.org.nz/account", { headers: { cookie: patron.cookie } })).text();
    const holds = html.slice(html.indexOf(">Holds"), html.indexOf("Borrowing history"));
    // UX-143: hold rows use the row layout, not the squares list whose 16px column squashed the status.
    expect(holds).toContain('class="account-list"');
    expect(holds).not.toContain("squares");
    // UX-144: clean title, first-name-first author, plain status with pickup branch.
    expect(holds).toContain("Tradition and apocalypse: an essay on the future of Christian belief");
    expect(holds).not.toContain("apocalypse :");
    expect(holds).toContain("David Bentley Hart");
    expect(holds).toContain("Number 2 in the queue · collect from North Branch");
    expect(holds).not.toContain("queued");
    expect(holds).toContain(`href="/records/${recordId}"`);
    expect(holds).toContain("Cancel hold");
    // UX-145: loans show author, a readable due date and an overdue flag.
    const loans = html.slice(html.indexOf("On loan"), html.indexOf(">Holds"));
    expect(loans).toContain("David Bentley Hart");
    expect(loans).toContain('<time datetime="2026-11-01">');
    expect(loans).toContain("Overdue");
    expect(html).toContain("1 book is overdue");
    // UX-146: the borrow and return section is two buttons; typing a barcode lives on the scan page.
    expect(html).toContain("Scan to borrow");
    expect(html).toContain("Scan to return");
    expect(html).not.toContain("Where are you returning it?");
    expect(html).not.toContain("Check out barcode");
    expect(html).not.toContain('href="#type-barcode"');
    // UX-147: no raw push-subscription fields; PAT-5: no card number.
    expect(html).not.toContain('name="p256dh"');
    expect(html).not.toContain("C0001");
  });

  it("UX-144 ACCT-4 a waiting hold says where to collect it and until when", async () => {
    const db = await database();
    const recordId = await catalogue(db);
    await db.run(
      "insert into holds (record_id, patron_id, pickup_branch, placed_at, status, priority, item_id, waiting_since, expires_at) values (?, 1, 'NORTH', ?, 'waiting', 0, 1, ?, '2026-11-18T00:00:00.000Z')",
      [recordId, now.toISOString(), now.toISOString()],
    );
    const patron = await session(db, { token: "patron-waiting", email: "ada@example.org.nz", patronId: 1 });
    const app = createApp(db, { now: () => now });
    const html = await (await app.request("http://example.org.nz/account", { headers: { cookie: patron.cookie } })).text();
    expect(html).toContain('<li class="ready">');
    expect(html).toMatch(/Ready to collect at North Branch until \w{3},? 1[78] Nov/);
  });
});
