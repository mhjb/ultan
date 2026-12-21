/**
 * BRAND-7: optional cursor party (live cursors, cursor chat and a visitor count) on public pages.
 * The library runs its own cursor-party server and gives Settings the address of its cursors.js.
 * Pure functions only: the request layer reads the setting, adds the script and widens the CSP.
 */

export type CursorParty = {
  /** The cursors.js address, exactly as it goes in the script tag. */
  src: string;
  /** https origin the script is loaded from. */
  origin: string;
  /** wss origin the script opens its socket to (the same host). */
  socket: string;
};

/** Accepts an https address of a .js file with no credentials; anything else turns the feature off. */
export function cursorPartyScript(value: string | null | undefined): CursorParty | null {
  const raw = (value ?? "").trim();
  if (!raw || raw.length > 300) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username || url.password || url.hash || !url.pathname.endsWith(".js")) return null;
  return { src: url.href, origin: url.origin, socket: `wss://${url.host}` };
}

/** The script tag, placed just before </body> so it can find the page it decorates. */
export function cursorPartyTag(party: CursorParty): string {
  return `<script src="${party.src.replaceAll("&", "&amp;").replaceAll('"', "&quot;")}"></script>`;
}

/** Response CSP: the house policy, plus the analytics beacon and the cursor party server when they are on. */
export function contentSecurityPolicy(options: { analytics: boolean; cursorParty: CursorParty | null }): string {
  const scripts = ["'self'", "'wasm-unsafe-eval'", "'unsafe-eval'"];
  const connect = ["'self'"];
  if (options.analytics) {
    scripts.push("https://static.cloudflareinsights.com");
    connect.push("https://cloudflareinsights.com");
  }
  if (options.cursorParty) {
    scripts.push(options.cursorParty.origin);
    connect.push(options.cursorParty.origin, options.cursorParty.socket);
  }
  return [
    "default-src 'self'",
    "img-src 'self' data: blob:",
    "media-src 'self' blob:",
    "worker-src 'self' blob:",
    "style-src 'self' 'unsafe-inline'",
    `script-src ${scripts.join(" ")}`,
    `connect-src ${connect.join(" ")}`,
    "frame-ancestors 'none'",
  ].join("; ");
}
