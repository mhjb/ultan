import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { sha256 } from "../../src/auth/tokens.ts";
import { createApp } from "../../src/app.tsx";
import type { Database } from "../../src/db/database.ts";
import { applyMigrationFiles } from "../../src/db/migrate.ts";
import { openSqlite } from "../../src/db/sqlite.ts";
import { marcFromQuickForm } from "../../src/domain/marc.ts";
import { insertItem, insertRecord } from "../../src/db/queries.ts";
import { fileURLToPath } from "node:url";
import type { ObjectBucket } from "../../src/storage.ts";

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
  await insertRecord(db, marcFromQuickForm({
    title: "Example title",
    author: "A. Example",
    isbn: "9780306406157",
    edition: "",
    publisher: "",
    pubYear: "2017",
    extent: "",
    series: "",
    note: "",
    summary: "",
    subjects: ["Theology"],
    lcClass: "BS2095",
    lcCutter: ".H86",
    dewey: "",
  }), { now: now.toISOString(), actor: "test", source: "staff edit" });
  await insertItem(db, {
    recordId: 1,
    homeBranch: "NORTH",
    currentBranch: "NORTH",
    barcode: "2026-0001",
    callNumber: "BS2095 .H86 2017",
    itemType: "BOOK",
    now: now.toISOString(),
    actor: "test",
  });
  await db.run(
    "insert into patrons (card_number, surname, first_name, category, email, expiry, status, phone_circ_enabled) values ('C0001', 'Example', 'Ada', 'STUDENT', 'ada@example.org.nz', '2027-01-01', 'active', 1)",
  );
  await db.run("insert into branches (code, name) values ('NORTH', 'North Branch') on conflict(code) do update set name = excluded.name");
}

describe("BRAND-7 cursor party", () => {
  it("BRAND-7 adds the cursor party script to public pages only, widens the CSP for it, and refuses a bad address", async () => {
    const db = await database();
    await catalogue(db);
    const staff = await session(db, { token: "staff-token", email: "staff@example.org.nz", role: "admin" });
    const patron = await session(db, { token: "patron-token", email: "ada@example.org.nz", patronId: 1 });
    const app = createApp(db, { now: () => now });
    const script = "https://cursors.example.org.nz/cursors.js";

    const off = await app.request("http://example.org.nz/");
    expect(await off.text()).not.toContain("cursors.example.org.nz");
    expect(off.headers.get("content-security-policy")).not.toContain("wss:");

    const bad = await app.request("http://example.org.nz/staff/settings", {
      method: "POST",
      headers: { cookie: staff.cookie, "content-type": "application/x-www-form-urlencoded" },
      body: `csrf=${staff.csrf}&settings_form=1&cursor_party_url=${encodeURIComponent("http://cursors.example.org.nz/cursors.js")}`,
    });
    expect(bad.status).toBe(400);
    expect(await bad.text()).toContain("must be an https address");

    const saved = await app.request("http://example.org.nz/staff/settings", {
      method: "POST",
      headers: { cookie: staff.cookie, "content-type": "application/x-www-form-urlencoded" },
      body: `csrf=${staff.csrf}&settings_form=1&cursor_party_url=${encodeURIComponent(script)}`,
      redirect: "manual",
    });
    expect(saved.status).toBe(302);
    const settingsPage = await (await app.request("http://example.org.nz/staff/settings", { headers: { cookie: staff.cookie } })).text();
    expect(settingsPage).toContain("Cursor party script");
    expect(settingsPage).toContain(`value="${script}"`);

    for (const path of ["/", "/records/1", "/search"]) {
      const page = await app.request(`http://example.org.nz${path}`);
      expect(await page.text()).toContain(`<script src="${script}"></script></body>`);
      const csp = page.headers.get("content-security-policy") ?? "";
      expect(csp).toContain("script-src 'self' 'wasm-unsafe-eval' 'unsafe-eval' https://cursors.example.org.nz;");
      expect(csp).toContain("connect-src 'self' https://cursors.example.org.nz wss://cursors.example.org.nz;");
    }
    for (const [path, cookie] of [["/staff/settings", staff.cookie], ["/account", patron.cookie], ["/kiosk", staff.cookie]] as const) {
      const page = await app.request(`http://example.org.nz${path}`, { headers: { cookie } });
      expect(page.status).toBe(200);
      expect(await page.text()).not.toContain(`<script src="${script}">`);
      expect(page.headers.get("content-security-policy") ?? "").not.toContain("cursors.example.org.nz");
    }

    await app.request("http://example.org.nz/staff/settings", {
      method: "POST",
      headers: { cookie: staff.cookie, "content-type": "application/x-www-form-urlencoded" },
      body: `csrf=${staff.csrf}&settings_form=1&cursor_party_url=`,
      redirect: "manual",
    });
    expect(await (await app.request("http://example.org.nz/")).text()).not.toContain("cursors.example.org.nz");
  });
});

describe("BRAND-6 appearance", () => {
  it("BRAND-6 saves a theme colour, fonts and header picture, shows them on every page, and keeps the house look by default", async () => {
    const db = await database();
    await catalogue(db);
    const staff = await session(db, { token: "staff-token", email: "staff@example.org.nz", role: "admin" });
    const stored = new Map<string, { body: Uint8Array; type: string }>();
    const bucket: ObjectBucket = {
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
    const app = createApp(db, { now: () => now, bucket });
    const before = await (await app.request("http://example.org.nz/")).text();
    expect(before).toContain('<meta name="theme-color" content="#F5C400"/>');
    expect(before).not.toContain("--accent:");

    const bad = await app.request("http://example.org.nz/staff/settings", {
      method: "POST",
      headers: { cookie: staff.cookie, "content-type": "application/x-www-form-urlencoded" },
      body: `csrf=${staff.csrf}&settings_form=1&theme_colour=${encodeURIComponent("red;}")}`,
    });
    expect(bad.status).toBe(400);

    const form = new FormData();
    form.set("csrf", staff.csrf);
    form.set("settings_form", "1");
    form.set("theme_colour", "a22534");
    form.set("theme_heading_font", "lora");
    form.set("theme_body_font", "not-a-font");
    form.set("theme_header_image", new File([Uint8Array.of(255, 216, 255, 224)], "wall.jpg", { type: "image/jpeg" }));
    const saved = await app.request("http://example.org.nz/staff/settings", { method: "POST", headers: { cookie: staff.cookie }, body: form, redirect: "manual" });
    expect(saved.status).toBe(302);

    const home = await (await app.request("http://example.org.nz/")).text();
    expect(home).toContain('<meta name="theme-color" content="#A22534"/>');
    expect(home).toContain("--accent: #A22534; --on-accent: #FFFFFF");
    expect(home).toContain('--heading: "Lora"');
    expect(home).not.toContain("--sans:");
    expect(home).toMatch(/--band-image: url\("\/theme\/header-image\?v=\d+"\)/);
    const picture = await app.request("http://example.org.nz/theme/header-image");
    expect(picture.status).toBe(200);
    expect(picture.headers.get("content-type")).toBe("image/jpeg");
    const manifest = await (await app.request("http://example.org.nz/manifest.webmanifest")).json() as { theme_color: string };
    expect(manifest.theme_color).toBe("#A22534");
    const settingsPage = await (await app.request("http://example.org.nz/staff/settings", { headers: { cookie: staff.cookie } })).text();
    expect(settingsPage).toContain("Remove the header picture");

    const remove = new FormData();
    remove.set("csrf", staff.csrf);
    remove.set("settings_form", "1");
    remove.set("theme_colour", "");
    remove.set("theme_heading_font", "plex");
    remove.set("theme_body_font", "plex");
    remove.set("theme_header_image_remove", "1");
    await app.request("http://example.org.nz/staff/settings", { method: "POST", headers: { cookie: staff.cookie }, body: remove, redirect: "manual" });
    const after = await (await app.request("http://example.org.nz/")).text();
    expect(after).toContain('<meta name="theme-color" content="#F5C400"/>');
    expect(after).not.toContain("--accent:");
    expect((await app.request("http://example.org.nz/theme/header-image")).status).toBe(404);
  });
});

describe("the rest of the catalogue", () => {
  it("OPAC-3 browses a class, OPAC-6 downloads a citation, OPAC-8 stays free of a beacon until REP-5 has a token, BR-2 shows the branch, and ACCT-5 places a hold", async () => {
    const db = await database();
    await catalogue(db);
    const patron = await session(db, { token: "patron-token", email: "ada@example.org.nz", patronId: 1 });
    const app = createApp(db, { now: () => now });
    const browse = await app.request("http://example.org.nz/?lcc=B");
    const browseText = await browse.text();
    expect(browseText).toContain("Example title");
    expect(browseText).toContain("North Branch");
    const advanced = await app.request("http://example.org.nz/search");
    expect(await advanced.text()).toContain("Advanced search");
    const ris = await app.request("http://example.org.nz/records/1/citation.ris");
    expect(await ris.text()).toContain("TY  - BOOK");
    expect(ris.headers.get("content-disposition")).toContain('filename="example-title.ris"');
    const home = await app.request("http://example.org.nz/");
    expect(await home.text()).not.toContain("cloudflareinsights");
    await db.run("insert into settings (key, value) values ('analytics_token', 'exampletoken')");
    const beacon = await app.request("http://example.org.nz/");
    expect(await beacon.text()).toContain("static.cloudflareinsights.com");
    await db.run("insert into loan_rules (patron_category, item_type, loan_days, renewals, renewal_days, holds_allowed) values ('*', '*', 21, 2, 21, 5)");
    const hold = await app.request("http://example.org.nz/records/1/holds", {
      method: "POST",
      headers: { cookie: patron.cookie, "content-type": "application/x-www-form-urlencoded" },
      body: `csrf=${patron.csrf}&pickup=NORTH`,
      redirect: "manual",
    });
    expect(hold.status).toBe(302);
    const queued = await db.get<{ n: number }>("select count(*) as n from holds where status = 'queued'");
    expect(queued?.n).toBe(1);
  });

  it("ACCT-5 reserves from search results and from a record with a copy on the shelf, once, and only when signed in", async () => {
    const db = await database();
    await catalogue(db);
    await db.run("insert into loan_rules (patron_category, item_type, loan_days, renewals, renewal_days, holds_allowed) values ('*', '*', 21, 2, 21, 5)");
    const patron = await session(db, { token: "patron-token", email: "ada@example.org.nz", patronId: 1 });
    const app = createApp(db, { now: () => now });

    const signedOut = await (await app.request("http://example.org.nz/?q=Example")).text();
    expect(signedOut).toContain("Example title");
    expect(signedOut).not.toContain('action="/records/1/holds"');
    const outRecord = await (await app.request("http://example.org.nz/records/1")).text();
    expect(outRecord).not.toContain('action="/records/1/holds"');
    expect(outRecord).not.toContain("Sign in to reserve");

    const results = await (await app.request("http://example.org.nz/?q=Example", { headers: { cookie: patron.cookie } })).text();
    expect(results).toContain('action="/records/1/holds"');
    expect(results).toContain('name="pickup" value="NORTH"');
    expect(results).toContain('name="next" value="/?q=Example"');
    const record = await (await app.request("http://example.org.nz/records/1", { headers: { cookie: patron.cookie } })).text();
    expect(record).toContain('action="/records/1/holds"');

    const placed = await app.request("http://example.org.nz/records/1/holds", {
      method: "POST",
      headers: { cookie: patron.cookie, "content-type": "application/x-www-form-urlencoded" },
      body: `csrf=${patron.csrf}&pickup=NORTH&next=${encodeURIComponent("/?q=Example")}`,
      redirect: "manual",
    });
    expect(placed.status).toBe(302);
    expect(placed.headers.get("location")).toBe("/?q=Example");
    const flashCookie = (placed.headers.get("set-cookie") ?? "").match(/flash=[^;]*/)?.[0] ?? "";
    const back = await (await app.request("http://example.org.nz/?q=Example", { headers: { cookie: `${patron.cookie}; ${flashCookie}` } })).text();
    expect(back).toContain("Reserved for pickup at North Branch");
    expect(back).toContain("On hold for you");
    expect(back).not.toContain('action="/records/1/holds"');
    const heldRecord = await (await app.request("http://example.org.nz/records/1", { headers: { cookie: patron.cookie } })).text();
    expect(heldRecord).toContain("On hold for you");

    const again = await app.request("http://example.org.nz/records/1/holds", {
      method: "POST",
      headers: { cookie: patron.cookie, "content-type": "application/x-www-form-urlencoded" },
      body: `csrf=${patron.csrf}&pickup=NORTH`,
      redirect: "manual",
    });
    expect(again.status).toBe(400);
    await db.run("update holds set status = 'cancelled'");
    const offsite = await app.request("http://example.org.nz/records/1/holds", {
      method: "POST",
      headers: { cookie: patron.cookie, "content-type": "application/x-www-form-urlencoded" },
      body: `csrf=${patron.csrf}&pickup=NORTH&next=${encodeURIComponent("//evil.example")}`,
      redirect: "manual",
    });
    expect(offsite.status).toBe(302);
    expect(offsite.headers.get("location")).toBe("/records/1");
    const count = await db.get<{ n: number }>("select count(*) as n from holds");
    expect(count?.n).toBe(2);
  });

  it("CAT-9 lists a missing call number, CAT-11 records a deletion, CAT-13 restores a revision, CAT-14 lists changes, and REP-3 keeps a staff list", async () => {
    const db = await database();
    await catalogue(db);
    const staff = await session(db, { token: "staff-token", email: "staff@example.org.nz", role: "admin" });
    const app = createApp(db, { now: () => now });
    const history = await app.request("http://example.org.nz/staff/records/1/history", { headers: { cookie: staff.cookie } });
    expect(await history.text()).toContain("Restore this version");
    const list = await app.request("http://example.org.nz/staff/lists", {
      method: "POST",
      headers: { cookie: staff.cookie, "content-type": "application/x-www-form-urlencoded" },
      body: `csrf=${staff.csrf}&name=Display`,
      redirect: "manual",
    });
    expect(list.status).toBe(302);
    const added = await app.request("http://example.org.nz/staff/lists/1", {
      method: "POST",
      headers: { cookie: staff.cookie, "content-type": "application/x-www-form-urlencoded" },
      body: `csrf=${staff.csrf}&record=1`,
      redirect: "manual",
    });
    expect(added.status).toBe(302);
    const empty = await insertRecord(db, marcFromQuickForm({
      title: "Empty title",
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
      lcClass: "BS1",
      lcCutter: ".A1",
      dewey: "",
    }), { now: now.toISOString(), actor: "test", source: "staff edit" });
    await insertItem(db, {
      recordId: empty,
      homeBranch: "NORTH",
      currentBranch: "NORTH",
      barcode: "2026-0099",
      callNumber: "",
      itemType: "BOOK",
      now: now.toISOString(),
      actor: "test",
    });
    const missing = await app.request("http://example.org.nz/staff/call-numbers", { headers: { cookie: staff.cookie } });
    const missingText = await missing.text();
    expect(missingText).toContain("2026-0099");
    expect(missingText).toContain("Empty title");
    await db.run("delete from items where barcode = ?", ["2026-0099"]);
    const removed = await app.request(`http://example.org.nz/staff/records/${empty}/delete`, {
      method: "POST",
      headers: { cookie: staff.cookie, "content-type": "application/x-www-form-urlencoded" },
      body: `csrf=${staff.csrf}`,
      redirect: "manual",
    });
    expect(removed.status).toBe(302);
    const revision = await db.get<{ n: number }>("select count(*) as n from revisions where action = 'delete' and entity_type = 'records'");
    expect(revision?.n).toBe(1);
    const changes = await app.request("http://example.org.nz/staff/changes", { headers: { cookie: staff.cookie } });
    expect(await changes.text()).toContain("delete");
  });

  it("KIOSK-2 locks a device, KIOSK-3 links the app, KIOSK-4 waits two minutes, KIOSK-5 shows a keyboard, KIOSK-6 points to the desk, PWA-3 and PWA-7 cache the shell, and SCAN-1 and SCAN-2 load a same-origin scanner", async () => {
    const db = await database();
    const staff = await session(db, { token: "staff-token", email: "staff@example.org.nz", role: "admin" });
    const app = createApp(db, { now: () => now });
    const registered = await app.request("http://example.org.nz/staff/kiosks", {
      method: "POST",
      headers: { cookie: staff.cookie, "content-type": "application/x-www-form-urlencoded" },
      body: `csrf=${staff.csrf}&name=Desk&branch=NORTH`,
    });
    const text = await registered.text();
    const token = text.match(/\/kiosk\/claim\?token=([0-9a-f]+)/)?.[1];
    expect(token).toBeTruthy();
    const claim = await app.request(`http://example.org.nz/kiosk/claim?token=${token}`, { redirect: "manual" });
    const cookie = claim.headers.getSetCookie().find((value) => value.startsWith("kiosk="))?.split(";")[0] ?? "";
    expect(cookie).toContain("kiosk=");
    const locked = await app.request("http://example.org.nz/account", { headers: { cookie }, redirect: "manual" });
    expect(locked.status).toBe(302);
    expect(locked.headers.get("location")).toBe("/kiosk");
    const kiosk = await app.request("http://example.org.nz/kiosk.js");
    expect(await kiosk.text()).toContain("90000");
    const screen = await app.request("http://example.org.nz/kiosk");
    const screenText = await screen.text();
    expect(screenText).toContain("Borrow with your phone");
    expect(screenText).toContain("data-key");
    expect(screenText).toContain("Point your phone");
    const worker = await app.request("http://example.org.nz/sw.js");
    const workerText = await worker.text();
    expect(workerText).toContain("/account");
    expect(workerText).toContain("sign-out");
    const scan = await app.request("http://example.org.nz/scan.js");
    const scanText = await scan.text();
    expect(scanText).toContain("/scan-detector.js");
    expect(scanText).toContain("wasm");
    expect(scanText).not.toContain("cdn");
    const loader = readFileSync(fileURLToPath(new URL("../../public/scan-detector.js", import.meta.url)), "utf8");
    expect(loader).toContain("Apple");
    expect(loader).toContain("/vendor/barcode-detector.js");
    expect(loader).toContain("mod.ready");
    const detector = readFileSync(fileURLToPath(new URL("../../public/vendor/barcode-detector.js", import.meta.url)), "utf8");
    expect(detector).toContain("zxing_reader.wasm");
    expect(detector).toContain("prepareZXingModule");
    expect(detector).toContain("fireImmediately");
    expect(detector).not.toMatch(/async detect\(\)\s*\{\s*return \[\];/);
    expect(workerText).toContain(".wasm");
    expect(workerText).toContain("/vendor/");
    expect(workerText).not.toContain("/vendor/zxing_reader.wasm");
    const home = await app.request("http://example.org.nz/");
    const csp = home.headers.get("content-security-policy") ?? "";
    expect(csp).toContain("wasm-unsafe-eval");
    expect(csp).toContain("unsafe-eval");
    expect(csp).toContain("blob:");
  });

  it("ADM-1 saves a setting, ADM-2 adds staff, ADM-3 filters the audit, AUTH-5 opens the name file, BR-5 lists items away, BR-6 filters a report, COPY-5 starts from an ISBN, NOTE-3 saves a template, NOTE-4 lists a failed send, LBL-8 shows a ruler, REP-6 records a search, REP-7 lists it, and CIRC-9 shows the audit", async () => {
    const db = await database();
    await catalogue(db);
    const staff = await session(db, { token: "staff-token", email: "staff@example.org.nz", role: "admin" });
    const app = createApp(db, { now: () => now });
    await app.request("http://example.org.nz/?q=example");
    const analytics = await app.request("http://example.org.nz/staff/analytics", { headers: { cookie: staff.cookie } });
    expect(await analytics.text()).toContain("example");
    const setting = await app.request("http://example.org.nz/staff/settings", {
      method: "POST",
      headers: { cookie: staff.cookie, "content-type": "application/x-www-form-urlencoded" },
      body: `csrf=${staff.csrf}&library_name=Example%20Library`,
      redirect: "manual",
    });
    expect(setting.status).toBe(302);
    const secret = await app.request("http://example.org.nz/staff/settings", {
      method: "POST",
      headers: { cookie: staff.cookie, "content-type": "application/x-www-form-urlencoded" },
      body: `csrf=${staff.csrf}&key=vapid_private_key&value=nope`,
    });
    expect(secret.status).toBe(400);
    const user = await app.request("http://example.org.nz/staff/users", {
      method: "POST",
      headers: { cookie: staff.cookie, "content-type": "application/x-www-form-urlencoded" },
      body: `csrf=${staff.csrf}&email=ada@example.org.nz&role=staff&branch=NORTH`,
      redirect: "manual",
    });
    expect(user.status).toBe(302);
    const template = await app.request("http://example.org.nz/staff/notices/templates/digest", {
      method: "POST",
      headers: { cookie: staff.cookie, "content-type": "application/x-www-form-urlencoded" },
      body: `csrf=${staff.csrf}&action=save&subject=Due&body=${encodeURIComponent("{{patron.first_name}}")}`,
      redirect: "manual",
    });
    expect(template.status).toBe(302);
    await app.request("http://example.org.nz/staff/checkout", {
      method: "POST",
      headers: { cookie: staff.cookie, "content-type": "application/x-www-form-urlencoded" },
      body: `csrf=${staff.csrf}&patron=1&barcode=2026-0001`,
    });
    const audit = await app.request("http://example.org.nz/staff/audit?action=checkout", { headers: { cookie: staff.cookie } });
    expect(await audit.text()).toContain("checkout");
    await db.run("insert into notices (patron_id, kind, body, sent_at, status, error) values (1, 'digest', 'hello', ?, 'failed', 'email service is not configured')", [now.toISOString()]);
    const home = await app.request("http://example.org.nz/staff", { headers: { cookie: staff.cookie } });
    expect(await home.text()).toContain("notice failed");
    const away = await app.request("http://example.org.nz/staff/items/away", { headers: { cookie: staff.cookie } });
    expect(away.status).toBe(200);
    const reports = await app.request("http://example.org.nz/staff/reports?branch=NORTH", { headers: { cookie: staff.cookie } });
    expect(await reports.text()).toContain("Book");
    const copy = await app.request("http://example.org.nz/staff/copy", { headers: { cookie: staff.cookie } });
    expect(await copy.text()).toContain("An ISBN goes straight");
    const names = await app.request("http://example.org.nz/staff/authorities/import", { headers: { cookie: staff.cookie } });
    expect(await names.text()).toContain("Name Authority File");
    const ruler = await app.request("http://example.org.nz/staff/labels/test", { headers: { cookie: staff.cookie } });
    expect(await ruler.text()).toContain("20");
  });

  it("PWA-2 shows loans, PWA-4 stores a reminder, PWA-5 marks the overdue count, PWA-6 SCAN-4 and SCAN-5 open the scanner, PWA-8 and PWA-9 show phone buttons, PWA-11 names the holds shelf, and PWA-12 records the phone", async () => {
    const db = await database();
    await catalogue(db);
    await db.run("insert into loan_rules (patron_category, item_type, loan_days, renewals, renewal_days, max_loans) values ('*', '*', 21, 2, 21, 20)");
    const patron = await session(db, { token: "patron-token", email: "ada@example.org.nz", patronId: 1 });
    const app = createApp(db, { now: () => now });
    const account = await app.request("http://example.org.nz/account", { headers: { cookie: patron.cookie } });
    const html = await account.text();
    expect(html).toContain("Scan to borrow");
    expect(html).toContain("data-overdue");
    expect(html).not.toContain('href="/auth"');
    const scan = await app.request("http://example.org.nz/account/scan", { headers: { cookie: patron.cookie } });
    const scanHtml = await scan.text();
    expect(scanHtml).toContain("Type the barcode");
    expect(scanHtml).toContain("Start camera");
    expect(scanHtml).toContain('action="/"');
    expect(scanHtml).not.toContain('href="/auth"');
    const borrow = await app.request("http://example.org.nz/account/scan?mode=borrow", { headers: { cookie: patron.cookie } });
    const borrowHtml = await borrow.text();
    expect(borrowHtml).toContain('action="/app/checkout"');
    expect(borrowHtml).toContain('name="barcode"');
    expect(borrowHtml).toContain("Scan to borrow");
    expect(borrowHtml).toContain("Start camera");
    expect(borrow.headers.get("content-security-policy") ?? "").toContain("wasm-unsafe-eval");
    const ret = await app.request("http://example.org.nz/account/scan?mode=return", { headers: { cookie: patron.cookie } });
    const retHtml = await ret.text();
    expect(retHtml).toContain('action="/app/checkin"');
    expect(retHtml).toContain('name="branch"');
    expect(retHtml).toContain("Where are you returning it?");
    const push = await app.request("http://example.org.nz/account/push", {
      method: "POST",
      headers: { cookie: patron.cookie, "content-type": "application/x-www-form-urlencoded" },
      body: `csrf=${patron.csrf}&endpoint=${encodeURIComponent("https://example.org.nz/push/1")}&p256dh=abc&auth=def`,
      redirect: "manual",
    });
    expect(push.status).toBe(302);
    const checkout = await app.request("http://example.org.nz/app/checkout", {
      method: "POST",
      headers: { cookie: patron.cookie, "content-type": "application/x-www-form-urlencoded" },
      body: `csrf=${patron.csrf}&barcode=2026-0001`,
      redirect: "manual",
    });
    expect(checkout.status).toBe(302);
    const audit = await db.get<{ actor_type: string }>("select actor_type from audit_log where action = 'checkout'");
    expect(audit?.actor_type).toBe("patron phone");
    await db.run("insert into patrons (card_number, surname, first_name, category, email, status) values ('C0002', 'Other', 'Bea', 'STUDENT', 'bea@example.org.nz', 'active')");
    await db.run("insert into holds (record_id, patron_id, pickup_branch, placed_at, status) values (1, 2, 'NORTH', ?, 'queued')", [now.toISOString()]);
    const returned = await app.request("http://example.org.nz/app/checkin", {
      method: "POST",
      headers: { cookie: patron.cookie, "content-type": "application/x-www-form-urlencoded" },
      body: `csrf=${patron.csrf}&branch=NORTH&barcode=2026-0001`,
      redirect: "manual",
    });
    expect(returned.status).toBe(302);
    expect(returned.headers.get("set-cookie") ?? "").toMatch(/flash=.*holds/i);
  });

  it("BR-1 keeps both branches, CAT-4 stores the copy fields, COPY-4 reads a source, LBL-3 saves a template, LBL-4 queues a label, REF-4 refuses a hold, REF-5 counts a use, REF-6 filters stocktake, TOPIC-2 suggests a heading, TOPIC-5 lists topics, and KOHA-5 exports patron columns", async () => {
    const db = await database();
    await catalogue(db);
    await db.run("update items set not_for_loan = 1 where id = 1");
    await db.run("insert into loan_rules (patron_category, item_type, loan_days, renewals, renewal_days, holds_allowed) values ('*', '*', 21, 2, 21, 5)");
    const patron = await session(db, { token: "patron-token", email: "ada@example.org.nz", patronId: 1 });
    const staff = await session(db, { token: "staff-token", email: "staff@example.org.nz", role: "admin" });
    const app = createApp(db, { now: () => now });
    const hold = await app.request("http://example.org.nz/records/1/holds", {
      method: "POST",
      headers: { cookie: patron.cookie, "content-type": "application/x-www-form-urlencoded" },
      body: `csrf=${patron.csrf}&pickup=NORTH`,
    });
    expect(await hold.text()).toContain("library use only");
    const use = await app.request("http://example.org.nz/app/use", {
      method: "POST",
      headers: { cookie: patron.cookie, "content-type": "application/x-www-form-urlencoded" },
      body: `csrf=${patron.csrf}&barcode=2026-0001`,
      redirect: "manual",
    });
    expect(use.status).toBe(302);
    expect(use.headers.get("set-cookie") ?? "").toMatch(/flash=.*Use%20recorded/i);
    const uses = await db.get<{ n: number }>("select count(*) as n from local_uses");
    expect(uses?.n).toBe(1);
    const copy = await app.request("http://example.org.nz/staff/records/1/items", {
      method: "POST",
      headers: { cookie: staff.cookie, "content-type": "application/x-www-form-urlencoded" },
      body: `csrf=${staff.csrf}&branch=NORTH&barcode=2026-0002&callNumber=BS2095&itemType=BOOK&collection=REF&location=DESK&enumchron=v.1&notForLoan=0`,
      redirect: "manual",
    });
    expect(copy.status).toBe(302);
    const stored = await db.get<{ collection: string; location: string; home_branch: string; current_branch: string }>(
      "select collection, location, home_branch, current_branch from items where barcode = '2026-0002'",
    );
    expect(stored).toMatchObject({ collection: "REF", location: "DESK", home_branch: "NORTH", current_branch: "NORTH" });
    const queued = await app.request("http://example.org.nz/staff/labels/queue", {
      method: "POST",
      headers: { cookie: staff.cookie, "content-type": "application/x-www-form-urlencoded" },
      body: `csrf=${staff.csrf}&barcode=2026-0002`,
      redirect: "manual",
    });
    expect(queued.status).toBe(302);
    await db.run("insert into settings (key, value) values ('copy_sources', ?)", [JSON.stringify([{ name: "Example", baseUrl: "https://example.org.nz/sru", isbnIndex: "bath.isbn", titleIndex: "bath.title", authorIndex: "bath.author", schema: "marcxml" }])]);
    const called: string[] = [];
    const sourced = createApp(db, {
      now: () => now,
      fetch: async (input) => {
        called.push(String(input));
        return new Response("<records></records>");
      },
    });
    await sourced.request("http://example.org.nz/staff/copy?q=9780306406157", { headers: { cookie: staff.cookie } });
    expect(called.some((url) => url.startsWith("https://example.org.nz/sru"))).toBe(true);
    const stock = await app.request("http://example.org.nz/staff/stocktake?since=2020-01-01&reference=1", { headers: { cookie: staff.cookie } });
    expect(await stock.text()).toContain("2026-0001");
    const topics = await app.request("http://example.org.nz/staff/topics", { headers: { cookie: staff.cookie } });
    expect(await topics.text()).toContain("Topics");
    const template = await app.request("http://example.org.nz/staff/labels/templates", {
      method: "POST",
      headers: { cookie: staff.cookie, "content-type": "application/x-www-form-urlencoded" },
      body: `csrf=${staff.csrf}&name=spine&width=20&height=40`,
      redirect: "manual",
    });
    expect(template.status).toBe(302);
    const suggested = createApp(db, {
      now: () => now,
      fetch: async () => Response.json(["theology", ["Theology"]]),
    });
    const ideas = await suggested.request("http://example.org.nz/staff/topics/suggest?q=theology", { headers: { cookie: staff.cookie } });
    expect(await ideas.json()).toContain("Theology");
    const csv = await app.request("http://example.org.nz/staff/export/patrons.csv", { headers: { cookie: staff.cookie } });
    expect(await csv.text()).toContain("cardnumber,surname,firstname");
    const koha = await app.request("http://example.org.nz/staff/koha", { headers: { cookie: staff.cookie } });
    expect(await koha.text()).toContain("not confirmed");
  });
  it("ADM-2 lists staff accounts and deactivates one, ending its staff session", async () => {
    const db = await database();
    const admin = await session(db, { token: "admin-token", email: "admin@example.org.nz", role: "admin" });
    await session(db, { token: "ada-token", email: "ada@example.org.nz", role: "staff" });
    await db.run("insert into staff_users (email, name, role, active) values ('admin@example.org.nz', '', 'admin', 1), ('ada@example.org.nz', '', 'staff', 1)");
    const app = createApp(db, { now: () => now });
    const page = await (await app.request("http://example.org.nz/staff/users", { headers: { cookie: admin.cookie } })).text();
    expect(page).toContain("ada@example.org.nz");
    expect(page).toContain("Add a staff member");
    expect(page).toContain("Deactivate");
    const off = await app.request("http://example.org.nz/staff/users/ada%40example.org.nz/active", {
      method: "POST",
      headers: { cookie: admin.cookie, "content-type": "application/x-www-form-urlencoded" },
      body: `csrf=${admin.csrf}&active=0`,
      redirect: "manual",
    });
    expect(off.status).toBe(302);
    expect(await db.get("select active from staff_users where email = 'ada@example.org.nz'")).toEqual({ active: 0 });
    expect(await db.get("select staff_role from sessions where email = 'ada@example.org.nz'")).toEqual({ staff_role: null });
    const self = await app.request("http://example.org.nz/staff/users/admin%40example.org.nz/active", {
      method: "POST",
      headers: { cookie: admin.cookie, "content-type": "application/x-www-form-urlencoded" },
      body: `csrf=${admin.csrf}&active=0`,
    });
    expect(self.status).toBe(400);
  });
  it("ADM-2 makes a borrower staff from the borrower page", async () => {
    const db = await database();
    const admin = await session(db, { token: "admin-token", email: "admin@example.org.nz", role: "admin" });
    const desk = await session(db, { token: "desk-token", email: "desk@example.org.nz", role: "staff" });
    const { lastId } = await db.run("insert into patrons (card_number, surname, first_name, category, email, status) values ('9001', 'Lovelace', 'Ada', 'PT', 'Ada@Example.org.nz', 'active')");
    const app = createApp(db, { now: () => now });
    expect(await (await app.request(`http://example.org.nz/staff/patrons/${lastId}`, { headers: { cookie: desk.cookie } })).text()).not.toContain("Make staff");
    expect(await (await app.request(`http://example.org.nz/staff/patrons/${lastId}`, { headers: { cookie: admin.cookie } })).text()).toContain("Make staff");
    const made = await app.request("http://example.org.nz/staff/users", {
      method: "POST",
      headers: { cookie: admin.cookie, "content-type": "application/x-www-form-urlencoded" },
      body: `csrf=${admin.csrf}&email=ada%40example.org.nz&role=staff&branch=&next=%2Fstaff%2Fpatrons%2F${lastId}`,
      redirect: "manual",
    });
    expect(made.headers.get("location")).toBe(`/staff/patrons/${lastId}`);
    const page = await (await app.request(`http://example.org.nz/staff/patrons/${lastId}`, { headers: { cookie: admin.cookie } })).text();
    expect(page).toContain("Update staff access");
    const away = await app.request("http://example.org.nz/staff/users", {
      method: "POST",
      headers: { cookie: admin.cookie, "content-type": "application/x-www-form-urlencoded" },
      body: `csrf=${admin.csrf}&email=ada%40example.org.nz&role=staff&next=https%3A%2F%2Fevil.example`,
      redirect: "manual",
    });
    expect(away.headers.get("location")).toBe("/staff/users");
  });
  it("PAT-1 lists borrowers by surname then first name, shown first name first", async () => {
    const db = await database();
    const desk = await session(db, { token: "desk-token", email: "desk@example.org.nz", role: "staff" });
    await db.run(`insert into patrons (card_number, surname, first_name, preferred_name, category, email, status) values
      ('9001', 'turing', 'Alan', '', 'PT', 'a@example.org.nz', 'active'),
      ('9002', 'Lovelace', 'Augusta', 'Ada', 'PT', 'b@example.org.nz', 'active'),
      ('9003', 'Lovelace', 'Byron', '', 'PT', 'c@example.org.nz', 'active')`);
    const app = createApp(db, { now: () => now });
    const page = await (await app.request("http://example.org.nz/staff/patrons", { headers: { cookie: desk.cookie } })).text();
    const ada = page.indexOf("Ada Lovelace");
    const byron = page.indexOf("Byron Lovelace");
    const alan = page.indexOf("Alan turing");
    expect(ada).toBeGreaterThan(-1);
    expect(ada).toBeLessThan(byron);
    expect(byron).toBeLessThan(alan);
  });
});
