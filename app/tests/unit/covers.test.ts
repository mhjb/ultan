import { describe, expect, it } from "vitest";
import {
  coverImageUrl,
  fetchCover,
  fetchCoverForRecord,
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
});
