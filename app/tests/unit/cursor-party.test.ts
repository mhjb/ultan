import { describe, expect, it } from "vitest";
import { contentSecurityPolicy, cursorPartyScript, cursorPartyTag } from "../../src/domain/cursor-party.ts";

describe("BRAND-7 cursor party", () => {
  it("BRAND-7 accepts only an https .js address and derives its origins", () => {
    expect(cursorPartyScript("https://cursors.example.org.nz/cursors.js")).toEqual({
      src: "https://cursors.example.org.nz/cursors.js",
      origin: "https://cursors.example.org.nz",
      socket: "wss://cursors.example.org.nz",
    });
    expect(cursorPartyScript("  https://cursors.example.org.nz:8443/cursors.js ")?.socket).toBe("wss://cursors.example.org.nz:8443");
    for (const bad of ["", null, undefined, "http://cursors.example.org.nz/cursors.js", "https://cursors.example.org.nz/", "javascript:alert(1)//.js", "https://user:pw@cursors.example.org.nz/cursors.js", "not a url.js"]) {
      expect(cursorPartyScript(bad)).toBeNull();
    }
  });

  it("BRAND-7 escapes the script address", () => {
    const party = cursorPartyScript('https://cursors.example.org.nz/cursors.js?a=1&b="x"');
    expect(party).not.toBeNull();
    expect(cursorPartyTag(party!)).toBe('<script src="https://cursors.example.org.nz/cursors.js?a=1&amp;b=%22x%22"></script>');
  });

  it("BRAND-7 widens the CSP only for the cursor party server, and keeps the house policy otherwise", () => {
    const plain = contentSecurityPolicy({ analytics: false, cursorParty: null });
    expect(plain).toBe(
      "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; script-src 'self' 'wasm-unsafe-eval' 'unsafe-eval'; connect-src 'self'; frame-ancestors 'none'",
    );
    const both = contentSecurityPolicy({ analytics: true, cursorParty: cursorPartyScript("https://cursors.example.org.nz/cursors.js") });
    expect(both).toContain("script-src 'self' 'wasm-unsafe-eval' 'unsafe-eval' https://static.cloudflareinsights.com https://cursors.example.org.nz;");
    expect(both).toContain("connect-src 'self' https://cloudflareinsights.com https://cursors.example.org.nz wss://cursors.example.org.nz;");
  });
});
