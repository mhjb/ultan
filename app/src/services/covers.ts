import { COVER_IMAGE_TYPES } from "../domain/images.ts";
import { z } from "zod";

const IMAGE_TYPES = COVER_IMAGE_TYPES;
const COVER_HOSTS = new Set(["books.google.com", "books.googleusercontent.com", "covers.openlibrary.org"]);
const COVER_LIMIT = 1_000_000;
const MAX_REDIRECTS = 2;

const googleBooksSchema = z.object({
  items: z.array(z.object({
    id: z.string().optional(),
    volumeInfo: z.object({
      title: z.string().optional(),
      authors: z.array(z.string()).optional(),
      imageLinks: z.object({
        thumbnail: z.string().optional(),
        smallThumbnail: z.string().optional(),
      }).optional(),
    }).optional(),
  })).optional(),
});

const openLibrarySearchSchema = z.object({
  docs: z.array(z.object({
    title: z.string().optional(),
    author_name: z.array(z.string()).optional(),
    cover_i: z.number().optional(),
  })).optional(),
});

export type CoverBytes = { bytes: Uint8Array; contentType: string };

export type CoverSuggestion = {
  coverId: number;
  title: string;
  author: string;
  thumbUrl: string;
};

export type GoogleCoverSuggestion = {
  volumeId: string;
  title: string;
  author: string;
  thumbUrl: string;
};

const GOOGLE_VOLUME_ID = /^[A-Za-z0-9_-]{6,24}$/;

export type FetchCoverOptions = {
  googleApiKey?: string;
  fetchImpl?: typeof fetch;
};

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
  <rect width="120" height="180" fill="#FFFFFF"/>
  <rect x="1" y="1" width="118" height="178" fill="none" stroke="#D9D6CF"/>
  <text x="10" y="28" font-family="sans-serif" font-size="12" fill="#1A1A18">${safeTitle}</text>
  <text x="10" y="52" font-family="sans-serif" font-size="10" fill="#55534D">${safeAuthor}</text>
</svg>`;
}

/** Look up a cover image by ISBN: Google Books, then Open Library. */
export async function fetchCover(
  isbn: string,
  fetchImplOrOptions: typeof fetch | FetchCoverOptions = fetch,
): Promise<CoverBytes | null> {
  const options = typeof fetchImplOrOptions === "function"
    ? { fetchImpl: fetchImplOrOptions }
    : fetchImplOrOptions;
  const fetchImpl = options.fetchImpl ?? fetch;
  const digits = isbn.replace(/[^0-9Xx]/g, "");
  if (digits.length < 10) return null;
  const googleUrl = new URL("https://www.googleapis.com/books/v1/volumes");
  googleUrl.searchParams.set("q", `isbn:${digits}`);
  if (options.googleApiKey) googleUrl.searchParams.set("key", options.googleApiKey);
  const google = await readJson(fetchImpl, googleUrl.toString());
  const thumbnail = googleImage(google);
  if (thumbnail) {
    const image = await readImage(fetchImpl, thumbnail);
    if (image) return image;
  }
  return readImage(fetchImpl, `https://covers.openlibrary.org/b/isbn/${encodeURIComponent(digits)}-M.jpg?default=false`);
}

/** Try each ISBN, then Open Library by title and author. */
export async function fetchCoverForRecord(input: {
  isbns: string[];
  title: string;
  author: string;
  googleApiKey?: string;
  fetchImpl?: typeof fetch;
}): Promise<{ cover: CoverBytes; via: "isbn" | "title"; isbn?: string } | null> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const seen = new Set<string>();
  for (const raw of input.isbns) {
    const digits = raw.replace(/[^0-9Xx]/g, "");
    if (digits.length < 10 || seen.has(digits)) continue;
    seen.add(digits);
    const cover = await fetchCover(digits, { googleApiKey: input.googleApiKey, fetchImpl });
    if (cover) return { cover, via: "isbn", isbn: digits };
  }
  const byTitle = await fetchCoverByTitleAuthor(input.title, input.author, fetchImpl);
  if (byTitle) return { cover: byTitle, via: "title" };
  return null;
}

/** Open Library search suggestions for staff to pick a cover. */
export async function suggestOpenLibraryCovers(
  title: string,
  author: string,
  fetchImpl: typeof fetch = fetch,
  limit = 3,
): Promise<CoverSuggestion[]> {
  const docs = await openLibraryDocs(title, author, fetchImpl, Math.max(limit, 5));
  const out: CoverSuggestion[] = [];
  for (const doc of docs) {
    if (doc.cover_i == null) continue;
    out.push({
      coverId: doc.cover_i,
      title: doc.title ?? title,
      author: doc.author_name?.[0] ?? author,
      thumbUrl: `https://covers.openlibrary.org/b/id/${doc.cover_i}-M.jpg`,
    });
    if (out.length >= limit) break;
  }
  return out;
}

/** Google Books search suggestions for staff to pick a cover (title and author). */
export async function suggestGoogleBooksCovers(
  title: string,
  author: string,
  options: { googleApiKey?: string; fetchImpl?: typeof fetch; limit?: number } = {},
): Promise<GoogleCoverSuggestion[]> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const limit = options.limit ?? 3;
  const qTitle = searchTerm(title.split(/\s[:/;=]\s?/)[0] ?? "");
  if (!qTitle) return [];
  const qAuthor = searchTerm(author.split(",")[0] ?? "").split(" ").at(-1) ?? "";
  const url = new URL("https://www.googleapis.com/books/v1/volumes");
  url.searchParams.set("q", qAuthor ? `intitle:"${qTitle}" inauthor:${qAuthor}` : `intitle:"${qTitle}"`);
  url.searchParams.set("printType", "books");
  url.searchParams.set("maxResults", String(Math.max(limit * 2, 5)));
  if (options.googleApiKey) url.searchParams.set("key", options.googleApiKey);
  const parsed = googleBooksSchema.safeParse(await readJson(fetchImpl, url.toString()));
  if (!parsed.success) return [];
  const out: GoogleCoverSuggestion[] = [];
  const seen = new Set<string>();
  for (const item of parsed.data.items ?? []) {
    const volumeId = item.id ?? "";
    const links = item.volumeInfo?.imageLinks;
    if (!GOOGLE_VOLUME_ID.test(volumeId) || seen.has(volumeId) || !(links?.thumbnail || links?.smallThumbnail)) continue;
    seen.add(volumeId);
    out.push({
      volumeId,
      title: item.volumeInfo?.title ?? title,
      author: item.volumeInfo?.authors?.[0] ?? author,
      thumbUrl: googleCoverUrl(volumeId) ?? "",
    });
    if (out.length >= limit) break;
  }
  return out;
}

/** Front-cover image URL for a Google Books volume id, or null if the id is not plausible. */
export function googleCoverUrl(volumeId: string): string | null {
  if (!GOOGLE_VOLUME_ID.test(volumeId)) return null;
  const url = new URL("https://books.google.com/books/content");
  url.searchParams.set("id", volumeId);
  url.searchParams.set("printsec", "frontcover");
  url.searchParams.set("img", "1");
  url.searchParams.set("zoom", "1");
  return url.toString();
}

export async function fetchGoogleBooksCoverById(
  volumeId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<CoverBytes | null> {
  const url = googleCoverUrl(volumeId);
  return url ? readImage(fetchImpl, url) : null;
}

export async function fetchOpenLibraryCoverById(
  coverId: number,
  fetchImpl: typeof fetch = fetch,
): Promise<CoverBytes | null> {
  if (!Number.isInteger(coverId) || coverId <= 0) return null;
  return readImage(fetchImpl, `https://covers.openlibrary.org/b/id/${coverId}-M.jpg`);
}

async function fetchCoverByTitleAuthor(
  title: string,
  author: string,
  fetchImpl: typeof fetch,
): Promise<CoverBytes | null> {
  const docs = await openLibraryDocs(title, author, fetchImpl, 5);
  for (const doc of docs) {
    if (doc.cover_i == null) continue;
    const image = await fetchOpenLibraryCoverById(doc.cover_i, fetchImpl);
    if (image) return image;
  }
  return null;
}

async function openLibraryDocs(
  title: string,
  author: string,
  fetchImpl: typeof fetch,
  limit: number,
): Promise<{ title?: string; author_name?: string[]; cover_i?: number }[]> {
  const qTitle = title.trim();
  if (!qTitle) return [];
  const url = new URL("https://openlibrary.org/search.json");
  url.searchParams.set("title", qTitle);
  if (author.trim()) url.searchParams.set("author", author.trim());
  url.searchParams.set("limit", String(limit));
  const payload = await readJson(fetchImpl, url.toString());
  const parsed = openLibrarySearchSchema.safeParse(payload);
  return parsed.success ? (parsed.data.docs ?? []) : [];
}

function googleImage(payload: unknown): string | null {
  const parsed = googleBooksSchema.safeParse(payload);
  if (!parsed.success) return null;
  const links = parsed.data.items?.[0]?.volumeInfo?.imageLinks;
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
  if (url.protocol !== "https:" || url.username || url.password || !hostAllowed(url.hostname)) return null;
  return url.toString();
}

function hostAllowed(hostname: string): boolean {
  return COVER_HOSTS.has(hostname) || hostname === "archive.org" || hostname.endsWith(".archive.org");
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
    let current = url;
    for (let redirect = 0; redirect <= MAX_REDIRECTS; redirect++) {
      const response = await fetchImpl(current, { signal: controller.signal, redirect: "manual" });
      if (response.status < 300 || response.status >= 400 || redirect === MAX_REDIRECTS) return response;
      const location = response.headers.get("location");
      await response.body?.cancel().catch(() => undefined);
      if (!location) return response;
      const next = coverImageUrl(new URL(location, current).toString());
      if (!next) return null;
      current = next;
    }
    return null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function searchTerm(value: string): string {
  return value.replace(/[^\p{L}\p{N}\s'-]+/gu, " ").replace(/\s+/g, " ").trim().slice(0, 100);
}

function escapeXml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}
