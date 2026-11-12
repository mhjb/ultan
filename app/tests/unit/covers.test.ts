import { describe, expect, it } from "vitest";
import { coverImageUrl, fetchCover } from "../../src/services/covers.ts";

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
});
