import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { createApp, MAX_LIVE_LINKS_FOR_NEW_ADDRESSES } from "../../src/app.tsx";
import type { Database } from "../../src/db/database.ts";
import { applyMigrationFiles } from "../../src/db/migrate.ts";
import { openSqlite } from "../../src/db/sqlite.ts";
import type { MailMessage } from "../../src/services/mail.ts";

const migrations = fileURLToPath(new URL("../../migrations", import.meta.url));
const origin = "https://library.example.org.nz";
const now = new Date("2026-11-11T00:00:00.000Z");

async function setup(googleEmail = "new@example.org.nz") {
  const db = openSqlite();
  await applyMigrationFiles(db, migrations);
  await db.run("insert or ignore into lookups (kind, code, label) values ('patron_category', 'STUDENT', 'Student')");
  await db.run(
    "insert into patrons (card_number, surname, first_name, category, email, status) values ('C0001', 'Example', 'Ada', 'STUDENT', 'ada@example.org.nz', 'active')",
  );
  const sent: MailMessage[] = [];
  const app = createApp(db, {
    now: () => now,
    allowDevSignIn: false,
    googleClientId: "client",
    googleClientSecret: "secret",
    googleExchange: async () => ({ sub: "google-1", email: googleEmail, name: "Bea Reader", givenName: "Bea", familyName: "Reader", picture: "" }),
    mail: async (message) => {
      sent.push(message);
      return { ok: true };
    },
  });
  return { db, sent, browser: () => browser(app) };
}

/** One visitor: keeps the session cookie and fills in the CSRF token. */
function browser(app: ReturnType<typeof createApp>) {
  let cookie = "";
  async function request(path: string, init: RequestInit = {}): Promise<Response> {
    const response = await app.request(`${origin}${path}`, { ...init, redirect: "manual", headers: { cookie, "user-agent": "Mozilla/5.0", ...init.headers } });
    for (const value of response.headers.getSetCookie()) if (value.startsWith("session=")) cookie = value.split(";")[0]!;
    return response;
  }
  async function post(form: string, path: string, fields: Record<string, string>): Promise<Response> {
    const csrf = /name="csrf" value="([^"]+)"/.exec(await (await request(form)).text())?.[1] ?? "";
    return request(path, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ csrf, ...fields }).toString(),
    });
  }
  async function google(): Promise<Response> {
    const start = await request("/auth/google");
    const state = new URL(start.headers.get("location")!).searchParams.get("state");
    return request(`/auth/google/callback?code=1&state=${state}`);
  }
  return { request, post, google };
}

const details = (email: string) => ({ email, surname: "Reader", first_name: "Bea", phone: "555", category: "STUDENT", agree: "1" });
const patronCount = async (db: Database) => (await db.get<{ n: number }>("select count(*) as n from patrons"))?.n;
const linkIn = (message: MailMessage) => /\/auth\/link\/[^\s"<]+/.exec(message.text)![0];

describe("ACCT-3 registration needs a confirmed email address", () => {
  it("ACCT-3 refuses a typed address nobody has confirmed, so nobody can take or block another person's", async () => {
    const { db, browser } = await setup("ada@example.org.nz");
    for (const email of ["ada@example.org.nz", "new@example.org.nz"]) {
      const refused = await browser().post("/auth", "/register", details(email));
      expect(refused.headers.get("location")).toBe("/register");
    }
    expect(await patronCount(db)).toBe(1);
    expect((await browser().google()).headers.get("location")).toBe("/account");
  });

  it("ACCT-3 registers through an emailed link", async () => {
    const { db, sent, browser } = await setup();
    const bea = browser();
    const asked = await bea.post("/register", "/register/email", { email: "New@example.org.nz" });
    expect(await asked.text()).toContain("Check your email");
    expect(sent.map((message) => message.to)).toEqual(["new@example.org.nz"]);
    expect((await bea.request(linkIn(sent[0]!))).headers.get("location")).toBe("/register");
    const wrong = await bea.post("/register", "/register", details("someone@example.org.nz"));
    expect(wrong.status).toBe(400);
    const done = await bea.post("/register", "/register", details("new@example.org.nz"));
    expect(await done.text()).toContain("Staff will approve");
    expect(await patronCount(db)).toBe(2);
    expect((await bea.request("/account")).status).toBe(200);
  });

  it("ACCT-3 registers through Google", async () => {
    const { db, browser } = await setup();
    const bea = browser();
    expect(await (await bea.google()).text()).toContain("Register instead");
    const done = await bea.post("/register", "/register", details("new@example.org.nz"));
    expect(await done.text()).toContain("Staff will approve");
    expect(await patronCount(db)).toBe(2);
  });

  it("ACCT-3 signs a known borrower in instead of making a second record", async () => {
    const { db, sent, browser } = await setup();
    const ada = browser();
    await ada.post("/register", "/register/email", { email: "ada@example.org.nz" });
    expect((await ada.request(linkIn(sent[0]!))).headers.get("location")).toBe("/account");
    // Two people can hold a link for the same new address: only the first registration counts.
    const first = browser();
    const second = browser();
    await first.google();
    await second.google();
    await first.post("/register", "/register", details("new@example.org.nz"));
    expect((await second.post("/register", "/register", details("new@example.org.nz"))).status).toBe(409);
    expect(await patronCount(db)).toBe(2);
  });

  it("ACCT-3 stops emailing new addresses when too many links are live, but known borrowers still get theirs", async () => {
    const { db, sent, browser } = await setup();
    for (let i = 0; i < MAX_LIVE_LINKS_FOR_NEW_ADDRESSES; i++) {
      await db.run("insert into login_tokens (token_hash, email, expires_at) values (?, ?, '2026-11-11T00:20:00.000Z')", [`hash-${i}`, `x${i}@example.org.nz`]);
    }
    await browser().post("/register", "/register/email", { email: "new@example.org.nz" });
    expect(sent).toHaveLength(0);
    await browser().post("/auth", "/auth/email", { email: "ada@example.org.nz" });
    expect(sent).toHaveLength(1);
  });
});

describe("ACCT-1 sign-in only returns to this site", () => {
  it("ACCT-1 drops another site from the emailed link and from the link's own next", async () => {
    const { sent, browser } = await setup();
    await browser().post("/auth", "/auth/email", { email: "ada@example.org.nz", next: "//evil.example" });
    const link = linkIn(sent[0]!);
    expect(link).not.toContain("next=");
    expect((await browser().request(`${link}?next=${encodeURIComponent("/\t/evil.example")}`)).headers.get("location")).toBe("/account");
  });

  it("ACCT-1 keeps a page on this site", async () => {
    const { sent, browser } = await setup();
    await browser().post("/auth", "/auth/email", { email: "ada@example.org.nz", next: "/records/1?from=%2Fsearch" });
    expect((await browser().request(linkIn(sent[0]!))).headers.get("location")).toBe("/records/1?from=%2Fsearch");
  });
});
