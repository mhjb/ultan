import { COVER_IMAGE_TYPES } from "../domain/images.ts";
import { googlePictureUrl } from "../domain/patrons.ts";

const PHOTO_TYPES = COVER_IMAGE_TYPES;
const PHOTO_LIMIT = 512 * 1024;

export type PatronPhoto = {
  bytes: Uint8Array;
  contentType: string;
};

/** Download a Google profile image. Anything that is not a small image from Google is ignored. */
export async function fetchGooglePicture(value: string, fetchImpl: typeof fetch = fetch): Promise<PatronPhoto | null> {
  const url = googlePictureUrl(value);
  if (!url) return null;
  return readPicture(url, fetchImpl, 0);
}

async function readPicture(url: string, fetchImpl: typeof fetch, hops: number): Promise<PatronPhoto | null> {
  if (hops > 2) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const response = await fetchImpl(url, { signal: controller.signal, redirect: "manual" });
    if (response.status >= 300 && response.status < 400) {
      const next = response.headers.get("location");
      if (!next) return null;
      const resolved = googlePictureUrl(new URL(next, url).toString());
      if (!resolved) return null;
      return readPicture(resolved, fetchImpl, hops + 1);
    }
    if (!response.ok) return null;
    const contentType = (response.headers.get("content-type") ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
    if (!PHOTO_TYPES.has(contentType)) return null;
    const declared = Number(response.headers.get("content-length") ?? "0");
    if (Number.isFinite(declared) && declared > PHOTO_LIMIT) return null;
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength === 0 || bytes.byteLength > PHOTO_LIMIT) return null;
    return { bytes, contentType };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
