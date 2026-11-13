import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { APP_VERSION, appVersionLabel } from "../../src/lib/version.ts";

describe("application version", () => {
  it("matches package.json and formats the footer label", () => {
    const pkg = JSON.parse(readFileSync(fileURLToPath(new URL("../../package.json", import.meta.url)), "utf8")) as { version: string };
    expect(APP_VERSION).toBe(pkg.version);
    expect(APP_VERSION).toBe("0.3.3");
    expect(appVersionLabel()).toBe("v0.3.3");
  });
});
