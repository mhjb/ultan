/**
 * A path on this site that is safe to redirect to, or undefined. Browsers drop tabs and line breaks and read
 * a backslash as a slash, so the value is parsed the way a browser would and must stay on the same origin.
 */
export function safeLocalPath(value: string | undefined): string | undefined {
  if (!value?.startsWith("/")) return undefined;
  const base = "http://local.invalid";
  let url: URL;
  try {
    url = new URL(value, base);
  } catch {
    return undefined;
  }
  if (url.origin !== base) return undefined;
  const path = `${url.pathname}${url.search}${url.hash}`;
  // "/.//host" resolves to "//host", which a browser would treat as another site.
  return path.startsWith("//") ? undefined : path;
}
