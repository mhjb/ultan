import { describe, expect, it } from "vitest";
import {
  coverImageUrl,
  fetchCover,
  fetchCoverForRecord,
  fetchGoogleBooksCoverById,
  googleCoverUrl,
  suggestGoogleBooksCovers,
  suggestOpenLibraryCovers,
} from "../../src/services/covers.ts";

const ISBN = "9780000000001";
const JPEG = Uint8Array.of(0xff, 0xd8, 0xff);

describe("OPAC-7 cover lookup", () => {
  it("follows Open Library through archive.org and refuses any other host", async () => {
    expect(coverImageUrl("https://archive.org/download/example.jpg")).toBe("https://archive.org/download/example.jpg");
    expect(coverImageUrl("https://ia600703.us.archive.org/example.jpg")).toBe("https://ia600703.us.archive.org/example.jpg");
    expect(coverImageUrl("http://archive.org/example.jpg")).toBeNull();
    expect(coverImageUrl("https://user:pass@archive.org/example.jpg")).toBeNull();
    expect(coverImageUrl("https://evil.example/example.jpg")).toBeNull();
    expect(coverImageUrl("https://archive.org.evil.example/example.jpg")).toBeNull();

    const calls: string[] = [];
    const cover = await fetchCover(ISBN, async (input) => {
      const url = String(input);
      calls.push(new URL(url).hostname);
      if (url.includes("googleapis.com")) return new Response("no", { status: 429 });
      if (url.startsWith("https://covers.openlibrary.org/")) {
        return new Response(null, { status: 302, headers: { location: "https://archive.org/download/example.jpg" } });
      }
      if (url === "https://archive.org/download/example.jpg") {
        return new Response(null, {
          status: 302,
          headers: { location: "https://ia600703.us.archive.org/example.jpg", "content-type": "image/jpeg" },
        });
      }
      if (url === "https://ia600703.us.archive.org/example.jpg") {
        return new Response(JPEG, { headers: { "content-type": "image/jpeg" } });
      }
      return new Response("no", { status: 404 });
    });
    expect(cover?.contentType).toBe("image/jpeg");
    expect(cover?.bytes).toEqual(JPEG);
    expect(calls).toEqual(["www.googleapis.com", "covers.openlibrary.org", "archive.org", "ia600703.us.archive.org"]);
  });

  it("does not fetch a redirect outside the cover hosts", async () => {
    const calls: string[] = [];
    const cover = await fetchCover(ISBN, async (input) => {
      const url = String(input);
      calls.push(new URL(url).hostname);
      if (url.includes("googleapis.com")) return Response.json({ items: [] });
      return new Response(null, { status: 302, headers: { location: "https://evil.example/cover.jpg" } });
    });
    expect(cover).toBeNull();
    expect(calls).toEqual(["www.googleapis.com", "covers.openlibrary.org"]);
  });

  it("follows a Google Books image onto books.googleusercontent.com", async () => {
    const cover = await fetchCover(ISBN, async (input) => {
      const url = String(input);
      if (url.includes("googleapis.com")) {
        return Response.json({ items: [{ volumeInfo: { imageLinks: { thumbnail: "http://books.google.com/books/content?id=example" } } }] });
      }
      if (url.startsWith("https://books.google.com/")) {
        return new Response(null, { status: 302, headers: { location: "https://books.googleusercontent.com/books/content?id=example" } });
      }
      return new Response(JPEG, { headers: { "content-type": "image/jpeg" } });
    });
    expect(cover?.contentType).toBe("image/jpeg");
    expect(cover?.bytes).toEqual(JPEG);
  });

  it("passes a Google Books API key on the volumes request", async () => {
    let googleUrl = "";
    await fetchCover(ISBN, {
      googleApiKey: "test-key",
      fetchImpl: async (input) => {
        const url = String(input);
        if (url.includes("googleapis.com")) {
          googleUrl = url;
          return Response.json({ items: [] });
        }
        return new Response("no", { status: 404 });
      },
    });
    expect(googleUrl).toContain("key=test-key");
    expect(googleUrl).toContain(`isbn%3A${ISBN}`);
  });

  it("tries every ISBN then falls back to Open Library title search", async () => {
    const calls: string[] = [];
    const result = await fetchCoverForRecord({
      isbns: ["0000000000", "9780000000002"],
      title: "Seven types of atheism",
      author: "Gray, John",
      fetchImpl: async (input) => {
        const url = String(input);
        calls.push(url.split("?")[0]!);
        if (url.includes("googleapis.com")) return new Response("no", { status: 429 });
        if (url.includes("covers.openlibrary.org/b/isbn/")) return new Response("no", { status: 404 });
        if (url.includes("openlibrary.org/search.json")) {
          return Response.json({
            docs: [{ title: "Seven Types of Atheism", author_name: ["John Gray"], cover_i: 9095032 }],
          });
        }
        if (url.includes("covers.openlibrary.org/b/id/9095032")) {
          return new Response(JPEG, { headers: { "content-type": "image/jpeg" } });
        }
        return new Response("no", { status: 404 });
      },
    });
    expect(result?.via).toBe("title");
    expect(result?.cover.bytes).toEqual(JPEG);
    expect(calls.some((url) => url.includes("isbn/0000000000"))).toBe(true);
    expect(calls.some((url) => url.includes("isbn/9780000000002"))).toBe(true);
    expect(calls.some((url) => url.includes("search.json"))).toBe(true);
  });

  it("suggests Open Library covers for staff", async () => {
    const suggestions = await suggestOpenLibraryCovers("Archaeology", "Gray", async (input) => {
      const url = String(input);
      if (url.includes("search.json")) {
        return Response.json({
          docs: [
            { title: "Archaeology and the Old Testament world", author_name: ["John Gray"], cover_i: 6638730 },
            { title: "Other", author_name: ["Gray"], cover_i: 1 },
            { title: "No cover", author_name: ["Gray"] },
          ],
        });
      }
      return new Response("no", { status: 404 });
    }, 2);
    expect(suggestions).toHaveLength(2);
    expect(suggestions[0]?.coverId).toBe(6638730);
    expect(suggestions[0]?.thumbUrl).toContain("/b/id/6638730-M.jpg");
  });

  it("suggests Google Books covers for staff by title and author surname", async () => {
    let searchUrl = "";
    const suggestions = await suggestGoogleBooksCovers("Archaeology and the Old Testament world / John Gray.", "Gray, John", {
      googleApiKey: "test-key",
      limit: 2,
      fetchImpl: async (input) => {
        const url = String(input);
        if (url.includes("googleapis.com")) {
          searchUrl = url;
          return Response.json({
            items: [
              { id: "abcDEF123_-", volumeInfo: { title: "Archaeology and the Old Testament World", authors: ["John Gray"], imageLinks: { thumbnail: "http://books.google.com/books/content?id=abcDEF123_-" } } },
              { id: "noImage0001", volumeInfo: { title: "No image" } },
              { id: "bad id!", volumeInfo: { imageLinks: { thumbnail: "http://books.google.com/x" } } },
              { id: "abcDEF123_-", volumeInfo: { imageLinks: { thumbnail: "http://books.google.com/dup" } } },
              { id: "second00002", volumeInfo: { title: "Second", imageLinks: { smallThumbnail: "http://books.google.com/y" } } },
              { id: "third000003", volumeInfo: { title: "Third", imageLinks: { thumbnail: "http://books.google.com/z" } } },
            ],
          });
        }
        return new Response("no", { status: 404 });
      },
    });
    const q = new URL(searchUrl).searchParams;
    expect(q.get("q")).toBe('intitle:"Archaeology and the Old Testament world" inauthor:Gray');
    expect(q.get("key")).toBe("test-key");
    expect(suggestions.map((row) => row.volumeId)).toEqual(["abcDEF123_-", "second00002"]);
    expect(suggestions[0]?.author).toBe("John Gray");
    expect(suggestions[0]?.thumbUrl).toBe("https://books.google.com/books/content?id=abcDEF123_-&printsec=frontcover&img=1&zoom=1");
  });

  it("returns no Google Books suggestions when the search fails", async () => {
    const suggestions = await suggestGoogleBooksCovers("Archaeology", "", {
      fetchImpl: async () => new Response("quota", { status: 429 }),
    });
    expect(suggestions).toEqual([]);
  });

  it("fetches a Google Books cover only for a plausible volume id", async () => {
    expect(googleCoverUrl("../../evil")).toBeNull();
    expect(googleCoverUrl("x")).toBeNull();
    const calls: string[] = [];
    const fetchImpl: typeof fetch = async (input) => {
      calls.push(String(input));
      return new Response(JPEG, { headers: { "content-type": "image/jpeg" } });
    };
    expect(await fetchGoogleBooksCoverById("bad/id", fetchImpl)).toBeNull();
    expect(calls).toEqual([]);
    const cover = await fetchGoogleBooksCoverById("abcDEF123_-", fetchImpl);
    expect(cover?.bytes).toEqual(JPEG);
    expect(calls[0]).toContain("https://books.google.com/books/content?id=abcDEF123_-");
  });
});
