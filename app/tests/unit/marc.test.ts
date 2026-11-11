import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const { Marc } = require("marcjs") as {
  Marc: {
    parse(raw: string, type: string): { as(type: string): string; mij(): { fields: unknown[] } };
  };
};

const xml = `<?xml version="1.0"?>
<record xmlns="http://www.loc.gov/MARC21/slim">
  <leader>00000nam a2200000 i 4500</leader>
  <datafield tag="245" ind1="1" ind2="0"><subfield code="a">Example title /</subfield></datafield>
</record>`;

describe("marcjs", () => {
  it("reads MARCXML and writes ISO 2709 that parses back to the same title", () => {
    const record = Marc.parse(xml, "marcxml");
    const iso = record.as("iso2709");
    const again = Marc.parse(iso, "iso2709");
    const title = JSON.stringify(again.mij());
    expect(title).toContain("Example title");
    expect(iso.charCodeAt(iso.length - 1)).toBe(0x1d);
  });
});
