import { libraryName, libraryShortName } from "../lib/brand.ts";

/** SEO-6: link-preview image. `wide` images (about 1.91:1) get the large card; book covers get the small one. */
export type SocialImage = {
  url: string;
  alt: string;
  wide: boolean;
  width?: number;
  height?: number;
};

export type SocialMeta = {
  title: string;
  description: string;
  url: string;
  type?: "website" | "book";
  image?: SocialImage | null;
  noindex?: boolean;
};

/** SEO-6: the generated default (scripts/generate-social-image.ts) and where staff uploads are kept. */
export const DEFAULT_SOCIAL_IMAGE = { path: "/social-default.png", width: 1200, height: 630 } as const;
export const SITE_SOCIAL_IMAGE_KEY = "site/social-image";
export const SITE_SOCIAL_IMAGE_PATH = "/social-image";

const DESCRIPTION_LIMIT = 200;

export function absoluteUrl(origin: string, path: string): string {
  const base = origin.replace(/\/$/, "");
  const suffix = path.startsWith("/") ? path : `/${path}`;
  return `${base}${suffix}`;
}

/** Page title with the short name appended unless the title already carries it. */
export function titleWithShortName(title: string): string {
  const shortName = libraryShortName();
  return title.includes(shortName) ? title : `${title} — ${shortName}`;
}

export function catalogueDescription(): string {
  return `Search the ${libraryName()} catalogue.`;
}

/** SEO-7: home page title and description; a site_description setting overrides the generated sentence. */
export function homeTitle(): string {
  return `${libraryName()} catalogue`;
}

export function homeDescription(input: { titles: number; custom?: string | null }): string {
  const custom = input.custom?.trim();
  if (custom) return clip(custom);
  const count = input.titles > 0 ? `${input.titles.toLocaleString("en-NZ")} ${input.titles === 1 ? "title" : "titles"} in the ` : "the ";
  return `Search ${count}${libraryName()} catalogue, see what is on the shelf, and reserve books to borrow.`;
}

function clip(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat.length <= DESCRIPTION_LIMIT) return flat;
  const cut = flat.slice(0, DESCRIPTION_LIMIT - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > DESCRIPTION_LIMIT / 2 ? cut.slice(0, space) : cut).replace(/[\s,;:·.]+$/, "")}…`;
}

/** SEO-8: record description for search snippets and previews: subtitle, imprint, then subjects. */
export function recordDescription(input: {
  author: string;
  pub_year: string;
  publisher: string;
  subtitle?: string;
  subjects?: string[];
}): string {
  const subtitle = (input.subtitle ?? "").replace(/[\s/:;,.]+$/, "").trim();
  const imprint = [input.author, input.pub_year, input.publisher].map((part) => part.trim()).filter(Boolean).join(" · ");
  const subjects = (input.subjects ?? [])
    .map((subject) => subject.replace(/[\s.]+$/, "").trim())
    .filter(Boolean)
    .slice(0, 4);
  const parts = [
    subtitle ? `${subtitle.charAt(0).toUpperCase()}${subtitle.slice(1)}.` : "",
    imprint ? `${imprint}.` : "",
    subjects.length > 0 ? `Subjects: ${subjects.join("; ")}.` : "",
  ].filter(Boolean);
  return parts.length > 0 ? clip(parts.join(" ")) : catalogueDescription();
}

/** Open Graph / Twitter / canonical / robots for public and private pages. */
export function SocialHead(props: SocialMeta) {
  const pageTitle = titleWithShortName(props.title);
  const type = props.type ?? "website";
  const image = props.image ?? null;
  const card = image?.wide ? "summary_large_image" : "summary";
  return (
    <>
      <meta name="description" content={props.description} />
      {props.noindex ? <meta name="robots" content="noindex,nofollow" /> : null}
      <link rel="canonical" href={props.url} />
      <meta property="og:title" content={pageTitle} />
      <meta property="og:description" content={props.description} />
      <meta property="og:url" content={props.url} />
      <meta property="og:type" content={type} />
      <meta property="og:site_name" content={libraryName()} />
      <meta property="og:locale" content="en_NZ" />
      {image ? <meta property="og:image" content={image.url} /> : null}
      {image?.width ? <meta property="og:image:width" content={String(image.width)} /> : null}
      {image?.height ? <meta property="og:image:height" content={String(image.height)} /> : null}
      {image ? <meta property="og:image:alt" content={image.alt} /> : null}
      <meta name="twitter:card" content={card} />
      <meta name="twitter:title" content={pageTitle} />
      <meta name="twitter:description" content={props.description} />
      {image ? <meta name="twitter:image" content={image.url} /> : null}
      {image ? <meta name="twitter:image:alt" content={image.alt} /> : null}
    </>
  );
}
