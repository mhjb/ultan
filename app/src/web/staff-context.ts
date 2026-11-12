import type { Context } from "hono";
import { takeFlash } from "./flash.ts";

/** Props every staff Layout should get (UX-30 / UX-4). */
export function staffShell(c: Context, path = `${c.req.path}${c.req.url.includes("?") ? `?${c.req.url.split("?")[1]}` : ""}`) {
  return {
    staff: true as const,
    csrf: String(c.get("csrf") ?? ""),
    path,
    staffEmail: (c.get("email") as string) || undefined,
    isAdmin: c.get("staffRole") === "admin",
    flash: takeFlash(c),
    kicker: "Staff" as const,
  };
}
