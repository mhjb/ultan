import { describe, expect, it } from "vitest";
import { safeLocalPath } from "../../src/domain/local-path.ts";

describe("ACCT-1 safeLocalPath", () => {
  it("ACCT-1 keeps paths on this site", () => {
    for (const path of ["/", "/account", "/search?q=a%20b&page=2", "/records/1#copies"]) expect(safeLocalPath(path)).toBe(path);
  });

  it("ACCT-1 refuses anything a browser would send to another site", () => {
    for (const value of [undefined, "", "account", "https://evil.example", "//evil.example", "/\\evil.example", "/\t/evil.example", "/\n/evil.example", "/.//evil.example", "/x/..//evil.example"]) {
      expect(safeLocalPath(value)).toBeUndefined();
    }
  });
});
