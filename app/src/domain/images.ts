/** OPAC-7: image types a cover may be uploaded, fetched and served as. AVIF is included: every current browser shows it. */
export const COVER_IMAGE_TYPES: ReadonlySet<string> = new Set(["image/jpeg", "image/png", "image/webp", "image/gif", "image/avif"]);

/** The cover file picker's accept list, from the same types. */
export const COVER_ACCEPT = [...COVER_IMAGE_TYPES].join(",");
