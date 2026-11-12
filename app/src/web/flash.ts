import type { Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";

const FLASH = "flash";

export function setFlash(c: Context, message: string) {
  setCookie(c, FLASH, message, { path: "/", maxAge: 60, httpOnly: true, sameSite: "Lax" });
}

export function takeFlash(c: Context): string | undefined {
  const value = getCookie(c, FLASH);
  if (value) deleteCookie(c, FLASH, { path: "/" });
  return value || undefined;
}

export function flashRedirect(c: Context, href: string, message: string) {
  setFlash(c, message);
  return c.redirect(href);
}
