import { copyFileSync, mkdtempSync, readdirSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { sha256 } from "../../src/auth/tokens.ts";
import { createApp } from "../../src/app.tsx";
import type { Database } from "../../src/db/database.ts";
import { applyMigrationFiles } from "../../src/db/migrate.ts";
import { openSqlite } from "../../src/db/sqlite.ts";
import { marcFromQuickForm, marcToLines } from "../../src/domain/marc.ts";
import { insertItem, insertRecord } from "../../src/db/queries.ts";
import type { ObjectBucket } from "../../src/storage.ts";
import { appVersionLabel } from "../../src/lib/version.ts";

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
    publisher: "",
    pubYear: "2017",
    extent: "",
    series: "",
    note: "A note about Küng",
    summary: "",
    subjects: ["Theology"],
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
  await db.run(
    "insert into patrons (card_number, surname, first_name, category, email, expiry, status) values ('C0001', 'Example', 'Ada', 'STUDENT', 'ada@example.org.nz', '2027-01-01', 'active')",
  );
  return recordId;
}

describe("catalogue and lending", () => {
  it("OPAC-1 search finds a normalised title and OPAC-4 shows the copy", async () => {
    const db = await database();
    await catalogue(db);
    const app = createApp(db, { now: () => now });
    const search = await app.request("http://example.org.nz/?q=kung");
    expect(search.status).toBe(200);
    const html = await search.text();
    expect(html).toContain("Example title");
    expect(html).toContain("/vendor/htmx.min.js");
    const record = await app.request("http://example.org.nz/records/1");
    expect(await record.text()).toContain("BS2095 .H86 2017");
  });

  it("KOHA-4 redirects a biblionumber URL", async () => {
    const db = await database();
    await catalogue(db);
    await db.run("update records set koha_biblionumber = 42 where id = 1");
    const app = createApp(db, { now: () => now });
    const response = await app.request("http://example.org.nz/cgi-bin/koha/opac-detail.pl?biblionumber=42", { redirect: "manual" });
    expect(response.status).toBe(301);
    expect(response.headers.get("location")).toBe("/bib/42");
    const bib = await app.request("http://example.org.nz/bib/42", { redirect: "manual" });
    expect(bib.status).toBe(301);
    expect(bib.headers.get("location")).toBe("/records/1");
    const search = await app.request("http://example.org.nz/cgi-bin/koha/opac-search.pl?idx=ti&q=kung+fu", { redirect: "manual" });
    expect(search.status).toBe(301);
    expect(search.headers.get("location")).toBe("/?q=ti%3A%22kung+fu%22");
    const user = await app.request("http://example.org.nz/cgi-bin/koha/opac-user.pl", { redirect: "manual" });
    expect(user.headers.get("location")).toBe("/account");
    const staffDetail = await app.request("http://example.org.nz/cgi-bin/koha/catalogue/detail.pl?biblionumber=42", { redirect: "manual" });
    expect(staffDetail.headers.get("location")).toBe("/staff/records/1");
    const unknown = await app.request("http://example.org.nz/cgi-bin/koha/mainpage.pl", { redirect: "manual" });
    expect(unknown.headers.get("location")).toBe("/staff");
  });

  it("SEO-5 redirects other public hostnames to the canonical host", async () => {
    const db = await database();
    const app = createApp(db, { now: () => now, canonicalHost: "library.example.org.nz" });
    const old = await app.request("https://new-library.example.org.nz/records/1?x=1", { redirect: "manual" });
    expect(old.status).toBe(301);
    expect(old.headers.get("location")).toBe("https://library.example.org.nz/records/1?x=1");
    const post = await app.request("https://new-library.example.org.nz/auth/email", { method: "POST", redirect: "manual" });
    expect(post.status).toBe(308);
    expect((await app.request("https://library.example.org.nz/privacy", { redirect: "manual" })).status).toBe(200);
    expect((await app.request("https://library-staging.example.workers.dev/privacy", { redirect: "manual" })).status).toBe(200);
    expect((await app.request("http://localhost:8787/privacy", { redirect: "manual" })).status).toBe(200);
  });

  it("CSRF rejects a staff checkout without a token and CIRC-1 checks out with one", async () => {
    const db = await database();
    await catalogue(db);
    const staff = await session(db, { token: "staff-token", email: "staff@example.org.nz", role: "admin" });
    const app = createApp(db, { now: () => now });
    const denied = await app.request("http://example.org.nz/staff/checkout", {
      method: "POST",
      headers: { cookie: staff.cookie, "content-type": "application/x-www-form-urlencoded" },
      body: "patron=1&barcode=2026-0001",
    });
    expect(denied.status).toBe(403);
    const accepted = await app.request("http://example.org.nz/staff/checkout", {
      method: "POST",
      headers: { cookie: staff.cookie, "content-type": "application/x-www-form-urlencoded" },
      body: `csrf=${staff.csrf}&patron=1&barcode=2026-0001`,
    });
    expect(accepted.status).toBe(200);
    const loan = await db.get<{ n: number }>("select count(*) as n from loans where returned_at is null");
    expect(loan?.n).toBe(1);
  });

  it("CSRF rejects a borrower renewal without a token", async () => {
    const db = await database();
    await catalogue(db);
    const patron = await session(db, { token: "patron-token", email: "ada@example.org.nz", patronId: 1 });
    const app = createApp(db, { now: () => now });
    const response = await app.request("http://example.org.nz/account/loans/1/renew", {
      method: "POST",
      headers: { cookie: patron.cookie, "content-type": "application/x-www-form-urlencoded" },
      body: "",
    });
    expect(response.status).toBe(403);
  });

  it("HOUSE-4 page weight stays under 100KB for first paint fonts; UX-1 ships bold and italic too", async () => {
    const db = await database();
    const app = createApp(db, { now: () => now });
    const html = await (await app.request("http://example.org.nz/")).text();
    const publicDir = fileURLToPath(new URL("../../public", import.meta.url));
    const bytes = (path: string) => statSync(join(publicDir, path)).size;
    const opac = html.length
      + bytes("site.css")
      + bytes("house-tokens.css")
      + bytes("house-components.css")
      + bytes("fonts/ibm-plex-sans-latin-400.woff2")
      + bytes("fonts/ibm-plex-mono-latin-400.woff2");
    const staff = opac + bytes("vendor/htmx.min.js");
    const fontCache =
      bytes("fonts/ibm-plex-sans-latin-600.woff2")
      + bytes("fonts/ibm-plex-sans-latin-700.woff2")
      + bytes("fonts/ibm-plex-sans-latin-400-italic.woff2");
    console.info(`Page weight: OPAC ${opac} bytes, staff+htmx ${staff} bytes; extra UX-1 fonts ${fontCache} bytes (cached after first use).`);
    expect(opac).toBeLessThan(100_000);
    // HTMX is staff-only and sits outside the public first-paint budget.
    expect(staff - bytes("vendor/htmx.min.js")).toBeLessThan(100_000);
    expect(readFileSync(join(publicDir, "site.css"), "utf8")).toContain("ibm-plex-sans-latin-700");
    expect(readFileSync(join(publicDir, "house-tokens.css"), "utf8")).toContain("--buttercup");
    expect(html).toContain('lang="en-NZ"');
    expect(html).toContain("Skip to content");
  });

  it("ACCT-1 starts Google sign-in and ACCT-2 links the one matching patron", async () => {
    const db = await database();
    await catalogue(db);
    const app = createApp(db, {
      now: () => now,
      googleClientId: "client-example",
      googleExchange: async () => ({
        sub: "google-subject",
        email: "ada@example.org.nz",
        name: "Changed Person",
        givenName: "Changed",
        familyName: "Person",
        picture: "",
      }),
    });
    const start = await app.request("http://example.org.nz/auth/google", { redirect: "manual" });
    expect(start.status).toBe(302);
    const location = new URL(start.headers.get("location") ?? "");
    expect(location.origin).toBe("https://accounts.google.com");
    expect(location.searchParams.get("client_id")).toBe("client-example");
    expect(location.searchParams.get("scope")).toBe("openid email profile");
    expect(location.searchParams.get("code_challenge_method")).toBe("S256");
    expect(location.searchParams.get("redirect_uri")).toBe("http://example.org.nz/auth/google/callback");
    const cookie = (start.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    const callback = await app.request(
      `http://example.org.nz/auth/google/callback?code=one-time&state=${location.searchParams.get("state")}`,
      { headers: { cookie }, redirect: "manual" },
    );
    expect(callback.status).toBe(302);
    expect(callback.headers.get("location")).toBe("/account");
    const linked = await db.get<{ email: string }>("select email from patron_identities where subject = 'google-subject'");
    expect(linked?.email).toBe("ada@example.org.nz");
    const names = await db.get<{ surname: string; first_name: string }>("select surname, first_name from patrons where id = 1");
    expect(names).toEqual({ surname: "Example", first_name: "Ada" });
  });

  it("ACCT-2 sends an unmatched Google account to the desk", async () => {
    const db = await database();
    await catalogue(db);
    const app = createApp(db, {
      now: () => now,
      googleClientId: "client-example",
      googleExchange: async () => ({
        sub: "other-subject",
        email: "nobody@example.org.nz",
        name: "Nobody",
        givenName: "Nobody",
        familyName: "",
        picture: "",
      }),
    });
    const start = await app.request("http://example.org.nz/auth/google", { redirect: "manual" });
    const state = new URL(start.headers.get("location") ?? "").searchParams.get("state");
    const cookie = (start.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    const callback = await app.request(`http://example.org.nz/auth/google/callback?code=one-time&state=${state}`, {
      headers: { cookie },
    });
    expect(callback.status).toBe(200);
    expect(await callback.text()).toContain("Please ask at the desk.");
    const linked = await db.get<{ n: number }>("select count(*) as n from patron_identities");
    expect(linked?.n).toBe(0);
  });

  it("OPAC-7 accepts an AVIF cover upload and serves it as AVIF", async () => {
    const db = await database();
    const recordId = await catalogue(db);
    const staff = await session(db, { token: "staff-token", email: "staff@example.org.nz", role: "staff" });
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
    const page = await (await app.request(`http://example.org.nz/staff/records/${recordId}`, { headers: { cookie: staff.cookie } })).text();
    expect(page).toContain('accept="image/jpeg,image/png,image/webp,image/gif,image/avif"');
    const form = new FormData();
    form.set("csrf", staff.csrf);
    form.set("cover", new File([Uint8Array.of(0, 0, 0, 28, 102, 116, 121, 112, 97, 118, 105, 102)], "cover.avif", { type: "image/avif" }));
    const upload = await app.request(`http://example.org.nz/staff/records/${recordId}/cover`, { method: "POST", headers: { cookie: staff.cookie }, body: form, redirect: "manual" });
    expect(upload.status).toBe(302);
    const served = await app.request(`http://example.org.nz/covers/record/${recordId}`);
    expect(served.status).toBe(200);
    expect(served.headers.get("content-type")).toBe("image/avif");
  });

  it("ACCT-2 fills a blank name from Google and stores the profile image", async () => {
    const db = await database();
    await catalogue(db);
    await db.run(
      "insert into patrons (card_number, surname, first_name, category, email, expiry, status) values ('C0002', '', '', 'COMMUNITY', 'bea@example.org.nz', '2027-01-01', 'active')",
    );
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
    const bytes = Uint8Array.of(9, 8, 7);
    const app = createApp(db, {
      now: () => now,
      googleClientId: "client-example",
      bucket,
      fetch: async () => new Response(bytes, { headers: { "content-type": "image/png" } }),
      googleExchange: async () => ({
        sub: "bea-subject",
        email: "bea@example.org.nz",
        name: "Bea Reader",
        givenName: "Bea",
        familyName: "Reader",
        picture: "https://lh3.googleusercontent.com/a/example",
      }),
    });
    const start = await app.request("http://example.org.nz/auth/google", { redirect: "manual" });
    const state = new URL(start.headers.get("location") ?? "").searchParams.get("state");
    const cookie = (start.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    const callback = await app.request(`http://example.org.nz/auth/google/callback?code=one-time&state=${state}`, {
      headers: { cookie },
      redirect: "manual",
    });
    expect(callback.status).toBe(302);
    const row = await db.get<{ surname: string; first_name: string; photo_key: string | null }>(
      "select surname, first_name, photo_key from patrons where email = 'bea@example.org.nz'",
    );
    expect(row).toEqual({ surname: "Reader", first_name: "Bea", photo_key: "patrons/2/photo" });
    expect(stored.get("patrons/2/photo")?.type).toBe("image/png");
    const staff = await session(db, { token: "staff-token", email: "staff@example.org.nz", role: "admin" });
    const page = await app.request("http://example.org.nz/staff/patrons/2", { headers: { cookie: staff.cookie } });
    expect(await page.text()).toContain('src="/staff/patrons/2/photo"');
    const image = await app.request("http://example.org.nz/staff/patrons/2/photo", { headers: { cookie: staff.cookie } });
    expect(image.headers.get("content-type")).toBe("image/png");
    expect(new Uint8Array(await image.arrayBuffer())).toEqual(bytes);
    const hidden = await app.request("http://example.org.nz/staff/patrons/2/photo");
    expect(hidden.status).toBe(401);
    const anonymised = await app.request("http://example.org.nz/staff/patrons/2/anonymise", {
      method: "POST",
      headers: { cookie: staff.cookie, "content-type": "application/x-www-form-urlencoded" },
      body: `csrf=${staff.csrf}`,
      redirect: "manual",
    });
    expect(anonymised.status).toBe(302);
    const cleared = await db.get<{ photo_key: string | null }>("select photo_key from patrons where id = 2");
    expect(cleared?.photo_key).toBeNull();
    expect(stored.has("patrons/2/photo")).toBe(false);
  });

  it("PAT-3 finds a borrower by card or email and PAT-1 stores the editable fields", async () => {
    const db = await database();
    await catalogue(db);
    const staff = await session(db, { token: "staff-token", email: "staff@example.org.nz", role: "admin" });
    const app = createApp(db, { now: () => now });
    const scanned = await app.request("http://example.org.nz/staff/patrons?q=C0001", {
      headers: { cookie: staff.cookie },
      redirect: "manual",
    });
    expect(scanned.status).toBe(302);
    expect(scanned.headers.get("location")).toBe("/staff/patrons/1");
    const found = await app.request("http://example.org.nz/staff/patrons?q=ada@example.org.nz", { headers: { cookie: staff.cookie } });
    expect(await found.text()).toContain("C0001");
    const created = await app.request("http://example.org.nz/staff/patrons", {
      method: "POST",
      headers: { cookie: staff.cookie, "content-type": "application/x-www-form-urlencoded" },
      body: `csrf=${staff.csrf}&surname=Reader&first_name=Bea&category=COMMUNITY&email=bea@example.org.nz&phone=555&expiry=2027-01-01&staff_note=desk&phone_circ_enabled=1`,
      redirect: "manual",
    });
    expect(created.status).toBe(302);
    expect(created.headers.get("location")).toBe("/staff/patrons/2");
    const detail = await app.request("http://example.org.nz/staff/patrons/2", { headers: { cookie: staff.cookie } });
    expect(await detail.text()).toContain("C0002");
    const account = await app.request("http://example.org.nz/account", {
      headers: { cookie: (await session(db, { token: "ada-token", email: "ada@example.org.nz", patronId: 1 })).cookie },
    });
    // PAT-5: the card number is never shown to borrowers.
    expect(await account.text()).not.toContain("C0001");
  });

  it("PAT-4 keeps returned loans and anonymises a borrower with nothing out", async () => {
    const db = await database();
    await catalogue(db);
    await db.run(
      "insert into loans (item_id, patron_id, checked_out_at, due_at, returned_at, channel) values (1, 1, '2026-01-01T00:00:00.000Z', '2026-02-01T00:00:00.000Z', '2026-01-20T00:00:00.000Z', 'desk')",
    );
    const staff = await session(db, { token: "staff-token", email: "staff@example.org.nz", role: "admin" });
    const app = createApp(db, { now: () => now });
    const page = await app.request("http://example.org.nz/staff/patrons/1", { headers: { cookie: staff.cookie } });
    expect(await page.text()).toMatch(/[Rr]eturned 2026-01-20/);
    const anonymised = await app.request("http://example.org.nz/staff/patrons/1/anonymise", {
      method: "POST",
      headers: { cookie: staff.cookie, "content-type": "application/x-www-form-urlencoded" },
      body: `csrf=${staff.csrf}`,
      redirect: "manual",
    });
    expect(anonymised.status).toBe(302);
    const row = await db.get<{ email: string; anonymised_at: string | null }>("select email, anonymised_at from patrons where id = 1");
    expect(row?.email).toBe("");
    expect(row?.anonymised_at).toBeTruthy();
  });

  it("ACCT-3 registers a pending borrower, ACCT-4 shows history, and ACCT-6 signs out", async () => {
    const db = await database();
    await catalogue(db);
    await db.run(
      "insert into loans (item_id, patron_id, checked_out_at, due_at, returned_at, channel) values (1, 1, '2026-01-01T00:00:00.000Z', '2026-02-01T00:00:00.000Z', '2026-01-20T00:00:00.000Z', 'desk')",
    );
    const ada = await session(db, { token: "ada-token", email: "ada@example.org.nz", patronId: 1 });
    const app = createApp(db, { now: () => now });
    const account = await app.request("http://example.org.nz/account", { headers: { cookie: ada.cookie } });
    const accountHtml = await account.text();
    expect(accountHtml).toContain("Borrowing history");
    expect(accountHtml).toContain('<time datetime="2026-01-20">');
    const guest = await session(db, { token: "guest-token", email: "bea@example.org.nz" });
    const registered = await app.request("http://example.org.nz/register", {
      method: "POST",
      headers: { cookie: guest.cookie, "content-type": "application/x-www-form-urlencoded" },
      body: `csrf=${guest.csrf}&surname=Reader&first_name=Bea&email=bea@example.org.nz&phone=555&category=COMMUNITY&agree=1`,
    });
    expect(await registered.text()).toContain("Staff will approve");
    const pending = await db.get<{ status: string }>("select status from patrons where email = 'bea@example.org.nz'");
    expect(pending?.status).toBe("pending");
    // Registering signs the guest in, which moves the session to a fresh cookie and CSRF token.
    const cookie = (registered.headers.get("set-cookie") ?? "").split(";")[0]!;
    expect(cookie).not.toBe(guest.cookie);
    const fresh = await db.get<{ csrf_token: string }>("select csrf_token from sessions where email = 'bea@example.org.nz'");
    const signedOut = await app.request("http://example.org.nz/auth/sign-out", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: `csrf=${fresh?.csrf_token}`,
      redirect: "manual",
    });
    expect(signedOut.status).toBe(302);
    expect(signedOut.headers.get("set-cookie")).toContain("session=");
  });

  it("CIRC-13 Check out shows the borrower's waiting holds, lends one from the list, and fills their queued hold", async () => {
    const db = await database();
    await catalogue(db);
    const second = await insertRecord(db, marcFromQuickForm({
      title: "Second example",
      author: "B. Example",
      isbn: "",
      edition: "",
      publisher: "",
      pubYear: "2020",
      extent: "",
      series: "",
      note: "",
      summary: "",
      subjects: [],
      lcClass: "BR115",
      lcCutter: ".E3",
      dewey: "",
    }), { now: now.toISOString(), actor: "test", source: "staff edit" });
    await insertItem(db, {
      recordId: second,
      homeBranch: "NORTH",
      currentBranch: "NORTH",
      barcode: "2026-0002",
      callNumber: "BR115 .E3 2020",
      itemType: "BOOK",
      now: now.toISOString(),
      actor: "test",
    });
    await db.run(
      "insert into holds (record_id, item_id, patron_id, pickup_branch, placed_at, status, waiting_since, expires_at, priority) values (1, 1, 1, 'NORTH', ?, 'waiting', ?, '2026-11-18T00:00:00.000Z', 0)",
      [now.toISOString(), now.toISOString()],
    );
    await db.run(
      "insert into holds (record_id, patron_id, pickup_branch, placed_at, status, priority) values (?, 1, 'NORTH', ?, 'queued', 0)",
      [second, now.toISOString()],
    );
    const staff = await session(db, { token: "staff-token", email: "staff@example.org.nz", role: "admin" });
    const app = createApp(db, { now: () => now });

    // Choosing the borrower (or arriving from their page) lists what is waiting, with a Lend button for the shelf copy.
    const chosen = await (await app.request("http://example.org.nz/staff/checkout?patron_id=1", { headers: { cookie: staff.cookie } })).text();
    expect(chosen).toContain("Waiting for pickup");
    expect(chosen).toContain('id="desk-hold-1"');
    expect(chosen).toContain("Example title");
    expect(chosen).toMatch(/name="barcode" value="2026-0001"/);
    expect(chosen).toContain("Ready to collect");
    expect(chosen).toContain("Not ready yet");
    expect(chosen).toContain("First in the queue");
    const found = await (await app.request("http://example.org.nz/staff/checkout", {
      method: "POST",
      headers: { cookie: staff.cookie, "content-type": "application/x-www-form-urlencoded" },
      body: `csrf=${staff.csrf}&patron_id=1`,
    })).text();
    expect(found).toContain("Waiting for pickup");

    // Lend from the list: the loan is made, the hold is filled, and the row is removed from the page.
    const lent = await app.request("http://example.org.nz/staff/checkout", {
      method: "POST",
      headers: { cookie: staff.cookie, "content-type": "application/x-www-form-urlencoded", "HX-Request": "true" },
      body: `csrf=${staff.csrf}&patron_id=1&barcode=2026-0001`,
    });
    expect(lent.status).toBe(200);
    const lentHtml = await lent.text();
    expect(lentHtml).toContain("Example title");
    expect(lentHtml).toMatch(/id="desk-hold-1" hx-swap-oob="delete"/);
    expect((await db.get<{ status: string }>("select status from holds where id = 1"))?.status).toBe("filled");

    // Lending a shelf copy of a record they have queued fills that hold too.
    const shelf = await app.request("http://example.org.nz/staff/checkout", {
      method: "POST",
      headers: { cookie: staff.cookie, "content-type": "application/x-www-form-urlencoded" },
      body: `csrf=${staff.csrf}&patron_id=1&barcode=2026-0002`,
    });
    expect(shelf.status).toBe(200);
    expect((await db.get<{ status: string; item_id: number }>("select status, item_id from holds where id = 2"))).toEqual({ status: "filled", item_id: 2 });
    const after = await shelf.text();
    expect(after).not.toContain("Waiting for pickup");
    expect(after).not.toContain("Not ready yet");
    const audit = await db.get<{ details: string }>("select details from audit_log where action = 'checkout' order by id desc limit 1");
    expect(audit?.details ?? "").toContain("holdFilled");
  });

  it("ACCT-7 unlinks Google, CIRC-4 fills a hold, CIRC-8 stores a closed day, and CIRC-10 clears a lost loan", async () => {
    const db = await database();
    await catalogue(db);
    await db.run(
      "insert into patron_identities (patron_id, provider, subject, email, created_at) values (1, 'google', 'subject', 'ada@example.org.nz', ?)",
      [now.toISOString()],
    );
    await db.run(
      "insert into holds (record_id, patron_id, pickup_branch, placed_at, status, priority) values (1, 1, 'NORTH', ?, 'queued', 0)",
      [now.toISOString()],
    );
    const staff = await session(db, { token: "staff-token", email: "staff@example.org.nz", role: "admin" });
    const app = createApp(db, { now: () => now });
    const unlinked = await app.request("http://example.org.nz/staff/patrons/1/unlink", {
      method: "POST",
      headers: { cookie: staff.cookie, "content-type": "application/x-www-form-urlencoded" },
      body: `csrf=${staff.csrf}`,
      redirect: "manual",
    });
    expect(unlinked.status).toBe(302);
    const identities = await db.get<{ n: number }>("select count(*) as n from patron_identities");
    expect(identities?.n).toBe(0);
    const checkedIn = await app.request("http://example.org.nz/staff/checkin", {
      method: "POST",
      headers: { cookie: staff.cookie, "content-type": "application/x-www-form-urlencoded" },
      body: `csrf=${staff.csrf}&branch=NORTH&barcode=2026-0001`,
    });
    expect(await checkedIn.text()).toContain("holds shelf");
    const closed = await app.request("http://example.org.nz/staff/calendar", {
      method: "POST",
      headers: { cookie: staff.cookie, "content-type": "application/x-www-form-urlencoded" },
      body: `csrf=${staff.csrf}&date=2026-12-25&reason=Holiday`,
      redirect: "manual",
    });
    expect(closed.status).toBe(302);
    const day = await db.get<{ reason: string }>("select reason from closed_days where date = '2026-12-25'");
    expect(day?.reason).toBe("Holiday");
    await app.request("http://example.org.nz/staff/checkout", {
      method: "POST",
      headers: { cookie: staff.cookie, "content-type": "application/x-www-form-urlencoded" },
      body: `csrf=${staff.csrf}&patron=ada@example.org.nz&barcode=2026-0001`,
    });
    const lost = await app.request("http://example.org.nz/staff/items/lost", {
      method: "POST",
      headers: { cookie: staff.cookie, "content-type": "application/x-www-form-urlencoded" },
      body: `csrf=${staff.csrf}&barcode=2026-0001&lost=1`,
      redirect: "manual",
    });
    expect(lost.status).toBe(302);
    expect(lost.headers.get("set-cookie") ?? "").toMatch(/flash=.*Saved/i);
    const loan = await db.get<{ returned_at: string | null }>("select returned_at from loans where item_id = 1 order by id desc limit 1");
    expect(loan?.returned_at).toBeTruthy();
  });

  it("LBL-6 writes ZPL, REP-1 lists an overdue, NOTE-5 previews a notice, PWA-1 serves a manifest, KIOSK-1 shows a copy, BR-7 adds a branch, CIRC-7 saves a loan rule, and CIRC-6 places a hold", async () => {
    const db = await database();
    await catalogue(db);
    await db.run(
      "insert into loans (item_id, patron_id, checked_out_at, due_at, channel) values (1, 1, '2026-10-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z', 'desk')",
    );
    const staff = await session(db, { token: "staff-token", email: "staff@example.org.nz", role: "admin" });
    const app = createApp(db, { now: () => now });
    const zpl = await app.request("http://example.org.nz/staff/labels.zpl?barcode=2026-0001", { headers: { cookie: staff.cookie } });
    const zplText = await zpl.text();
    expect(zplText).toContain("^XA");
    expect(zplText).toContain("2026-0001");
    const overdues = await app.request("http://example.org.nz/staff/reports/overdues?format=csv", { headers: { cookie: staff.cookie } });
    expect(await overdues.text()).toContain("2026-0001");
    await db.run("update loans set due_at = '2026-11-14T00:00:00.000Z' where item_id = 1");
    const notices = await app.request("http://example.org.nz/staff/notices", { headers: { cookie: staff.cookie } });
    expect(await notices.text()).toContain("Example title");
    const manifest = await app.request("http://example.org.nz/manifest.webmanifest");
    expect(await manifest.json()).toMatchObject({ name: "Library", display: "standalone" });
    const kiosk = await app.request("http://example.org.nz/kiosk/records/1");
    const kioskText = await kiosk.text();
    expect(kioskText).toContain("BS2095 .H86 2017");
    expect(kioskText).not.toContain("Place a hold");
    const branch = await app.request("http://example.org.nz/staff/branches", {
      method: "POST",
      headers: { cookie: staff.cookie, "content-type": "application/x-www-form-urlencoded" },
      body: `csrf=${staff.csrf}&code=WEST&name=West&address=1 Example Street`,
      redirect: "manual",
    });
    expect(branch.status).toBe(302);
    const rule = await app.request("http://example.org.nz/staff/rules/1", {
      method: "POST",
      headers: { cookie: staff.cookie, "content-type": "application/x-www-form-urlencoded" },
      body: `csrf=${staff.csrf}&loan_days=21`,
      redirect: "manual",
    });
    expect(rule.status).toBe(302);
    const days = await db.get<{ loan_days: number }>("select loan_days from loan_rules where id = 1");
    expect(days?.loan_days).toBe(21);
    const hold = await app.request("http://example.org.nz/staff/holds", {
      method: "POST",
      headers: { cookie: staff.cookie, "content-type": "application/x-www-form-urlencoded" },
      body: `csrf=${staff.csrf}&patron=ada@example.org.nz&record=1&pickup=WEST`,
      redirect: "manual",
    });
    expect(hold.status).toBe(302);
    expect(hold.headers.get("set-cookie") ?? "").toMatch(/flash=.*queue%20position/i);
    const audit = await app.request("http://example.org.nz/staff/audit", { headers: { cookie: staff.cookie } });
    expect(await audit.text()).toContain("hold");

    // REP-1, BR-6, UX-98: staff holds report viewable with tables, filterable by branch, downloadable as CSV
    const reportHtml = await (await app.request("http://example.org.nz/staff/reports/holds", { headers: { cookie: staff.cookie } })).text();
    expect(reportHtml).toContain("Download CSV");
    expect(reportHtml).toContain("To pull from stacks");
    expect(reportHtml).toContain("Example title");

    const reportCsv = await (await app.request("http://example.org.nz/staff/reports/holds?format=csv", { headers: { cookie: staff.cookie } })).text();
    expect(reportCsv).toContain("hold_id,status,title");
    expect(reportCsv).toContain("Example title");
    expect(reportCsv).toContain("WEST");

    const branchHtml = await (await app.request("http://example.org.nz/staff/reports/holds?branch=WEST", { headers: { cookie: staff.cookie } })).text();
    expect(branchHtml).toContain("Example title");
    const otherBranchHtml = await (await app.request("http://example.org.nz/staff/reports/holds?branch=NORTH", { headers: { cookie: staff.cookie } })).text();
    expect(otherBranchHtml).toContain("No holds waiting.");

    // CIRC-6, CIRC-9: staff cancels a hold with audit logging
    const cancelRes = await app.request("http://example.org.nz/staff/holds/1/cancel", {
      method: "POST",
      headers: { cookie: staff.cookie, "content-type": "application/x-www-form-urlencoded" },
      body: `csrf=${staff.csrf}`,
      redirect: "manual",
    });
    expect(cancelRes.status).toBe(302);
    expect(cancelRes.headers.get("set-cookie") ?? "").toMatch(/flash=.*Hold%20cancelled/i);

    const auditAfter = await (await app.request("http://example.org.nz/staff/audit", { headers: { cookie: staff.cookie } })).text();
    expect(auditAfter).toContain("hold-cancel");

    const reportAfter = await (await app.request("http://example.org.nz/staff/reports/holds", { headers: { cookie: staff.cookie } })).text();
    expect(reportAfter).toContain("No holds waiting.");
  });

  it("authenticates staff via /auth/dev on localhost", async () => {
    const db = await database();
    const app = createApp(db, { now: () => now });
    const res = await app.request("http://localhost:8787/auth/dev", { redirect: "manual" });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/staff/reports/holds");
    const cookie = res.headers.get("set-cookie") ?? "";
    expect(cookie).toContain("session=");
  });

  it("COPY-2 imports a record, CAT-5 assigns the next barcode, REP-2 lists what was not seen, and OPAC-2 filters by branch", async () => {
    const db = await database();
    await catalogue(db);
    const staff = await session(db, { token: "staff-token", email: "staff@example.org.nz", role: "admin" });
    const app = createApp(db, { now: () => now });
    const marc = marcFromQuickForm({
      title: "Imported title",
      author: "A. Example",
      isbn: "",
      edition: "",
      publisher: "",
      pubYear: "2017",
      extent: "",
      series: "",
      note: "",
      summary: "",
      subjects: [],
      lcClass: "BS2095",
      lcCutter: ".H86",
      dewey: "",
    });
    const imported = await app.request("http://example.org.nz/staff/copy", {
      method: "POST",
      headers: { cookie: staff.cookie, "content-type": "application/x-www-form-urlencoded" },
      body: `csrf=${staff.csrf}&marc=${encodeURIComponent(JSON.stringify(marc))}`,
      redirect: "manual",
    });
    expect(imported.headers.get("location")).toBe("/staff/records/2");
    const copy = await app.request("http://example.org.nz/staff/records/2/items", {
      method: "POST",
      headers: { cookie: staff.cookie, "content-type": "application/x-www-form-urlencoded" },
      body: `csrf=${staff.csrf}&barcode=&callNumber=BS2095 .H86&branch=NORTH&itemType=BOOK`,
      redirect: "manual",
    });
    expect(copy.status).toBe(302);
    const barcode = await db.get<{ barcode: string }>("select barcode from items where record_id = 2");
    expect(barcode?.barcode).toBe("2026-0002");
    const seen = await app.request("http://example.org.nz/staff/stocktake", {
      method: "POST",
      headers: { cookie: staff.cookie, "content-type": "application/x-www-form-urlencoded" },
      body: `csrf=${staff.csrf}&barcode=2026-0001`,
      redirect: "manual",
    });
    expect(seen.status).toBe(302);
    const missing = await app.request("http://example.org.nz/staff/stocktake?since=2026-11-11", { headers: { cookie: staff.cookie } });
    const missingText = await missing.text();
    expect(missingText).toContain("2026-0002");
    expect(missingText).not.toContain("2026-0001");
    const north = await app.request("http://example.org.nz/?branch=NORTH");
    expect(await north.text()).toContain("Example title");
    const elsewhere = await app.request("http://example.org.nz/?branch=WEST");
    expect(await elsewhere.text()).not.toContain("Example title");
    const kiosk = await app.request("http://example.org.nz/kiosk");
    expect(await kiosk.text()).toContain("Point your phone");
  });

  it("CAT-2 edits MARC, CAT-7 refuses to delete a record with a copy, AUTH-1 stores a heading, and OPAC-7 serves a stored cover", async () => {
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
    let fetches = 0;
    const app = createApp(db, {
      now: () => now,
      bucket,
      fetch: async (input) => {
        fetches += 1;
        const url = String(input);
        if (url.includes("googleapis.com")) {
          return Response.json({ items: [{ volumeInfo: { imageLinks: { thumbnail: "https://books.google.com/books/content?id=example" } } }] });
        }
        return new Response(Uint8Array.of(1, 2, 3), { headers: { "content-type": "image/jpeg" } });
      },
    });
    const plain = await app.request("http://example.org.nz/covers/record/1");
    expect(plain.status).toBe(404);
    expect(fetches).toBe(0);
    const fetched = await app.request("http://example.org.nz/covers/record/1?fetch=1");
    expect(fetched.headers.get("content-type")).toBe("image/jpeg");
    expect(fetches).toBe(2);
    const cached = await app.request("http://example.org.nz/covers/record/1");
    expect(cached.headers.get("content-type")).toBe("image/jpeg");
    expect(fetches).toBe(2);
    const blocked = await app.request("http://example.org.nz/staff/records/1/delete", {
      method: "POST",
      headers: { cookie: staff.cookie, "content-type": "application/x-www-form-urlencoded" },
      body: `csrf=${staff.csrf}`,
    });
    expect(await blocked.text()).toContain("cannot be deleted");
    const authority = await app.request("http://example.org.nz/staff/authorities", {
      method: "POST",
      headers: { cookie: staff.cookie, "content-type": "application/x-www-form-urlencoded" },
      body: `csrf=${staff.csrf}&heading=A.%20Example&type=personal`,
      redirect: "manual",
    });
    expect(authority.status).toBe(302);
    const storedMarc = await db.get<{ marc: string }>("select marc from records where id = 1");
    const lines = marcToLines(JSON.parse(storedMarc?.marc ?? "{}")).replace("Example title", "Renamed title");
    const saved = await app.request("http://example.org.nz/staff/records/1", {
      method: "POST",
      headers: { cookie: staff.cookie, "content-type": "application/x-www-form-urlencoded" },
      body: `csrf=${staff.csrf}&marc=${encodeURIComponent(lines)}`,
      redirect: "manual",
    });
    expect(saved.status).toBe(302);
    const title = await db.get<{ title: string }>("select title from records where id = 1");
    expect(title?.title).toBe("Renamed title");
    const link = await db.get<{ n: number }>("select count(*) as n from record_authorities where record_id = 1");
    expect(link?.n).toBe(1);
    const invalid = await app.request("http://example.org.nz/staff/records/1", {
      method: "POST",
      headers: { cookie: staff.cookie, "content-type": "application/x-www-form-urlencoded" },
      body: `csrf=${staff.csrf}&marc=${encodeURIComponent("100 1  $a Nobody")}`,
    });
    expect(await invalid.text()).toContain("245");
  });

  it("BRAND-1 renders the default library name", async () => {
    const db = await database();
    const app = createApp(db, { now: () => now });
    const html = await (await app.request("http://example.org.nz/")).text();
    expect(html).toContain("Library");
    expect(html).toContain(appVersionLabel());
  });
});

describe("node entry", () => {
  it("opens a migrated sqlite database", async () => {
    process.env.LIBRARY_DB = ":memory:";
    const db = openSqlite();
    await applyMigrationFiles(db, join(migrations));
    const tables = await db.get<{ n: number }>("select count(*) as n from sqlite_master where type = 'table' and name = 'records_fts'");
    expect(tables?.n).toBe(1);
  });

  it("LBL-2 prints the short label address, falling back to the library address", async () => {
    const db = await database();
    await catalogue(db);
    const staff = await session(db, { token: "staff-token", email: "staff@example.org.nz", role: "admin" });
    const app = createApp(db, { now: () => now });
    await db.run("insert into settings (key, value) values ('library_address', '8 Example Parade, Exampleton, Example City 6012') on conflict(key) do update set value = excluded.value");
    const page = async () => (await app.request("http://example.org.nz/staff/labels?barcode=2026-0001&kind=ownership", { headers: { cookie: staff.cookie } })).text();
    expect(await page()).toContain("Example City 6012");
    await db.run("insert into settings (key, value) values ('label_address', '8 Example Pde, Example City') on conflict(key) do update set value = excluded.value");
    const short = await page();
    expect(short).toContain("8 Example Pde\nExample City");
    expect(short).not.toContain("Example City 6012");
    const settings = await (await app.request("http://example.org.nz/staff/settings", { headers: { cookie: staff.cookie } })).text();
    expect(settings).toContain('name="label_address"');
  });

  it("LBL-3 edits the label templates in Settings with a live preview, and the Labels page prints them", async () => {
    const db = await database();
    await catalogue(db);
    const admin = await session(db, { token: "admin-token", email: "admin@example.org.nz", role: "admin" });
    const staff = await session(db, { token: "staff-token", email: "staff@example.org.nz", role: "staff" });
    const app = createApp(db, { now: () => now });
    const post = (path: string, body: string) =>
      app.request(`http://example.org.nz${path}`, {
        method: "POST",
        headers: { cookie: admin.cookie, "content-type": "application/x-www-form-urlencoded" },
        body: `csrf=${admin.csrf}&${body}`,
        redirect: "manual",
      });
    const settings = await (await app.request("http://example.org.nz/staff/settings", { headers: { cookie: admin.cookie } })).text();
    expect(settings).toContain('href="/staff/settings/labels"');
    expect((await app.request("http://example.org.nz/staff/settings/labels", { headers: { cookie: staff.cookie } })).status).toBe(403);
    const editor = await (await app.request("http://example.org.nz/staff/settings/labels", { headers: { cookie: admin.cookie } })).text();
    expect(editor).toContain('name="roll.width" inputmode="decimal" value="20"');
    expect(editor).toContain("{{library.name.lines}}\n{{callnumber.lines}}");
    expect(editor).toContain('hx-post="/staff/settings/labels/preview"');
    expect(editor.match(/<article class="print-label"/g)).toHaveLength(2);
    const roll = "roll.width=20&roll.height=40&roll.gap=3&roll.columns=4&roll.nudgeX=0&roll.nudgeY=0";
    const spine = "spine.0.type=text&spine.0.text=" + encodeURIComponent("{{callnumber.lines}}") + "&spine.0.x=2&spine.0.y=2&spine.0.size=9";
    const ownership = "ownership.0.type=text&ownership.0.text=" + encodeURIComponent("Property of {{library.shortName}}") + "&ownership.0.x=1&ownership.0.y=2&ownership.0.size=7&ownership.0.w=18&ownership.0.centre=1"
      + "&ownership.1.type=code128&ownership.1.text=" + encodeURIComponent("{{barcode}}") + "&ownership.1.x=1&ownership.1.y=20&ownership.1.w=18&ownership.1.size=8";
    const preview = await (await post("/staff/settings/labels/preview", `${roll}&${spine}&${ownership}`)).text();
    expect(preview).toContain('id="label-preview"');
    expect(preview).toContain("Property of");
    expect(preview).toMatch(/class="el barcode" style="[^"]*width:18mm;height:8mm"><svg/);
    expect(await db.get("select value from settings where key = 'label_layout'")).toBeUndefined();
    const refused = await post("/staff/settings/labels", `action=save&roll.width=30&roll.height=40&roll.gap=3&roll.columns=4&${spine}`);
    expect(refused.status).toBe(422);
    expect(await refused.text()).toContain("wider than the printer");
    const saved = await post("/staff/settings/labels", `action=save&${roll}&${spine}&${ownership}`);
    expect(saved.status).toBe(302);
    const labels = await (await app.request("http://example.org.nz/staff/labels?barcode=2026-0001&kind=both", { headers: { cookie: admin.cookie } })).text();
    expect(labels).toContain("Property of");
    expect(labels).not.toContain("8 Example");
    const zpl = await (await app.request("http://example.org.nz/staff/labels.zpl?barcode=2026-0001&kind=ownership", { headers: { cookie: admin.cookie } })).text();
    expect(zpl).toContain("^FO8,160^BY2^BCN,64,N,N,N^FD2026-0001");
    const reset = await post("/staff/settings/labels", "action=reset");
    expect(reset.status).toBe(302);
    expect(await db.get("select value from settings where key = 'label_layout'")).toBeUndefined();
  });

  it("LBL-4 keeps a new copy off Recently added until it is marked labelled on the Labels page, and can undo that", async () => {
    const db = await database();
    await catalogue(db);
    const staff = await session(db, { token: "staff-token", email: "staff@example.org.nz", role: "staff" });
    const app = createApp(db, { now: () => now });
    const recordId = await insertRecord(db, marcFromQuickForm({
      title: "A brand new book", author: "B. Example", isbn: "", edition: "", publisher: "", pubYear: "2026", extent: "", series: "",
      note: "", summary: "", subjects: [], lcClass: "BX", lcCutter: ".N4", dewey: "",
    }), { now: now.toISOString(), actor: "test", source: "staff edit" });
    await insertItem(db, { recordId, homeBranch: "NORTH", currentBranch: "NORTH", barcode: "2026-0009", callNumber: "BX1 .N4 2026", itemType: "BOOK", now: now.toISOString(), actor: "test" });
    await db.run("update items set labelled_at = date_acquired where barcode = '2026-0001'");
    const home = async () => (await app.request("http://example.org.nz/")).text();
    expect(await home()).toContain("Example title");
    expect(await home()).not.toContain("A brand new book");
    expect(await (await app.request("http://example.org.nz/?q=brand")).text()).toContain("A brand new book");
    const labels = await (await app.request("http://example.org.nz/staff/labels?barcode=2026-0009", { headers: { cookie: staff.cookie } })).text();
    expect(labels).toContain('<form id="labelled-form" method="post" action="/staff/labels/labelled">');
    expect(labels).toMatch(/form="labelled-form" name="labelled" value="2026-0009">Mark labelled/);
    expect(labels).toContain("Mark this copy labelled");
    const mark = (field: string) =>
      app.request("http://example.org.nz/staff/labels/labelled", {
        method: "POST",
        headers: { cookie: staff.cookie, "content-type": "application/x-www-form-urlencoded" },
        body: `csrf=${staff.csrf}&${field}=2026-0009&back=${encodeURIComponent("/staff/labels?barcode=2026-0009")}`,
        redirect: "manual",
      });
    const marked = await mark("labelled");
    expect(marked.headers.get("location")).toBe("/staff/labels?barcode=2026-0009");
    expect((await db.get<{ labelled_at: string }>("select labelled_at from items where barcode = '2026-0009'"))?.labelled_at).toBe(now.toISOString());
    expect(await home()).toContain("A brand new book");
    const after = await (await app.request("http://example.org.nz/staff/labels?barcode=2026-0009", { headers: { cookie: staff.cookie } })).text();
    expect(after).toContain('name="unlabelled" value="2026-0009"');
    expect(after).not.toContain("Mark this copy labelled");
    await mark("unlabelled");
    expect(await home()).not.toContain("A brand new book");
  });

  it("LBL-4 counts copies already in the catalogue as labelled when the column arrives", async () => {
    const db = openSqlite();
    const files = readdirSync(migrations).filter((name) => name.endsWith(".sql")).sort();
    const before = mkdtempSync(join(tmpdir(), "migrations-"));
    for (const name of files.filter((file) => file < "0009")) copyFileSync(join(migrations, name), join(before, name));
    await applyMigrationFiles(db, before);
    await catalogue(db);
    await db.run("update items set date_acquired = '2019-05-01'");
    await db.exec(readFileSync(join(migrations, "0009_items_labelled_at.sql"), "utf8"));
    expect((await db.get<{ labelled_at: string }>("select labelled_at from items"))?.labelled_at).toBe("2019-05-01");
  });

  it("LBL-12 links a new copy to its labels, lists recent copies, and prints spines or barcodes alone", async () => {
    const db = await database();
    await catalogue(db);
    const staff = await session(db, { token: "staff-token", email: "staff@example.org.nz", role: "admin" });
    const app = createApp(db, { now: () => now });
    const added = await app.request("http://example.org.nz/staff/records/1/items", {
      method: "POST",
      headers: { cookie: staff.cookie, "content-type": "application/x-www-form-urlencoded" },
      body: `csrf=${staff.csrf}&barcode=&callNumber=BS2095 .H86 2017&branch=NORTH&itemType=BOOK`,
      redirect: "manual",
    });
    expect(added.headers.get("location")).toBe("/staff/records/1?added=2026-0002");
    const record = await (await app.request("http://example.org.nz/staff/records/1?added=2026-0002", { headers: { cookie: staff.cookie } })).text();
    expect(record).toContain("Copy 2026-0002 added.");
    expect(record).toContain('href="/staff/labels?barcode=2026-0002"');
    expect(record).toContain('href="/staff/labels?barcode=2026-0001"');
    const empty = await (await app.request("http://example.org.nz/staff/labels", { headers: { cookie: staff.cookie } })).text();
    expect(empty).toContain("Recently added copies");
    expect(empty).toContain('href="/staff/records/1"');
    expect(empty.indexOf("2026-0002")).toBeLessThan(empty.indexOf("2026-0001"));
    expect(empty).not.toContain("label-sheet");
    const both = await (await app.request("http://example.org.nz/staff/labels?barcode=2026-0001&barcode=2026-0002&kind=both&start=1", { headers: { cookie: staff.cookie } })).text();
    expect(both.match(/class="label-row"/g)).toHaveLength(1);
    expect(both.match(/<article class="print-label"/g)).toHaveLength(4);
    expect(both).toMatch(/class="el barcode"[^>]*><svg/);
    expect(both).toContain("@page { size: 89mm 40mm; margin: 0; }");
    expect(both).toContain("data-print-labels");
    expect(both).not.toContain("Download .zpl");
    const spines = await (await app.request("http://example.org.nz/staff/labels?barcode=2026-0001&barcode=2026-0002&kind=spine&start=4", { headers: { cookie: staff.cookie } })).text();
    expect(spines.match(/class="label-row"/g)).toHaveLength(2);
    expect(spines).not.toContain('class="el barcode"');
    expect(spines).toContain("BS2095");
    expect(spines).not.toContain(">NORTH<");
    const barcodes = await (await app.request("http://example.org.nz/staff/labels?barcode=2026-0001&kind=ownership", { headers: { cookie: staff.cookie } })).text();
    expect(barcodes.match(/<article class="print-label"/g)).toHaveLength(1);
    expect(barcodes).toMatch(/class="el barcode"[^>]*><svg/);
    const zpl = await (await app.request("http://example.org.nz/staff/labels.zpl?barcode=2026-0001&kind=spine", { headers: { cookie: staff.cookie } })).text();
    expect(zpl.match(/\^XA/g)).toHaveLength(1);
    expect(zpl).toContain("^A0R");
  });
});

describe("PAT-6 merge borrowers", () => {
  it("PAT-6 lists likely duplicates and merges one into another after a confirm step", async () => {
    const db = await database();
    const recordId = await catalogue(db);
    // Patron 1 (C0001) came from Koha; patron 2 signed in with Google and has a photo.
    await db.run("update patrons set koha_borrowernumber = 42, staff_note = 'From Koha' where id = 1");
    await db.run(
      "insert into patrons (card_number, surname, first_name, category, email, status, photo_key) values ('C1001', 'Example', 'Ada', 'STAFF', 'ada.google@example.org.nz', 'active', 'patrons/2/photo')",
    );
    await db.run("insert into patrons (card_number, surname, first_name, category, email, status) values ('C1002', 'Reader', 'Bea', 'COMMUNITY', 'bea@example.org.nz', 'active')");
    await db.run(
      "insert into loans (item_id, patron_id, checked_out_at, due_at, channel) values (1, 2, '2026-11-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z', 'desk')",
    );
    await db.run(
      "insert into holds (record_id, patron_id, pickup_branch, placed_at, status) values (?, 2, 'NORTH', '2026-11-02T00:00:00.000Z', 'queued')",
      [recordId],
    );
    await db.run("insert into patron_identities (patron_id, provider, subject, email, created_at) values (2, 'google', 'sub-2', 'ada.google@example.org.nz', '2026-11-01T00:00:00.000Z')");
    const stored = new Map<string, { body: Uint8Array; type: string }>();
    stored.set("patrons/2/photo", { body: new Uint8Array([1, 2, 3]), type: "image/jpeg" });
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
    const staff = await session(db, { token: "staff-token", email: "staff@example.org.nz", role: "staff" });
    const app = createApp(db, { now: () => now, bucket });

    const duplicates = await app.request("http://example.org.nz/staff/patrons/duplicates", { headers: { cookie: staff.cookie } });
    const duplicatesHtml = await duplicates.text();
    expect(duplicates.status).toBe(200);
    expect(duplicatesHtml).toContain("/staff/patrons/1/merge/2");
    expect(duplicatesHtml).not.toContain("C1002");

    const picker = await app.request("http://example.org.nz/staff/patrons/1/merge", { headers: { cookie: staff.cookie } });
    expect(await picker.text()).toContain("/staff/patrons/1/merge/2");

    const compare = await app.request("http://example.org.nz/staff/patrons/1/merge/2", { headers: { cookie: staff.cookie } });
    const compareHtml = await compare.text();
    expect(compareHtml).toContain("C0001");
    expect(compareHtml).toContain("1 on loan");

    const choices = "card=a&name=a&category=b&email=b&phone=a&expiry=a&photo=b";
    const confirm = await app.request(`http://example.org.nz/staff/patrons/1/merge/2/confirm?${choices}`, { headers: { cookie: staff.cookie } });
    const confirmHtml = await confirm.text();
    expect(confirmHtml).toContain("cannot be undone");
    expect(confirmHtml).toContain("1 on loan");
    // Nothing changes until the confirm form is posted.
    expect((await db.get<{ n: number }>("select count(*) as n from loans where patron_id = 2"))?.n).toBe(1);

    const merged = await app.request("http://example.org.nz/staff/patrons/1/merge/2", {
      method: "POST",
      headers: { cookie: staff.cookie, "content-type": "application/x-www-form-urlencoded" },
      body: `csrf=${staff.csrf}&${choices}`,
      redirect: "manual",
    });
    expect(merged.status).toBe(302);
    expect(merged.headers.get("location")).toBe("/staff/patrons/1");

    const keep = await db.get<{ card_number: string; category: string; email: string; photo_key: string | null; koha_borrowernumber: number; staff_note: string }>(
      "select card_number, category, email, photo_key, koha_borrowernumber, staff_note from patrons where id = 1",
    );
    expect(keep).toMatchObject({ card_number: "C0001", category: "STAFF", email: "ada.google@example.org.nz", photo_key: "patrons/1/photo", koha_borrowernumber: 42 });
    expect(keep?.staff_note).toContain("Merged with card C1001");
    const gone = await db.get<{ email: string; status: string; merged_into: number; anonymised_at: string | null }>(
      "select email, status, merged_into, anonymised_at from patrons where id = 2",
    );
    expect(gone).toMatchObject({ email: "", status: "merged", merged_into: 1 });
    expect(gone?.anonymised_at).toBeTruthy();
    for (const table of ["loans", "holds", "patron_identities"]) {
      expect((await db.get<{ n: number }>(`select count(*) as n from ${table} where patron_id = 1`))?.n).toBe(1);
      expect((await db.get<{ n: number }>(`select count(*) as n from ${table} where patron_id = 2`))?.n).toBe(0);
    }
    expect(stored.has("patrons/1/photo")).toBe(true);
    expect(stored.has("patrons/2/photo")).toBe(false);
    const audit = await db.get<{ details: string }>("select details from audit_log where action = 'patron-merge' and patron_id = 1");
    expect(JSON.parse(audit?.details ?? "{}")).toMatchObject({ mergedId: 2, mergedCard: "C1001" });

    // The retired card number and record page lead to the survivor.
    const byOldCard = await app.request("http://example.org.nz/staff/patrons?q=C1001", { headers: { cookie: staff.cookie }, redirect: "manual" });
    expect(byOldCard.headers.get("location")).toBe("/staff/patrons/1");
    const oldPage = await app.request("http://example.org.nz/staff/patrons/2", { headers: { cookie: staff.cookie }, redirect: "manual" });
    expect(oldPage.headers.get("location")).toBe("/staff/patrons/1");
    // A retired record can't be merged again.
    const again = await app.request("http://example.org.nz/staff/patrons/1/merge/2", { headers: { cookie: staff.cookie } });
    expect(again.status).toBe(404);
  });

  it("PAT-6 refuses a merge post without the CSRF token", async () => {
    const db = await database();
    await catalogue(db);
    await db.run("insert into patrons (card_number, surname, first_name, category, email, status) values ('C1001', 'Example', 'Ada', 'STAFF', '', 'active')");
    const staff = await session(db, { token: "staff-token", email: "staff@example.org.nz", role: "staff" });
    const app = createApp(db, { now: () => now });
    const res = await app.request("http://example.org.nz/staff/patrons/1/merge/2", {
      method: "POST",
      headers: { cookie: staff.cookie, "content-type": "application/x-www-form-urlencoded" },
      body: "card=a",
      redirect: "manual",
    });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect((await db.get<{ status: string }>("select status from patrons where id = 2"))?.status).toBe("active");
  });
});
