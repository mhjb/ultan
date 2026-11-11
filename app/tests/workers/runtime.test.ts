import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { Marc } from "marcjs";
import { normaliseForSearch } from "../../src/domain/text.ts";

type D1 = {
  exec(sql: string): Promise<unknown>;
  prepare(sql: string): {
    bind(...values: unknown[]): {
      all<T>(): Promise<{ results: T[] }>;
    };
  };
  batch(statements: unknown[]): Promise<unknown>;
};

const xml = `<record xmlns="http://www.loc.gov/MARC21/slim"><leader>00000nam a2200000 i 4500</leader><datafield tag="245" ind1="1" ind2="0"><subfield code="a">Example title</subfield></datafield></record>`;

describe("workers runtime", () => {
  it("reads MARCXML and writes ISO 2709", () => {
    const record = Marc.parse(xml, "marcxml");
    const iso = record.as("iso2709");
    expect(Marc.parse(iso, "iso2709").mij()).toMatchObject({ fields: expect.any(Array) });
  });

  it("OPAC-1 FTS5 matches text normalised in the app", async () => {
    const db = env.DB as D1;
    await db.exec("create virtual table if not exists probe using fts5(title)");
    await db.exec("delete from probe");
    await db.prepare("insert into probe (title) values (?)").bind(normaliseForSearch("Küng")).all();
    const found = await db.prepare("select title from probe where probe match ?").bind("kung").all<{ title: string }>();
    expect(found.results.map((row) => row.title)).toContain("kung");
  });

  it("CIRC-1 db.batch applies every statement", async () => {
    const db = env.DB as D1;
    await db.exec("create table if not exists batch_probe (id integer primary key, label text)");
    await db.exec("delete from batch_probe");
    await db.batch([
      db.prepare("insert into batch_probe (label) values (?)").bind("one"),
      db.prepare("insert into batch_probe (label) values (?)").bind("two"),
    ]);
    const rows = await db.prepare("select label from batch_probe order by id").bind().all<{ label: string }>();
    expect(rows.results.map((row) => row.label)).toEqual(["one", "two"]);
  });
});
