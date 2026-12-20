import { describe, expect, it } from "vitest";
import {
  DEFAULT_THEME,
  contrastRatio,
  parseThemeColour,
  parseThemeFont,
  textOnColour,
  themeCss,
  themeFromSettings,
} from "../../src/domain/theme.ts";

describe("BRAND-6 theme settings", () => {
  it("BRAND-6 leaves the house style alone when nothing is set", () => {
    expect(themeCss(DEFAULT_THEME)).toBe("");
    expect(themeCss(themeFromSettings({}))).toBe("");
    expect(themeCss(themeFromSettings({ theme_colour: "", theme_heading_font: "plex", theme_body_font: "plex" }))).toBe("");
  });

  it("BRAND-6 accepts only hex colours and normalises them", () => {
    expect(parseThemeColour("#a22534")).toBe("#A22534");
    expect(parseThemeColour("a22534")).toBe("#A22534");
    expect(parseThemeColour("#abc")).toBe("#AABBCC");
    expect(parseThemeColour("red")).toBeNull();
    expect(parseThemeColour("#a22534; } body { display:none")).toBeNull();
    expect(parseThemeColour("")).toBeNull();
  });

  it("BRAND-6 puts white text on dark colours and ink on light ones, readable either way", () => {
    expect(textOnColour("#A22534")).toBe("#FFFFFF");
    expect(textOnColour("#F5C400")).toBe("#1A1A18");
    for (const colour of ["#A22534", "#F5C400", "#1B6E3A", "#D9D6CF"]) {
      expect(contrastRatio(colour, textOnColour(colour))).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("BRAND-6 only allows the bundled fonts", () => {
    expect(parseThemeFont("lora")).toBe("lora");
    expect(parseThemeFont("raleway")).toBe("raleway");
    expect(parseThemeFont("Comic Sans")).toBe("plex");
    expect(parseThemeFont("toString")).toBe("plex");
    expect(parseThemeFont(null)).toBe("plex");
  });

  it("BRAND-6 writes custom properties for colour, fonts and the header picture", () => {
    const css = themeCss(
      themeFromSettings({ theme_colour: "#A22534", theme_heading_font: "lora", theme_body_font: "raleway", theme_header_image: "1766259000000" }),
    );
    expect(css).toContain("--accent: #A22534");
    expect(css).toContain("--on-accent: #FFFFFF");
    expect(css).toContain(`--heading: "Lora"`);
    expect(css).toContain(`--sans: "Raleway"`);
    expect(css).toContain(`--band-image: url("/theme/header-image?v=1766259000000")`);
    // Plex headings over a Lora body still name Plex, since --heading defaults to --sans.
    expect(themeCss(themeFromSettings({ theme_body_font: "lora" }))).toContain(`--heading: "IBM Plex Sans"`);
    // A version that is not a number is ignored rather than written into CSS.
    expect(themeFromSettings({ theme_header_image: "x\");}" }).headerImage).toBeNull();
  });
});
