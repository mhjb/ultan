/**
 * The name shown on pages, mail, labels, and the kiosk. Defaults to "Library".
 * A request sets the current name from the settings table; renaming never
 * changes database names, storage paths, or URLs.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { DEFAULT_THEME, type Theme } from "../domain/theme.ts";

const DEFAULT_NAME = "Library";

const current = new AsyncLocalStorage<{ name: string; shortName: string; theme: Theme }>();

export function libraryName(): string {
  return current.getStore()?.name || DEFAULT_NAME;
}

export function libraryShortName(): string {
  return current.getStore()?.shortName || DEFAULT_NAME;
}

/** BRAND-6: the library's Appearance settings for this request; the house style when unset. */
export function libraryTheme(): Theme {
  return current.getStore()?.theme ?? DEFAULT_THEME;
}

export function withLibraryIdentity<T>(
  name: string | null | undefined,
  shortName: string | null | undefined,
  fn: () => T,
  theme: Theme = DEFAULT_THEME,
): T {
  return current.run(
    {
      name: name?.trim() || DEFAULT_NAME,
      shortName: shortName?.trim() || DEFAULT_NAME,
      theme,
    },
    fn,
  );
}
