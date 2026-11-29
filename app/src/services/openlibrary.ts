import { z } from "zod";
import { openLibraryToMarc } from "../domain/finish.ts";
import { lcFromOpenLibrary } from "../domain/lc-lookup.ts";

const bookSchema = z.object({
  title: z.string().optional(),
  authors: z.array(z.object({ name: z.string() })).optional(),
  publishers: z.array(z.object({ name: z.string() })).optional(),
  publish_date: z.string().optional(),
});

/** COPY-3: Open Library by ISBN, only from openlibrary.org, five seconds. */
export async function fetchOpenLibrary(isbn: string, fetchImpl: typeof fetch = fetch) {
  const digits = isbn.replace(/[^0-9Xx]/g, "");
  if (digits.length < 10) return null;
  const url = new URL("https://openlibrary.org/api/books");
  url.searchParams.set("bibkeys", `ISBN:${digits}`);
  url.searchParams.set("format", "json");
  url.searchParams.set("jscmd", "data");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  let response: Response;
  try {
    response = await fetchImpl(url, { signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
  if (!response.ok) return null;
  const payload: unknown = await response.json();
  const record = z.record(z.string(), bookSchema).safeParse(payload);
  if (!record.success) return null;
  const book = Object.values(record.data)[0];
  const lcClass = lcFromOpenLibrary(payload) ?? undefined;
  if (!book?.title) return null;
  return openLibraryToMarc({
    title: book.title,
    authors: (book.authors ?? []).map((author) => author.name),
    publisher: book.publishers?.[0]?.name ?? "",
    year: book.publish_date?.match(/\d{4}/)?.[0] ?? "",
    isbn: digits,
    lcClass,
  });
}
