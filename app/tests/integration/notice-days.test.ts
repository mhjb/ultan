import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { createApp } from "../../src/app.tsx";
import { sha256 } from "../../src/auth/tokens.ts";
import { applyMigrationFiles } from "../../src/db/migrate.ts";
import { insertItem, insertRecord } from "../../src/db/queries.ts";
import { openSqlite } from "../../src/db/sqlite.ts";
import { parseNoticeDays } from "../../src/domain/notices.ts";
import { runNotices } from "../../src/jobs/notices.ts";

const now = new Date("2026-11-11T00:00:00.000Z");

async function library() {
  const db = openSqlite();
  await applyMigrationFiles(db, fileURLToPath(new URL("../../migrations", import.meta.url)));
  const save = (key: string, value: string) => db.run("insert into settings (key, value) values (?, ?) on conflict(key) do update set value = excluded.value", [key, value]);
  await save("timezone", "UTC");
  await save("notices_enabled", "1");
  return { db, save };
}

describe("NOTE-1 notice days", () => {
  it("reads commas, spaces and the older bracketed form, and refuses anything else", () => {
    expect(parseNoticeDays("28, 1,14")).toEqual([1, 14, 28]);
    expect(parseNoticeDays("[1,14,28]")).toEqual([1, 14, 28]);
    expect(parseNoticeDays(" ")).toEqual([]);
    expect(parseNoticeDays("weekly")).toBeNull();
    expect(parseNoticeDays("-1")).toBeNull();
  });

  it("a blank or unreadable setting sends no notices of that kind and doesn't stop the job", async () => {
    const { db, save } = await library();
    const recordId = await insertRecord(db, { leader: "", fields: [{ "245": { ind1: "0", ind2: "0", subfields: [{ a: "Example title" }] } }] }, { now: now.toISOString(), actor: "test", source: "test" });
    await insertItem(db, { recordId, homeBranch: "NORTH", currentBranch: "NORTH", barcode: "2026-0001", callNumber: "", itemType: "BOOK", now: now.toISOString(), actor: "test" });
    await db.run("insert into patrons (card_number, first_name, category, email, status) values ('C1', 'Ada', 'STUDENT', 'ada@example.org.nz', 'active')");
    await db.run("insert into loans (item_id, patron_id, checked_out_at, due_at, channel) values (1, 1, '2026-10-01T00:00:00.000Z', '2026-11-10T00:00:00.000Z', 'desk')");
    const run = async (days: string) => {
      await save("overdue_days", days);
      return (await runNotices(db, now, async () => ({ ok: true }))).sent;
    };
    expect(await run("")).toBe(0);
    expect(await run("weekly")).toBe(0);
    expect(await run("1, 14, 28")).toBe(1);
    // Blank is none, not "due today".
    await save("overdue_days", "");
    await save("due_soon_days", "");
    await db.run("update loans set due_at = ?", [now.toISOString()]);
    expect((await runNotices(db, now, async () => ({ ok: true }))).sent).toBe(0);
  });

  it("Settings refuses days it couldn't read later", async () => {
    const { db } = await library();
    await db.run("insert into sessions (id_hash, email, patron_id, staff_role, csrf_token, expires_at, created_at) values (?, 'staff@example.org.nz', null, 'admin', 'csrf-test', '2027-01-01T00:00:00.000Z', ?)", [await sha256("staff"), now.toISOString()]);
    const app = createApp(db, { now: () => now });
    const post = (overdue: string, dueSoon = "3") => app.request("http://example.org.nz/staff/settings", {
      method: "POST", redirect: "manual",
      headers: { cookie: "session=staff", "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ csrf: "csrf-test", overdue_days: overdue, due_soon_days: dueSoon }).toString(),
    });
    expect((await post("weekly")).status).toBe(400);
    expect((await post("1", "7, 3")).status).toBe(400);
    expect((await post("1, 14")).status).toBeLessThan(400);
    expect(await db.get("select value from settings where key = 'overdue_days'")).toEqual({ value: "1, 14" });
  });
});
