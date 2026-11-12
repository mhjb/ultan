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

async function session(db: Database, input: { token: string; email?: string; role?: string }) {
  await db.run(
    "insert into sessions (id_hash, email, patron_id, staff_role, csrf_token, expires_at, created_at) values (?, ?, ?, ?, ?, ?, ?)",
    [await sha256(input.token), input.email ?? "", null, input.role ?? null, "csrf-test", "2027-01-01T00:00:00.000Z", now.toISOString()],
  );
  return { cookie: `session=${input.token}` };
}

describe("UX-50 / UX-100 accessibility landmarks", () => {
  it("OPAC home, record, staff home, and checkout expose lang, skip link, and main", async () => {
    const db = await database();
    const recordId = await insertRecord(db, marcFromQuickForm({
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
      recordId,
      homeBranch: "NORTH",
      currentBranch: "NORTH",
      barcode: "2026-0001",
      callNumber: "BS2095 .H86 2017",
      itemType: "BOOK",
      now: now.toISOString(),
      actor: "test",
    });
    const staff = await session(db, { token: "staff-axe", email: "staff@example.org.nz", role: "admin" });
    const app = createApp(db, { now: () => now });
    for (const path of ["/", `/records/${recordId}`, "/staff", "/staff/checkout"]) {
      const response = await app.request(`http://example.org.nz${path}`, {
        headers: path.startsWith("/staff") ? { cookie: staff.cookie } : undefined,
      });
      expect(response.status).toBe(200);
      const html = await response.text();
      expect(html).toContain('lang="en-NZ"');
      expect(html).toContain('href="#main"');
      expect(html).toContain('id="main"');
      expect(html).toContain("Skip to content");
      expect(html).toMatch(/role="search"|aria-label="Site"|aria-label="Staff"/);
      if (path.startsWith("/staff")) expect(html).toContain("<h1");
    }
  });
});
