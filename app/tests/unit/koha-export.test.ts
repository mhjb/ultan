import { describe, expect, it } from "vitest";
import { KOHA_EXPORTS, parseJsonlRows } from "../../scripts/koha-export.ts";

describe("koha-export", () => {
  it("lists every table from koha-export.sql", () => {
    const names = new Set(KOHA_EXPORTS.map((row) => row.file));
    expect(names.has("borrowers.jsonl")).toBe(true);
    expect(names.has("issues.jsonl")).toBe(true);
    expect(names.has("circulation_rules.jsonl")).toBe(true);
    expect(names.has("records.jsonl")).toBe(true);
    expect(KOHA_EXPORTS.length).toBeGreaterThanOrEqual(17);
  });

  it("parses one JSON object per line from mysql -N output", () => {
    const stdout = `{"borrowernumber":1,"cardnumber":"C0001"}\n{"borrowernumber":2,"cardnumber":"C0002"}\n`;
    const parsed = parseJsonlRows(stdout);
    expect(parsed.rows).toHaveLength(2);
    expect(parsed.bad).toBe(0);
  });
});