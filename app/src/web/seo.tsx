import { libraryName, libraryShortName } from "../lib/brand.ts";

export type SocialMeta = {
  title: string;
  description: string;
  url: string;
  type?: "website" | "book";
  image?: string | null;
  noindex?: boolean;
};

export function absoluteUrl(origin: string, path: string): string {
  const base = origin.replace(/\/$/, "");
  const suffix = path.startsWith("/") ? path : `/${path}`;
  return `${base}${suffix}`;
}

export function catalogueDescription(): string {
  return `Search the ${libraryName()} catalogue.`;
}

export function recordDescription(input: {
  author: string;
  pub_year: string;
  publisher: string;
}): string {
  return [input.author, input.pub_year, input.publisher].filter(Boolean).join(" · ") || catalogueDescription();
}

/** Open Graph / Twitter / canonical / robots for public and private pages. */
export function SocialHead(props: SocialMeta) {
  const shortName = libraryShortName();
  const pageTitle = props.title.includes(shortName) ? props.title : `${props.title} — ${shortName}`;
  const type = props.type ?? "website";
  const card = props.image ? "summary_large_image" : "summary";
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
      {props.image ? <meta property="og:image" content={props.image} /> : null}
      <meta name="twitter:card" content={card} />
      <meta name="twitter:title" content={pageTitle} />
      <meta name="twitter:description" content={props.description} />
      {props.image ? <meta name="twitter:image" content={props.image} /> : null}
    </>
  );
}
