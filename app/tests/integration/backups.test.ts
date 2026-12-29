import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { createApp } from "../../src/app.tsx";
import { sha256 } from "../../src/auth/tokens.ts";
import { insertRecord } from "../../src/db/queries.ts";
import { applyMigrationFiles } from "../../src/db/migrate.ts";
import { openSqlite } from "../../src/db/sqlite.ts";
import { restorePacked } from "../../src/jobs/backup.ts";
import { DRIVE_KEY, DRIVE_SCOPE } from "../../src/services/google-drive.ts";
import type { ObjectBucket } from "../../src/storage.ts";

const migrations = fileURLToPath(new URL("../../migrations", import.meta.url));
const origin = "https://library.example.org.nz";
const now = new Date("2026-11-11T00:00:00.000Z");

/** Just enough of Google: tokens, one account, folders, resumable uploads and the bin. */
function fakeGoogle() {
  const files = new Map<string, { name: string; parent?: string; bytes?: Uint8Array; trashed: boolean; created: string }>();
  const state = { scope: DRIVE_SCOPE, refuse: false, revoked: [] as string[], files };
  let next = 1;
  const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers });
  const fake = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(input));
    if (url.pathname === "/token") {
      const form = new URLSearchParams(String(init.body));
      if (state.refuse) return json({ error: "invalid_grant", error_description: "Token has been expired or revoked." }, 400);
      return json({ access_token: "access", scope: state.scope, ...(form.get("grant_type") === "authorization_code" ? { refresh_token: "refresh-me" } : {}) });
    }
    if (url.pathname === "/revoke") {
      state.revoked.push(new URLSearchParams(String(init.body)).get("token")!);
      return json({});
    }
    expect(new Headers(init.headers).get("authorization") ?? url.searchParams.get("session")).toBeTruthy();
    if (url.pathname.endsWith("/about")) return json({ user: { emailAddress: "keeper@example.org.nz" } });
    if (url.searchParams.has("session")) {
      files.get(url.searchParams.get("session")!)!.bytes = new Uint8Array(await new Response(init.body).arrayBuffer());
      return json({});
    }
    const id = url.pathname.split("/files/")[1];
    if (init.method === "POST") {
      const meta = JSON.parse(String(init.body)) as { name: string; parents?: string[] };
      const created = `f${next++}`;
      files.set(created, { name: meta.name, parent: meta.parents?.[0], trashed: false, created: now.toISOString() });
      return json({ id: created }, 200, { location: `https://www.googleapis.com/upload?session=${created}` });
    }
    if (init.method === "PATCH") {
      files.get(id!)!.trashed = true;
      return json({});
    }
    if (id) return files.has(id) ? json({ trashed: files.get(id)!.trashed }) : json({}, 404);
    const [, parent, before] = /^'(.+)' in parents and trashed = false and createdTime < '(.+)'$/.exec(url.searchParams.get("q")!)!;
    return json({ files: [...files].filter(([, file]) => file.parent === parent && !file.trashed && file.created < before!).map(([fileId]) => ({ id: fileId })) });
  }) as typeof fetch;
  return { state, fetch: fake };
}

async function setup(role = "admin") {
  const db = openSqlite();
  await applyMigrationFiles(db, migrations);
  await insertRecord(db, { leader: "", fields: [{ "245": { ind1: "0", ind2: "0", subfields: [{ a: "Example title" }] } }] }, { now: now.toISOString(), actor: "test", source: "test" });
  await db.run(
    "insert into sessions (id_hash, email, patron_id, staff_role, csrf_token, expires_at, created_at) values (?, 'staff@example.org.nz', null, ?, 'csrf-test', '2027-01-01T00:00:00.000Z', ?)",
    [await sha256("staff"), role, now.toISOString()],
  );
  const stored = new Map<string, string>();
  const bucket: ObjectBucket = {
    put: async (key, value) => stored.set(key, String(value)),
    get: async (key) => (stored.has(key) ? { arrayBuffer: async () => new TextEncoder().encode(stored.get(key)).buffer as ArrayBuffer } : null),
    delete: async (key) => stored.delete(key),
  };
  const google = fakeGoogle();
  const app = createApp(db, { now: () => now, bucket, fetch: google.fetch, googleClientId: "client", googleClientSecret: "client-secret" });
  const request = (path: string, init: RequestInit = {}) => app.request(`${origin}${path}`, { ...init, redirect: "manual", headers: { cookie: "session=staff", ...init.headers } });
  const post = (path: string) => request(path, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "csrf=csrf-test" });
  const connect = async () => {
    const start = new URL((await post("/staff/settings/backups/connect")).headers.get("location")!);
    return { start, end: await request(`/auth/google/callback?code=1&state=${start.searchParams.get("state")}`) };
  };
  const flash = (response: Response) => decodeURIComponent(/flash=([^;]*)/.exec(response.headers.get("set-cookie") ?? "")?.[1] ?? "");
  return { db, stored, google: google.state, request, post, connect, flash };
}

describe("REP-10 a copy of each backup in Google Drive", () => {
  it("connects with access to its own files only, copies a backup that can be restored, and keeps the key out of it", async () => {
    const { db, stored, google, request, post, connect, flash } = await setup();
    const { start, end } = await connect();
    expect(start.searchParams.get("scope")).toBe(DRIVE_SCOPE);
    expect(start.searchParams.get("access_type")).toBe("offline");
    expect(end.headers.get("location")).toBe("/staff/settings/backups");
    expect(flash(end)).toBe("Connected to the Google Drive of keeper@example.org.nz.");

    google.files.set("old", { name: "backup-2026-10-01.json.gz", parent: "f1", trashed: false, created: "2026-10-01T00:00:00.000Z" });
    expect(flash(await post("/staff/settings/backups/copy"))).toBe("Backed up and copied to Google Drive.");
    expect(google.files.get("old")!.trashed).toBe(true);
    const copy = [...google.files.values()].find((file) => file.bytes)!;
    expect(copy).toMatchObject({ name: "backup-2026-11-11T00-00-00.000Z.json.gz", parent: "f1", trashed: false });
    expect([...stored.values()].join()).not.toContain("refresh-me");

    const fresh = openSqlite();
    await applyMigrationFiles(fresh, migrations);
    await restorePacked(fresh, copy.bytes!);
    expect(await fresh.all("select title from records")).toEqual([{ title: "Example title" }]);
    expect((await fresh.all("select rowid from records_fts where records_fts match 'example'")).length).toBe(1);
    expect(await fresh.get("select value from settings where key = ?", [DRIVE_KEY])).toBeUndefined();

    const settings = await (await request("/staff/settings")).text();
    expect(settings).not.toContain("refresh-me");
    await post("/staff/settings/backups/disconnect");
    expect(google.revoked).toEqual(["refresh-me"]);
    expect(await db.get("select value from settings where key = ?", [DRIVE_KEY])).toBeUndefined();
  });

  it("says so on staff home when a copy fails, and makes the folder again if it was binned", async () => {
    const { google, request, post, connect, flash } = await setup();
    await connect();
    google.refuse = true;
    expect(flash(await post("/staff/settings/backups/copy"))).toBe("The backup was saved, but not copied.");
    expect(await (await request("/staff")).text()).toContain("The last backup was not copied to Google Drive");
    expect(await (await request("/staff/settings/backups")).text()).toContain("Token has been expired or revoked.");
    google.refuse = false;
    google.files.get("f1")!.trashed = true;
    expect(flash(await post("/staff/settings/backups/copy"))).toBe("Backed up and copied to Google Drive.");
    expect([...google.files.values()].find((file) => file.bytes)!.parent).toBe("f2");
    expect(await (await request("/staff")).text()).not.toContain("was not copied to Google Drive");
  });

  it("refuses when the Drive box was left unticked, a reply nobody asked for, and staff who aren't admins", async () => {
    const { db, google, request, connect, flash } = await setup();
    google.scope = "openid";
    expect(flash((await connect()).end)).toContain("permission was not given");
    expect((await request("/auth/google/callback?code=1&state=drive-made-up")).status).toBe(400);
    expect(flash(await request("/auth/google/callback?error=access_denied&state=drive-x"))).toBe("Google Drive was not connected.");
    expect(await db.get("select value from settings where key = ?", [DRIVE_KEY])).toBeUndefined();
    const desk = await setup("staff");
    expect((await desk.request("/staff/settings/backups")).status).toBe(403);
    expect((await desk.post("/staff/settings/backups/connect")).status).toBe(403);
  });
});
