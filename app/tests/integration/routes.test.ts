import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { sha256 } from "../../src/auth/tokens.ts";
import { createApp } from "../../src/app.tsx";
import type { Database } from "../../src/db/database.ts";
import { applyMigrationFiles } from "../../src/db/migrate.ts";
import { openSqlite } from "../../src/db/sqlite.ts";
import { marcFromQuickForm } from "../../src/domain/marc.ts";
import { insertItem, insertRecord } from "../../src/db/queries.ts";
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
    expect(html).not.toContain("/vendor/htmx.min.js");
    const record = await app.request("http://example.org.nz/records/1");
    expect(await record.text()).toContain("BS2095 .H86 2017");
  });

  it("KOHA-4 redirects a biblionumber URL", async () => {
    const db = await database();
    await catalogue(db);
    await db.run("update records set koha_biblionumber = 42 where id = 1");
    const app = createApp(db, { now: () => now });
    const response = await app.request("http://example.org.nz/cgi-bin/koha/opac-detail.pl?biblionumber=42", { redirect: "manual" });
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("/bib/42");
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

  it("page weight stays under 100KB including the two font files", async () => {
    const db = await database();
    const app = createApp(db, { now: () => now });
    const html = await (await app.request("http://example.org.nz/")).text();
    const publicDir = fileURLToPath(new URL("../../public", import.meta.url));
    const bytes = (path: string) => statSync(join(publicDir, path)).size;
    const opac = html.length + bytes("site.css") + bytes("fonts/ibm-plex-sans-latin-400.woff2") + bytes("fonts/ibm-plex-mono-latin-400.woff2");
    const staff = opac + bytes("vendor/htmx.min.js");
    console.info(`Page weight: OPAC ${opac} bytes, staff shell ${staff} bytes (fonts count).`);
    expect(opac).toBeLessThan(100_000);
    expect(staff).toBeLessThan(100_000);
    expect(readFileSync(join(publicDir, "site.css"), "utf8")).toContain("IBM Plex Sans");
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
    expect(await page.text()).toContain("returned 2026-01-20");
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

  it("BRAND-1 renders the default library name", async () => {
    const db = await database();
    const app = createApp(db, { now: () => now });
    const html = await (await app.request("http://example.org.nz/")).text();
    expect(html).toContain("Library");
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
});
