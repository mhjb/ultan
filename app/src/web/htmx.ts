import type { Context } from "hono";

export function isHtmx(c: Context): boolean {
  return c.req.header("HX-Request") === "true";
}

/** Prefer a fragment for HTMX; full page for no-JS posts. */
export function renderDesk(c: Context, fragment: unknown, fullPage: unknown, status = 200) {
  return c.html((isHtmx(c) ? fragment : fullPage) as string, status as 200);
}

/** Business-rule / validation failures that should still swap into the workspace. */
export function renderDeskError(c: Context, fragment: unknown, fullPage: unknown) {
  return renderDesk(c, fragment, fullPage, 422);
}
