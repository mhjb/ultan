const IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);
const COVER_HOSTS = new Set(["books.google.com", "books.googleusercontent.com", "covers.openlibrary.org"]);
const COVER_LIMIT = 1_000_000;

export type CoverBytes = { bytes: Uint8Array; contentType: string };

export function coverRecordKey(recordId: number): string {
  return `covers/record/${recordId}`;
}

export function coverIsbnKey(isbn: string): string {
  return `covers/isbn/${isbn}`;
}

export function coverPlaceholder(title: string, author: string): string {
  const safeTitle = escapeXml(title || "Untitled").slice(0, 80);
  const safeAuthor = escapeXml(author).slice(0, 60);
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="120" height="180" viewBox="0 0 120 180">
  <rect width="120" height="180" fill="#f4efe6"/>
  <rect x="1" y="1" width="118" height="178" fill="none" stroke="#c4b49a"/>
  <text x="10" y="28" font-family="sans-serif" font-size="12" fill="#1c1915">${safeTitle}</text>
  <text x="10" y="52" font-family="sans-serif" font-size="10" fill="#6b645b">${safeAuthor}</text>
</svg>`;
}

/** Look up a cover image: Google Books, then Open Library. */
export async function fetchCover(isbn: string, fetchImpl: typeof fetch = fetch): Promise<CoverBytes | null> {
  const digits = isbn.replace(/[^0-9Xx]/g, "");
  if (digits.length < 10) return null;
  const google = await readJson(fetchImpl, `https://www.googleapis.com/books/v1/volumes?q=isbn:${encodeURIComponent(digits)}`);
  const thumbnail = googleImage(google);
  if (thumbnail) {
    const image = await readImage(fetchImpl, thumbnail);
    if (image) return image;
  }
  return readImage(fetchImpl, `https://covers.openlibrary.org/b/isbn/${encodeURIComponent(digits)}-M.jpg?default=false`);
}

function googleImage(payload: unknown): string | null {
  if (!payload || typeof payload !== "object") return null;
  const items = (payload as { items?: { volumeInfo?: { imageLinks?: { thumbnail?: string; smallThumbnail?: string } } }[] }).items;
  const links = items?.[0]?.volumeInfo?.imageLinks;
  const raw = links?.thumbnail || links?.smallThumbnail || "";
  if (!raw) return null;
  return coverImageUrl(raw.replace(/^http:\/\//, "https://"));
}

export function coverImageUrl(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username || url.password || !COVER_HOSTS.has(url.hostname)) return null;
  return url.toString();
}

async function readJson(fetchImpl: typeof fetch, url: string): Promise<unknown> {
  const response = await request(fetchImpl, url);
  if (!response?.ok) return null;
  return response.json().catch(() => null);
}

async function readImage(fetchImpl: typeof fetch, url: string): Promise<CoverBytes | null> {
  const allowed = coverImageUrl(url);
  if (!allowed) return null;
  const response = await request(fetchImpl, allowed);
  if (!response?.ok) return null;
  const contentType = (response.headers.get("content-type") ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  if (!IMAGE_TYPES.has(contentType)) return null;
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.byteLength === 0 || bytes.byteLength > COVER_LIMIT) return null;
  return { bytes, contentType };
}

async function request(fetchImpl: typeof fetch, url: string): Promise<Response | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    return await fetchImpl(url, { signal: controller.signal, redirect: "manual" });
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function escapeXml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}
