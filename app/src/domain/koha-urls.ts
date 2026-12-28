/**
 * KOHA-4: old Koha URLs (bookmarks, links from other sites, search engines) land on their Ultan equivalent.
 * Pure mapping only; the route looks up biblionumbers.
 */

export type KohaTarget =
  | { kind: "bib"; biblionumber: number; staff: boolean }
  | { kind: "path"; to: string };

/** Koha search indexes (with qualifiers like ",phr" or "-to" stripped) mapped to Ultan's fielded prefixes. */
const INDEX: Record<string, string> = {
  ti: "ti",
  title: "ti",
  se: "ti",
  au: "au",
  aut: "au",
  author: "au",
  su: "su",
  subject: "su",
  nb: "isbn",
  isbn: "isbn",
  callnum: "cn",
  lcn: "cn",
  cn: "cn",
};

/** Indexes with no Ultan equivalent: the term is dropped rather than searched as a keyword. */
const UNMAPPABLE = new Set(["an", "bc", "barcode", "itemnumber", "biblionumber", "local-number"]);

function baseIndex(raw: string): string {
  return raw.toLowerCase().split(/[,-]/)[0]!.trim();
}

/** One Koha (index, term) pair as an Ultan query fragment, or "" when it can't be carried over. */
function fragment(idx: string, term: string): string {
  let index = baseIndex(idx);
  let text = term.trim();
  // CCL inside q itself: "ti,phr:foo", "au=Smith", "su-to:{Bible}".
  const ccl = /^([A-Za-z][\w,-]*)\s*[:=]\s*(.+)$/.exec(text);
  if (ccl && (INDEX[baseIndex(ccl[1]!)] || UNMAPPABLE.has(baseIndex(ccl[1]!)) || ["kw", "any"].includes(baseIndex(ccl[1]!)))) {
    index = baseIndex(ccl[1]!);
    text = ccl[2]!;
  }
  if (UNMAPPABLE.has(index)) return "";
  text = text.replace(/[{}"()]/g, " ").replace(/\s+/g, " ").trim();
  if (!text) return "";
  const field = INDEX[index];
  if (!field) return text;
  return text.includes(" ") ? `${field}:"${text}"` : `${field}:${text}`;
}

function positiveInt(value: string | undefined): number | null {
  if (!value || !/^\d{1,10}$/.test(value.trim())) return null;
  const n = Number(value.trim());
  return n > 0 ? n : null;
}

/** Ultan search URL for a Koha opac-search.pl / catalogue/search.pl query string. */
export function kohaSearchPath(params: URLSearchParams): string {
  const qs = params.getAll("q");
  const idxs = params.getAll("idx");
  const parts = qs.map((q, i) => fragment(idxs[i] ?? "", q)).filter(Boolean);
  const query = parts.join(" ").slice(0, 200);
  return query ? `/?${new URLSearchParams({ q: query }).toString()}` : "/";
}

/**
 * Map a path under /cgi-bin/koha/ (e.g. "opac-detail.pl", "catalogue/detail.pl") and its query string.
 * OPAC pages go to the public catalogue; staff-interface pages go to /staff.
 */
export function kohaTarget(script: string, params: URLSearchParams): KohaTarget {
  const name = script.replace(/^\/+/, "").toLowerCase();
  const biblionumber = positiveInt(params.get("biblionumber") ?? undefined);
  const staff = name !== "" && !name.startsWith("opac-");

  if (name === "opac-search.pl") return { kind: "path", to: kohaSearchPath(params) };
  if (name === "catalogue/search.pl") return { kind: "path", to: kohaSearchPath(params) };
  if (biblionumber != null) return { kind: "bib", biblionumber, staff };

  switch (name) {
    case "opac-main.pl":
    case "opac-search-history.pl":
    case "opac-browse.pl":
    case "opac-authorities-home.pl":
    case "opac-shelves.pl":
    case "opac-topissues.pl":
    case "opac-detail.pl":
      return { kind: "path", to: "/" };
    case "opac-user.pl":
    case "opac-account.pl":
    case "opac-readingrecord.pl":
    case "opac-memberentry.pl":
    case "opac-messaging.pl":
    case "opac-privacy.pl":
    case "opac-passwd.pl":
    case "opac-reserve.pl":
    case "opac-suggestions.pl":
    case "opac-alert-subscriptions.pl":
      return { kind: "path", to: "/account" };
    case "opac-reset-password.pl":
    case "opac-password-recovery.pl":
    case "opac-registration-verify.pl":
      return { kind: "path", to: "/auth" };
    case "members/moremember.pl":
    case "members/member.pl":
    case "members/members-home.pl":
      return { kind: "path", to: "/staff/patrons" };
    case "circ/circulation.pl":
    case "circ/circulation-home.pl":
      return { kind: "path", to: "/staff/checkout" };
    case "circ/returns.pl":
      return { kind: "path", to: "/staff/checkin" };
    case "cataloguing/addbiblio.pl":
    case "cataloguing/addbooks.pl":
      return { kind: "path", to: "/staff/records/new" };
  }
  return { kind: "path", to: staff ? "/staff" : "/" };
}

/** Parameters Koha adds to the filter, sort and paging links on its own results pages. */
const KOHA_RESULT_PARAMS = ["limit", "nolimit", "limit-yr", "offset", "sort_by", "expand", "format", "count"];

/**
 * KOHA-5: links that only ever came from inside Koha's own pages (filters, paging, "ccl=" queries, record downloads). They have
 * no useful equivalent and crawlers walk them endlessly, so they are answered as gone without touching the
 * database. Plain searches such as ?idx=ti&q=grace still redirect.
 */
export function isRetiredKohaSearch(path: string, params: URLSearchParams): boolean {
  const ccl = params.getAll("q").some((q) => /^\s*ccl\s*[=:]/i.test(q));
  if (path === "/") return ccl;
  // Downloads of single records in library formats: only crawlers ask for these now.
  if (/^\/cgi-bin\/koha\/+opac-export\.pl$/i.test(path)) return true;
  if (!/^\/cgi-bin\/koha\/+(opac-search|catalogue\/search)\.pl$/i.test(path)) return false;
  return ccl || KOHA_RESULT_PARAMS.some((name) => params.has(name));
}
