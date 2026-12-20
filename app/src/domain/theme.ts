/**
 * BRAND-6: a library's own look. The house style is the default; Appearance settings may
 * override the accent colour, the heading and body fonts, and a picture behind the band.
 * Pure functions only: the request layer reads settings and injects the CSS these return.
 */

export const THEME_FONTS = {
  plex: { label: "IBM Plex Sans (default)", stack: `"IBM Plex Sans", system-ui, sans-serif`, regular: "/fonts/ibm-plex-sans-latin-400.woff2" },
  lora: { label: "Lora (serif)", stack: `"Lora", Georgia, serif`, regular: "/fonts/lora-latin-400.woff2" },
  raleway: { label: "Raleway (sans)", stack: `"Raleway", system-ui, sans-serif`, regular: "/fonts/raleway-latin-400.woff2" },
} as const;

export type ThemeFont = keyof typeof THEME_FONTS;

export type Theme = {
  /** #RRGGBB, or null for the house buttercup. */
  colour: string | null;
  headingFont: ThemeFont;
  bodyFont: ThemeFont;
  /** Cache-busting version of the uploaded band picture, or null when there is none. */
  headerImage: string | null;
};

export const DEFAULT_THEME: Theme = { colour: null, headingFont: "plex", bodyFont: "plex", headerImage: null };

/** House ink and white: the only text colours placed on the accent. */
const INK = "#1A1A18";
const WHITE = "#FFFFFF";
/** House buttercup, used for theme-color when no colour is set. */
export const DEFAULT_ACCENT = "#F5C400";

/** Accepts "#abc", "#aabbcc" or the same without "#"; returns "#AABBCC" or null. */
export function parseThemeColour(value: string | null | undefined): string | null {
  const raw = (value ?? "").trim().replace(/^#/, "");
  if (/^[0-9a-f]{3}$/i.test(raw)) {
    return `#${raw.split("").map((ch) => ch + ch).join("")}`.toUpperCase();
  }
  if (/^[0-9a-f]{6}$/i.test(raw)) return `#${raw}`.toUpperCase();
  return null;
}

export function parseThemeFont(value: string | null | undefined): ThemeFont {
  return value && Object.hasOwn(THEME_FONTS, value) ? (value as ThemeFont) : "plex";
}

function luminance(hex: string): number {
  const channel = (offset: number) => {
    const c = parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/** Ink or white, whichever reads better on the accent. */
export function textOnColour(hex: string): string {
  return contrastRatio(hex, WHITE) >= contrastRatio(hex, INK) ? WHITE : INK;
}

export function themeFromSettings(values: Record<string, string | null | undefined>): Theme {
  const version = (values.theme_header_image ?? "").trim();
  return {
    colour: parseThemeColour(values.theme_colour),
    headingFont: parseThemeFont(values.theme_heading_font),
    bodyFont: parseThemeFont(values.theme_body_font),
    headerImage: /^\d{1,20}$/.test(version) ? version : null,
  };
}

export function themeAccent(theme: Theme): string {
  return theme.colour ?? DEFAULT_ACCENT;
}

export function themeOnAccent(theme: Theme): string {
  return theme.colour ? textOnColour(theme.colour) : INK;
}

export const HEADER_IMAGE_PATH = "/theme/header-image";

/**
 * CSS custom properties for the theme, or "" when everything is default. Every value is
 * validated above (hex, fixed font stacks, numeric version), so the result is safe to inline.
 */
export function themeCss(theme: Theme): string {
  const vars: string[] = [];
  if (theme.colour) {
    vars.push(`--accent: ${theme.colour}`, `--on-accent: ${textOnColour(theme.colour)}`);
  }
  if (theme.bodyFont !== "plex") vars.push(`--sans: ${THEME_FONTS[theme.bodyFont].stack}`);
  if (theme.headingFont !== "plex" || theme.bodyFont !== "plex") {
    vars.push(`--heading: ${THEME_FONTS[theme.headingFont].stack}`);
  }
  if (theme.headerImage) vars.push(`--band-image: url("${HEADER_IMAGE_PATH}?v=${theme.headerImage}")`);
  return vars.length ? `:root { ${vars.join("; ")}; }` : "";
}
