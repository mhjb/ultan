import { describe, expect, it } from "vitest";
import { sha256 } from "../../src/auth/tokens.ts";
import { createApp } from "../../src/app.tsx";
import type { Database } from "../../src/db/database.ts";
import { applyMigrationFiles } from "../../src/db/migrate.ts";
import { openSqlite } from "../../src/db/sqlite.ts";
import { marcFromQuickForm } from "../../src/domain/marc.ts";
import { insertItem, insertRecord } from "../../src/db/queries.ts";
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

  it("UX-18 /app uses the borrower session", async () => {
    const db = await database();
    await catalogue(db);
    const patron = await session(db, { token: "patron-ux", email: "ada@example.org.nz", patronId: 1 });
    const app = createApp(db, { now: () => now });
    const html = await (await app.request("http://example.org.nz/app", { headers: { cookie: patron.cookie } })).text();
    expect(html).toContain("Scan to borrow");
    expect(html).not.toContain('href="/auth">Sign in</a>');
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

  it("UX-10 hides the facet wall on empty home and UX-11 labels branches", async () => {
    const db = await database();
    await catalogue(db);
    const app = createApp(db, { now: () => now });
    const home = await (await app.request("http://example.org.nz/")).text();
    expect(home).toContain("Browse by class");
    expect(home).not.toContain("facet-groups");
    const search = await (await app.request("http://example.org.nz/?q=example")).text();
    expect(search).toContain("North Branch");
    expect(search).toMatch(/of 1 for|1–1 of 1/);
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
    const app = createApp(db, { now: () => now, googleClientId: "client-example" });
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
    expect(home).toContain('href="/?sort=newest"');
    expect(home).toContain("More new titles");
    expect(home).toContain('hx-get="/"');
    expect(home).toContain("og:title");
    expect(home).toContain('rel="icon"');
    expect(home).toContain("browse-aside");
    expect(home).toContain("cover-fallback");
    expect(home).toMatch(/onerror="this\.hidden=true"/);
    expect(home).not.toMatch(/onerror="[^"]*&#39;/);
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

  it("staff see a Staff link on the public catalogue header", async () => {
    const db = await database();
    await catalogue(db);
    const staff = await session(db, { token: "staff-nav", email: "staff@example.org.nz", role: "admin" });
    const app = createApp(db, { now: () => now });
    const html = await (await app.request("http://example.org.nz/", { headers: { cookie: staff.cookie } })).text();
    expect(html).toContain('href="/staff"');
    expect(html).not.toContain('class="staff-shell"');
  });

  it("CAT-16 clean-up has Titles and Authors sections; staff header links to Catalogue", async () => {
    const db = await database();
    await catalogue(db);
    await db.run("update records set title = ? where id = 1", ["Saint francis of assisi"]);
    await db.run(
      "insert into authorities (type, heading, heading_norm, marc) values ('personal', 'Chesterton, G.K', 'chesterton g k', '{}'), ('personal', 'Chesterton, Gilbert K', 'chesterton gilbert k', '{}')",
    );
    const staff = await session(db, { token: "staff-cleanup", email: "staff@example.org.nz", role: "admin" });
    const app = createApp(db, { now: () => now });
    const html = await (await app.request("http://example.org.nz/staff/cleanup", { headers: { cookie: staff.cookie } })).text();
    expect(html).toContain("cleanup-queue");
    expect(html).toContain("Suggested: Saint Francis of Assisi");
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
    expect(html).not.toContain("<summary>Details</summary>");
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
    await db.run("insert into branches (code, name) values ('NORTH', 'North Branch')");
    const app = createApp(db, { now: () => now });
    const html = await (await app.request("http://example.org.nz/?sort=newest")).text();
    const newerAt = html.indexOf("Newer acquisition");
    const olderAt = html.indexOf("Older acquisition");
    expect(newerAt).toBeGreaterThan(-1);
    expect(olderAt).toBeGreaterThan(-1);
    expect(newerAt).toBeLessThan(olderAt);
  });
});
