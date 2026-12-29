import { apa7, chicago, coins, type CitationSource } from "../domain/citations.ts";
import { formatDate } from "../domain/clock.ts";
import type { StaffHoldsReportData } from "../domain/holds.ts";
import type { BylineAuthorLink } from "../domain/record-opac.ts";
import {
  availabilitySummary,
  formatImprint,
  recordDetailHref,
  recordPageTitle,
  shouldShowCopiesTable,
  sortIsbnsForDisplay,
} from "../domain/record-opac.ts";
import { displayTitle } from "../domain/text.ts";
import type { HoldingView, SearchHit, Facet, Widened } from "../services/search.ts";
import type { Child } from "hono/jsx";
import { B_SUBCLASSES, LC_CLASSES } from "./lc-classes.ts";
import { displayCode } from "./labels.ts";
import { csrfField, ErrorPage, Layout } from "./layout.tsx";
import { homeTitle } from "./seo.tsx";

export { ErrorPage };

function citationSource(record: {
  author: string;
  pub_year: string;
  title: string;
  edition: string;
  publisher: string;
}): CitationSource {
  return {
    authors: record.author ? [record.author] : [],
    year: record.pub_year,
    title: record.title,
    edition: record.edition,
    publisher: record.publisher,
  };
}

function statusClass(holding: HoldingView): "good" | "warning" | "critical" {
  if (holding.status === "available") return "good";
  if (holding.status === "not_for_loan") return "warning";
  return "critical";
}

function copyStatusLabel(holding: HoldingView, timeZone: string, now: Date): string {
  if (holding.status === "not_for_loan") return "Reference — library use only";
  if (holding.status === "on_loan" && holding.dueAt) return `On loan, due ${formatDate(holding.dueAt, timeZone, now)}`;
  if (holding.status === "on_hold") return "On hold shelf";
  if (holding.status === "available") return holding.location ? `Available · ${holding.location}` : "Available";
  return holding.status.replaceAll("_", " ");
}

function coverFallback(callNumber: string) {
  const letters = (callNumber.match(/^[A-Z]{1,3}/) ?? ["·"])[0]!;
  return <span class="cover-fallback" aria-hidden="true">{letters}</span>;
}

/** Cover img over LC receipt; fade in via /covers.js (UX-112). */
export function CoverSlot(props: { recordId: number; callNumber?: string; large?: boolean }) {
  const size = props.large ? "cover-slot large" : "cover-slot";
  return (
    <span class={size}>
      {props.callNumber ? coverFallback(props.callNumber) : <span class="cover-fallback" aria-hidden="true" />}
      <img
        class={props.large ? "cover large" : "cover"}
        src={`/covers/record/${props.recordId}?fetch=1`}
        alt=""
        loading="lazy"
        decoding="async"
        data-cover="1"
      />
    </span>
  );
}

function HowToBorrow(props: { signedIn?: boolean }) {
  return (
    <section class="how-to-borrow">
      <p class="label">How to borrow</p>
      {props.signedIn ? (
        <p><strong>Borrow with your phone:</strong> <a href="/account/scan?mode=borrow">Scan to borrow</a>.</p>
      ) : (
        <p><strong>Borrow with your phone:</strong> <a href="/auth">Sign in</a>, then <a href="/account/scan?mode=borrow">Scan to borrow</a>.</p>
      )}
      <p><strong>No phone?</strong> Ask at the desk.</p>
    </section>
  );
}

function hitAuthorLine(hit: SearchHit) {
  const parts: Child[] = [];
  if (hit.author) {
    parts.push(<a rel="nofollow" href={`/?au=${encodeURIComponent(hit.author)}`}>{hit.author}</a>);
  }
  if (hit.pubYear) {
    if (parts.length) parts.push(<> · </>);
    parts.push(<>{hit.pubYear}</>);
  }
  return parts.length ? <div class="muted">{parts}</div> : null;
}

function groupFacets(facets: Facet[]) {
  const order = ["author", "subject", "branch", "item_type", "collection", "decade"] as const;
  const labels: Record<string, string> = {
    author: "Author",
    subject: "Subject",
    branch: "Branch",
    item_type: "Type",
    collection: "Collection",
    decade: "Decade",
  };
  return order
    .map((name) => {
      const items = facets.filter((facet) => facet.name === name);
      if (items.length === 0) return null;
      // UX-10: hide singleton author/subject/decade clouds; keep branch/type/collection codes visible.
      if (items.length <= 1 && (name === "author" || name === "subject" || name === "decade")) return null;
      if (name === "item_type" && items.every((item) => item.value.toUpperCase() === "BOOK") && items.length <= 1) return null;
      return { name, label: labels[name]!, items };
    })
    .filter(Boolean) as { name: string; label: string; items: Facet[] }[];
}

/** ACCT-5: Reserve beside a search result, for a signed-in borrower; nothing when signed out. */
function HitReserve(props: { hit: SearchHit; reserve?: { pickup: string; held: Set<number>; returnTo: string }; csrf?: string }) {
  const { hit, reserve, csrf } = props;
  if (!reserve || !csrf || !hit.holdable) return null;
  if (reserve.held.has(hit.id)) return <span class="hit-reserve muted">On hold for you</span>;
  return (
    <form class="hit-reserve" method="post" action={`/records/${hit.id}/holds`}>
      {csrfField(csrf)}
      <input type="hidden" name="pickup" value={reserve.pickup} />
      <input type="hidden" name="next" value={reserve.returnTo} />
      <button class="btn secondary" type="submit" aria-label={`Reserve ${displayTitle(hit.title) || "this book"}`}>Reserve</button>
    </form>
  );
}

export type SearchState = {
  q: string;
  sort?: string;
  branch?: string;
  type?: string;
  collection?: string;
  decade?: string;
  lcc?: string;
  au?: string;
  su?: string;
  available?: string;
  offset?: number;
};

export function HomePage(props: {
  query: string;
  searching?: boolean;
  hits: SearchHit[];
  facets: Facet[];
  message?: string;
  staff?: boolean;
  signedInName?: string;
  csrf?: string;
  branchLabels?: Map<string, string> | Record<string, string>;
  collectionLabels?: Map<string, string> | Record<string, string>;
  itemTypeLabels?: Map<string, string> | Record<string, string>;
  classCounts?: { letter: string; name: string; count: number }[];
  bSubclasses?: { code: string; name: string; count: number }[];
  hours?: string;
  address?: string;
  sort?: string;
  selected?: { name: string; value: string; clearHref: string }[];
  state?: SearchState;
  total?: number;
  /** OPAC-12: set when nothing matched exactly and the search was widened. */
  widened?: Widened;
  /** OPAC-12: where to ask when nothing matched at all. */
  contactEmail?: string;
  /** UX-142: catalogue return path appended to record links while a search is active. */
  searchReturnTo?: string;
  offset?: number;
  openingLine?: string;
  /** OPAC-11: plain-text welcome from Settings; blank lines separate paragraphs. */
  welcome?: string;
  newTitles?: SearchHit[];
  /** OPAC-10: titles back on the shelf most recently. */
  returnedTitles?: SearchHit[];
  head?: Child;
  liveFragment?: boolean;
  /** OPAC-13: filters were left out because the search was opened from outside the site; offer them. */
  offerFilters?: boolean;
  flash?: string;
  /** ACCT-5: set when a borrower is signed in, so each result can offer Reserve. */
  reserve?: { pickup: string; held: Set<number>; returnTo: string };
}) {
  const searching = props.searching ?? Boolean(props.query);
  const welcome = searching ? [] : (props.welcome ?? "").split(/\r?\n\s*\r?\n/).map((part) => part.trim()).filter(Boolean);
  const groups = searching ? groupFacets(props.facets) : [];
  const sort = props.sort ?? "relevance";
  const state: SearchState = props.state ?? { q: props.query, sort };
  const offset = props.offset ?? 0;
  const total = props.total ?? props.hits.length;
  const withCounts = (props.classCounts ?? LC_CLASSES.map((row) => ({ ...row, count: 0 }))).filter((row) => row.count > 0);
  const otherClasses = withCounts.filter((row) => row.letter !== "B");
  const browseBlock = (
    <aside class="browse-aside browse-home" id="home-browse">
      <HowToBorrow signedIn={Boolean(props.signedInName)} />
      <p class="label">Browse</p>
      {(props.bSubclasses && props.bSubclasses.length > 0) ? (
        <>
          <p class="muted">Philosophy, Psychology, Religion</p>
          <ul class="browse-classes">
            {props.bSubclasses.filter((row) => row.count > 0).map((row) => (
              <li>
                <a href={`/?lcc=${encodeURIComponent(row.code)}`}>
                  <span>{row.code} · {row.name}</span>
                  <span class="count">{row.count}</span>
                </a>
              </li>
            ))}
          </ul>
          {otherClasses.length > 0 ? (
            <details class="fold">
              <summary>Other subjects</summary>
              <ul class="browse-classes">
                {otherClasses.map((row) => (
                  <li>
                    <a href={`/?lcc=${encodeURIComponent(row.letter)}`}>
                      <span>{row.letter} · {row.name}</span>
                      <span class="count">{row.count}</span>
                    </a>
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
        </>
      ) : (
        <ul class="browse-classes">
          {withCounts.map((row) => (
            <li>
              <a href={row.letter === "B" ? "/browse/B" : `/?lcc=${encodeURIComponent(row.letter)}`}>
                <span>{row.letter} · {row.name}</span>
                <span class="count">{row.count}</span>
              </a>
            </li>
          ))}
        </ul>
      )}
    </aside>
  );
  const shelfList = (hits: SearchHit[]) => (
    <ul class="hits new-shelves">
      {hits.map((hit) => (
        <li class="with-cover">
          <CoverSlot recordId={hit.id} callNumber={hit.callNumber} />
          <div>
            <a class="title" href={recordDetailHref(hit.id, props.searchReturnTo)} title={displayTitle(hit.title) || undefined}>{displayTitle(hit.title) || "Untitled"}</a>
            {hitAuthorLine(hit)}
            {hit.callNumber ? (
              <div class="call">
                <a href={`/?q=${encodeURIComponent(`cn:${hit.callNumber}`)}`}>{hit.callNumber}</a>
              </div>
            ) : null}
          </div>
        </li>
      ))}
    </ul>
  );
  const emptyMain = (
    <div class="home-main results-column">
      <div class="home-columns">
        {props.newTitles && props.newTitles.length > 0 ? (
          <section class="recently-added">
            <p class="label">Recently added</p>
            {shelfList(props.newTitles)}
            <p><a href="/?sort=newest">More recently added</a></p>
          </section>
        ) : null}
        {props.returnedTitles && props.returnedTitles.length > 0 ? (
          <section class="recently-returned">
            <p class="label">Recently returned</p>
            {shelfList(props.returnedTitles)}
          </section>
        ) : null}
      </div>
    </div>
  );
  const appliedCount = props.selected?.length ?? 0;
  const facetGroups = groups
    .map((group) => ({ ...group, items: group.items.slice(0, 8) }))
    .filter((group) => group.items.length > 1);
  const resultsBlock = (
    <div class={facetGroups.length > 0 ? "results-layout" : "results-layout no-facets"} id="catalogue-live">
      {facetGroups.length > 0 ? (
        <>
          <aside class="facets" id="facets" hidden={false}>
            <div class="facets-sheet-header">
              <p class="label" style="margin:0">Refine</p>
              <button type="button" class="btn secondary" data-refine-close="1" aria-label="Close">Close</button>
            </div>
            <div class="facet-groups">
              {facetGroups.map((group) => (
                <div class="facet-group">
                  <p class="label">{group.label}</p>
                  <ul class="squares">
                    {group.items.map((facet) => (
                      <li>
                        <a rel="nofollow" href={facetHref(facet, state)}>
                          {facetLabel(facet, props)} <span class="count">{facet.count}</span>
                        </a>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
            <div class="facets-sheet-footer">
              <a class="btn secondary" href={clearAllHref(state)}>Clear all</a>
              <button type="button" class="btn primary" data-refine-close="1">Show {total} results</button>
            </div>
            <p class="facets-advanced"><a href="/search">Advanced search</a></p>
          </aside>
        </>
      ) : null}
      <div class="results-column">
        <div class="results-toolbar">
          {facetGroups.length > 0 ? (
            <button type="button" class="btn secondary refine-toggle" data-refine-toggle="1" aria-controls="facets" aria-expanded="false">
              Refine{appliedCount > 0 ? ` (${appliedCount})` : ""}
            </button>
          ) : props.offerFilters && total > 1 ? (
            <form method="get" action="/" class="inline-form">
              {hiddenSearchFields(state)}
              <input type="hidden" name="show" value="1" />
              <button type="submit" class="btn secondary">Show filters</button>
            </form>
          ) : <span />}
          <form method="get" action="/" class="inline-form">
            {hiddenSearchFields(state, ["sort"])}
            <label class="field" for="sort">
              <span class="visually-hidden">Sort</span>
              <select class="short" id="sort" name="sort" data-autosubmit aria-label="Sort">
                <option value="relevance" selected={!sort || sort === "relevance"}>Relevance</option>
                <option value="title" selected={sort === "title"}>Title</option>
                <option value="author" selected={sort === "author"}>Author</option>
                <option value="newest" selected={sort === "newest"}>Newest</option>
                <option value="call" selected={sort === "call"}>Call number</option>
              </select>
            </label>
          </form>
        </div>
        {props.selected && props.selected.length > 0 ? (
          <p class="facet-chips">
            {props.selected.map((chip) => (
              <a class="chip" href={chip.clearHref}>{chip.name}: {chip.value} ×</a>
            ))}
            <a class="chip clear" href={clearAllHref(state)}>Clear all</a>
          </p>
        ) : null}
        {props.widened ? (
          <p class="search-widened">
            {props.widened.kind === "spelling"
              ? <>Nothing matched “{props.query}”. Showing results for <a href={`/?q=${encodeURIComponent(props.widened.query ?? "")}`}>{props.widened.query}</a>.</>
              : <>Nothing matched every word of “{props.query}”. Showing books that match some of them.</>}
          </p>
        ) : null}
        <div class="results-meta">
          <p>
            {total === 0 ? "0 results" : `${offset + 1}–${offset + props.hits.length} of ${total}`}
            {props.query && !props.widened ? <> for <em>{props.query}</em></> : null}
          </p>
        </div>
        <ul class="hits">
          {props.hits.map((hit) => (
            <li class="with-cover">
              <CoverSlot recordId={hit.id} callNumber={hit.callNumber} />
              <div>
                <a class="title" href={recordDetailHref(hit.id, props.searchReturnTo)}>{displayTitle(hit.title) || "Untitled"}</a>
                {hitAuthorLine(hit)}
                {hit.callNumber ? (
                  <div class="call">
                    <a href={`/?q=${encodeURIComponent(`cn:${hit.callNumber}`)}`}>{hit.callNumber}</a>
                  </div>
                ) : null}
                {hit.itemType && hit.itemType.toUpperCase() !== "BOOK" ? (
                  <div class="muted">{displayCode(hit.itemType, props.itemTypeLabels)}</div>
                ) : null}
                {hit.availability ? (
                  <div>
                    <span class={`status ${hit.availabilityKind ?? "warning"}`}>{hit.availability}</span>
                  </div>
                ) : null}
              </div>
              <HitReserve hit={hit} reserve={props.reserve} csrf={props.csrf} />
            </li>
          ))}
        </ul>
        {props.hits.length === 0 ? (
          <p class="empty">
            No records matched.
            {props.contactEmail ? <> Looking for something? <a href={`mailto:${props.contactEmail}`}>Ask the library</a>.</> : null}
          </p>
        ) : null}
        {offset + props.hits.length < total ? (
          <p>
            <a class="btn secondary" href={searchHref({ ...state, offset: offset + 50 })}>
              Show 50 more
            </a>
          </p>
        ) : null}
      </div>
    </div>
  );
  const liveBody = searching ? resultsBlock : (
    <div id="catalogue-live">
      {welcome.length > 0 ? (
        <section class="home-welcome" aria-label="Welcome">
          {welcome.map((paragraph) => <p>{paragraph}</p>)}
          {props.signedInName ? null : <p><a href="/register">Join the library</a></p>}
        </section>
      ) : null}
      <div class="results-layout home-layout">
        {browseBlock}
        {emptyMain}
      </div>
    </div>
  );
  if (props.liveFragment) return liveBody;
  return (
    <Layout
      title={searching ? "Catalogue" : homeTitle()}
      staff={false}
      showStaff={props.staff}
      signedInName={props.signedInName}
      csrf={props.csrf}
      kicker="Catalogue"
      head={props.head}
      htmx
      noindex={searching}
      flash={props.flash}
    >
      <form class="search" action="/" method="get" role="search">
        <label class="visually-hidden" for="q">Search the library</label>
        <input
          id="q"
          type="search"
          name="q"
          value={props.query}
          placeholder="Search the library"
          enterkeyhint="search"
          hx-get="/"
          hx-trigger="input changed delay:300ms, search"
          hx-target="#catalogue-live"
          hx-swap="outerHTML"
          hx-push-url="true"
          hx-include="this"
        />
        <button class="btn primary" type="submit">Search</button>
      </form>
      <div class="search-meta">
        <p class="advanced-search-link"><a href="/search">Advanced search</a></p>
        {!searching && props.openingLine ? <p class="muted home-hours">{props.openingLine}</p> : null}
      </div>
      {props.message ? <p class="banner">{props.message}</p> : null}
      {liveBody}
      <script src="/staff-shell.js" />
    </Layout>
  );
}

function facetLabel(
  facet: Facet,
  props: {
    branchLabels?: Map<string, string> | Record<string, string>;
    collectionLabels?: Map<string, string> | Record<string, string>;
    itemTypeLabels?: Map<string, string> | Record<string, string>;
  },
) {
  if (facet.name === "branch") return displayCode(facet.value, props.branchLabels);
  if (facet.name === "collection") return displayCode(facet.value, props.collectionLabels);
  if (facet.name === "item_type") return displayCode(facet.value, props.itemTypeLabels);
  return facet.value;
}

export function BrowsePage(props: {
  letter: string;
  rows: { letter: string; name: string; count: number }[];
  staff?: boolean;
}) {
  return (
    <Layout title={`Browse ${props.letter}`} staff={false} showStaff={props.staff} kicker="Catalogue">
      <h1>Browse {props.letter}</h1>
      <ul class="browse-classes">
        {props.rows.map((row) => (
          <li>
            <a href={`/?lcc=${encodeURIComponent(row.letter)}`}>
              <span>{row.letter} · {row.name}</span>
              <span class="count">{row.count}</span>
            </a>
          </li>
        ))}
      </ul>
    </Layout>
  );
}

function recordBylineAuthors(links: BylineAuthorLink[], suffix: string, roleSegments: { phrase: string; link: BylineAuthorLink }[]): Child[] {
  const parts: Child[] = [];
  links.forEach((link, index) => {
    if (index > 0) parts.push(index === links.length - 1 && !suffix ? " and " : ", ");
    parts.push(
      <a rel="nofollow" href={`/?au=${encodeURIComponent(link.heading)}`}>{link.display}</a>,
    );
  });
  if (suffix) parts.push(links.length ? <> and {suffix}</> : suffix);
  for (const segment of roleSegments) {
    parts.push(<> · {segment.phrase} </>);
    parts.push(
      <a rel="nofollow" href={`/?au=${encodeURIComponent(segment.link.heading)}`}>{segment.link.display}</a>,
    );
  }
  return parts;
}

function RecordReserve(props: {
  recordId: number;
  holdings: HoldingView[];
  csrf?: string;
  signedIn?: boolean;
  alreadyHolding?: boolean;
  branches?: { code: string; label: string }[];
  defaultPickup?: string;
}) {
  if (props.signedIn && props.alreadyHolding) {
    return <p class="record-reserve muted">On hold for you · <a href="/account">See your holds</a></p>;
  }
  if (!(props.signedIn && props.csrf ? canReserve(props.holdings) : shouldShowReserve(props.holdings))) return null;
  if (props.signedIn && props.csrf) {
    return (
      <form class="record-reserve-inline" method="post" action={`/records/${props.recordId}/holds`}>
        {csrfField(props.csrf)}
        <label class="field" for="pickup">
          <span class="visually-hidden">Pickup branch</span>
          <select class="medium" id="pickup" name="pickup" required aria-label="Pickup branch">
            {(props.branches ?? []).map((branch) => (
              <option value={branch.code} selected={branch.code === props.defaultPickup}>{branch.label}</option>
            ))}
          </select>
        </label>
        <button class="btn primary" type="submit">
          {props.holdings.every((h) => h.status !== "available") ? "Join the queue" : "Reserve"}
        </button>
      </form>
    );
  }
  return (
    <p class="record-reserve">
      <a class="btn primary" href={`/auth?next=${encodeURIComponent(`/records/${props.recordId}`)}`}>Sign in to reserve</a>
    </p>
  );
}

export function RecordPage(props: {
  head?: Child;
  record: {
    id: number;
    title: string;
    author: string;
    publisher: string;
    pub_year: string;
    edition: string;
    isbns: string;
    subjects: string;
    series: string;
    notes: string;
  };
  titleProper: string;
  subtitle: string;
  bylineLinks: BylineAuthorLink[];
  bylineSuffix: string;
  bylineRoles: { phrase: string; link: BylineAuthorLink }[];
  detailAuthors: BylineAuthorLink[];
  pages: string;
  language: string;
  catalogueFrom?: string;
  timeZone: string;
  holdings: HoldingView[];
  csrf?: string;
  staff?: boolean;
  signedIn?: boolean;
  signedInName?: string;
  branchLabels?: Map<string, string> | Record<string, string>;
  collectionLabels?: Map<string, string> | Record<string, string>;
  holdMessage?: string;
  branches?: { code: string; label: string }[];
  defaultPickup?: string;
  /** ACCT-5: the signed-in borrower already has a queued or waiting hold on this record. */
  alreadyHolding?: boolean;
  /** OPAC-14: a copy has a call number, so /shelf.js can fetch the books beside it. */
  shelf?: boolean;
}) {
  const source = citationSource(props.record);
  const subjects = (JSON.parse(props.record.subjects) as string[]).filter((value) => value.trim());
  const isbns = sortIsbnsForDisplay(JSON.parse(props.record.isbns) as string[]);
  const now = new Date();
  const pageTitle = recordPageTitle(props.titleProper, props.record.title);
  const h1 = displayTitle(props.titleProper || props.record.title) || "Untitled";
  const subtitle = props.subtitle.trim() ? displayTitle(props.subtitle) : "";
  const imprint = formatImprint(props.record.publisher, props.record.pub_year);
  const summary = availabilitySummary(
    props.holdings,
    (code) => displayCode(code, props.branchLabels),
    (iso) => formatDate(iso, props.timeZone, now),
  );
  const showCopies = shouldShowCopiesTable(props.holdings);
  const showAuthorsInDetails = props.detailAuthors.length > 3;
  const head = (
    <>
      {props.head}
      <meta name="citation_title" content={props.record.title} />
      <meta name="citation_author" content={props.record.author} />
      <meta name="citation_publication_date" content={props.record.pub_year} />
      <meta name="citation_publisher" content={props.record.publisher} />
      <script src="/cite-copy.js" defer />
      {props.shelf ? <link rel="stylesheet" href="/shelf.css" /> : null}
      {props.shelf ? <script src="/shelf.js" defer /> : null}
    </>
  );
  return (
    <Layout title={pageTitle} head={head} staff={false} showStaff={props.staff} csrf={props.csrf} signedInName={props.signedInName} kicker="Catalogue">
      <article class="record-layout">
        <div class="record-cover">
          <CoverSlot recordId={props.record.id} callNumber={props.holdings[0]?.callNumber} large />
        </div>
        <div class="record-main">
          {props.catalogueFrom ? (
            <p class="record-back">
              <a href={props.catalogueFrom}>← Back to results</a>
            </p>
          ) : null}
          <header class="record-head">
            <h1 class="record-title">{h1}</h1>
            {subtitle ? <p class="record-subtitle muted">{subtitle}</p> : null}
            {(props.bylineLinks.length > 0 || imprint) ? (
              <p class="record-byline muted">
                {props.bylineLinks.length > 0 ? recordBylineAuthors(props.bylineLinks, props.bylineSuffix, props.bylineRoles) : null}
                {props.bylineLinks.length > 0 && imprint ? " · " : null}
                {imprint ? <span class="record-imprint">{imprint}</span> : null}
              </p>
            ) : null}
          </header>
          {props.holdMessage ? <p class="banner good">{props.holdMessage}</p> : null}
          <div class="record-availability">
            <p class={`status ${summary.statusKind} record-availability-text`}>{summary.text}</p>
            <RecordReserve
              recordId={props.record.id}
              holdings={props.holdings}
              csrf={props.csrf}
              signedIn={props.signedIn}
              alreadyHolding={props.alreadyHolding}
              branches={props.branches}
              defaultPickup={props.defaultPickup}
            />
          </div>
          {showCopies ? (
            <section class="record-section record-copies">
              <h2 class="label">Copies</h2>
              <table class="copies-table">
                <thead class="visually-hidden">
                  <tr>
                    <th scope="col">Call number</th>
                    <th scope="col">Location</th>
                    <th scope="col">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {props.holdings.map((holding) => (
                    <tr>
                      <td class="call">{holding.callNumber}</td>
                      <td>{displayCode(holding.branch, props.branchLabels)}</td>
                      <td>
                        <span class={`status ${statusClass(holding)}`}>{copyStatusLabel(holding, props.timeZone, now)}</span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          ) : null}
          {subjects.length > 0 ? (
            <section class="record-section record-subjects">
              <h2 class="label">Subjects</h2>
              <p class="record-subject-chips">
                {subjects.map((subject, index) => (
                  <>
                    {index > 0 ? <span class="middot" aria-hidden="true"> · </span> : null}
                    <a class="chip-quiet" href={`/?su=${encodeURIComponent(subject)}`}>{subject}</a>
                  </>
                ))}
              </p>
            </section>
          ) : null}
          {(isbns.length > 0 ||
            props.record.edition ||
            props.record.series ||
            props.pages ||
            props.language ||
            props.record.notes ||
            showAuthorsInDetails) ? (
            <section class="record-section record-details-section">
              <h2 class="label">Details</h2>
              <dl class="record-details">
                {showAuthorsInDetails ? (
                  <>
                    <dt>Authors</dt>
                    <dd>
                      {props.detailAuthors.map((author, index) => (
                        <>
                          {index > 0 ? "; " : null}
                          <a rel="nofollow" href={`/?au=${encodeURIComponent(author.heading)}`}>{author.display}</a>
                        </>
                      ))}
                    </dd>
                  </>
                ) : null}
                {isbns.length > 0 ? (
                  <>
                    <dt>ISBN</dt>
                    <dd class="call">{isbns.join(", ")}</dd>
                  </>
                ) : null}
                {props.record.edition ? (
                  <>
                    <dt>Edition</dt>
                    <dd>{props.record.edition}</dd>
                  </>
                ) : null}
                {props.pages ? (
                  <>
                    <dt>Pages</dt>
                    <dd class="call">{props.pages}</dd>
                  </>
                ) : null}
                {props.record.series ? (
                  <>
                    <dt>Series</dt>
                    <dd>{props.record.series}</dd>
                  </>
                ) : null}
                {props.language ? (
                  <>
                    <dt>Language</dt>
                    <dd>{props.language}</dd>
                  </>
                ) : null}
                {props.record.notes ? (
                  <>
                    <dt>Notes</dt>
                    <dd>{props.record.notes}</dd>
                  </>
                ) : null}
              </dl>
            </section>
          ) : null}
          <section class="record-section record-citation">
            <h2 class="label">Citation</h2>
            <div class="citation-row"><span class="muted">APA 7</span> <cite data-cite>{apa7(source)}</cite> <button type="button" class="btn link" data-copy-cite>Copy</button></div>
            <div class="citation-row"><span class="muted">Chicago</span> <cite data-cite>{chicago(source)}</cite> <button type="button" class="btn link" data-copy-cite>Copy</button></div>
            <span class="Z3988" title={coins(source)} />
            <p>
              <a href={`/records/${props.record.id}/citation.ris`}>Download for Zotero or EndNote (RIS)</a>
              {" · "}
              <a href={`/records/${props.record.id}/citation.bib`}>BibTeX</a>
            </p>
          </section>
          {props.staff ? (
            <p class="record-staff-edit">
              <a class="muted" href={`/staff/records/${props.record.id}`}>Edit record</a>
            </p>
          ) : null}
        </div>
      </article>
      {props.shelf ? <div data-shelf={`/records/${props.record.id}/shelf`} /> : null}
    </Layout>
  );
}

/** ACCT-5: a signed-in borrower can reserve any record with a lendable copy, even one on the shelf. */
function canReserve(holdings: HoldingView[]): boolean {
  return holdings.some((h) => h.status === "on_loan" || h.status === "on_hold" || h.status === "available");
}

/** UX-80: signed out, "Sign in to reserve" only shows when no copy is on the shelf. */
function shouldShowReserve(holdings: HoldingView[], pickup?: string): boolean {
  if (holdings.length === 0) return false;
  if (holdings.every((h) => h.status === "not_for_loan")) return false;
  const availableHere = holdings.some((h) => h.status === "available" && (!pickup || h.branch === pickup));
  if (availableHere) return false;
  return holdings.some((h) => h.status === "on_loan" || h.status === "on_hold" || h.status === "available");
}

export function StaffHome(props: {
  csrf?: string;
  path?: string;
  isAdmin?: boolean;
  staffEmail?: string;
  flash?: string;
  branchName?: string;
  counts?: {
    onLoan: number;
    overdue: number;
    holdsWaiting: number;
    registrations: number;
    failedNotices: number;
  };
  attention?: { href: string; label: string }[];
  summary?: string;
  /** REP-9: the day of the last finished backup. */
  lastBackup?: string;
}) {
  const counts = props.counts ?? {
    onLoan: 0,
    overdue: 0,
    holdsWaiting: 0,
    registrations: 0,
    failedNotices: 0,
  };
  return (
    <Layout
      title="Staff"
      staff
      csrf={props.csrf}
      path={props.path ?? "/staff"}
      isAdmin={props.isAdmin}
      staffEmail={props.staffEmail}
      flash={props.flash}
      kicker={props.branchName ? `Staff · ${props.branchName}` : "Staff"}
    >
      <h1>Today’s desk</h1>
      <div class="receipt receipt-grid">
        <a href="/staff/reports/loans"><span class="muted">On loan</span><div class="total">{counts.onLoan}</div></a>
        <a href="/staff/reports/overdues"><span class="muted">Overdue</span><div class="total">{counts.overdue}</div></a>
        <a href="/staff/reports/holds"><span class="muted">Holds waiting</span><div class="total">{counts.holdsWaiting}</div></a>
        <a href="/staff/patrons?status=pending"><span class="muted">Registrations</span><div class="total">{counts.registrations}</div></a>
        <a href="/staff/notices"><span class="muted">Failed notices</span><div class="total">{counts.failedNotices}</div></a>
      </div>
      <p class="label">Needs attention</p>
      {(props.attention ?? []).length > 0 ? (
        <ul class="squares">
          {(props.attention ?? []).map((item) => (
            <li><a href={item.href}>{item.label}</a></li>
          ))}
        </ul>
      ) : (
        <p class="empty">Nothing waiting.</p>
      )}
      {props.summary ? <p class="muted">{props.summary}</p> : null}
      {props.csrf ? (
        <form method="post" action="/staff/backup" id="backup">
          {csrfField(props.csrf)}
          <p class="muted">Last backup: {props.lastBackup ?? "none yet"}. One is saved every morning and kept for 30 days.</p>
          <button class="btn secondary" type="submit">Save a backup</button>
        </form>
      ) : null}
    </Layout>
  );
}

export type PatronFields = {
  surname: string;
  first_name: string;
  preferred_name: string;
  category: string;
  email: string;
  phone: string;
  expiry: string;
  staff_note: string;
  restriction_note: string;
  restricted_until: string;
  phone_circ_enabled: number;
  notices_enabled?: number;
  photo_key?: string | null;
  status?: string;
};

export type PatronLoanRow = {
  title: string;
  barcode: string;
  due_at: string;
  returned_at: string | null;
};

function patronFields(patron: PatronFields, categories: { code: string; label: string }[], csrf: string) {
  return (
    <>
      {csrfField(csrf)}
      <label class="field">Surname <span class="required-note">Required</span>
        <input class="medium" name="surname" value={patron.surname} required />
      </label>
      <label class="field">First name
        <input class="medium" name="first_name" value={patron.first_name} />
      </label>
      <label class="field">Preferred name
        <input class="medium" name="preferred_name" value={patron.preferred_name} />
      </label>
      <label class="field">Category
        <select class="medium" name="category">
          {categories.map((category) => (
            <option value={category.code} selected={category.code === patron.category}>{category.label}</option>
          ))}
        </select>
      </label>
      <label class="field">Email
        <input class="medium" type="email" name="email" value={patron.email} />
      </label>
      <label class="field">Phone
        <input class="short" type="tel" name="phone" value={patron.phone} />
      </label>
      <label class="field">Expiry
        <input class="short" type="date" name="expiry" value={patron.expiry} />
      </label>
      <label class="field">Staff note
        <textarea name="staff_note">{patron.staff_note}</textarea>
      </label>
      <label class="field">Restriction note
        <input class="medium" name="restriction_note" value={patron.restriction_note} />
      </label>
      <label class="field">Restricted until
        <input class="short" type="date" name="restricted_until" value={patron.restricted_until} />
      </label>
    </>
  );
}

export function PatronListPage(props: {
  query: string;
  patrons: { id: number; card_number: string; surname: string; first_name: string; preferred_name?: string; email: string; category: string; photo_key?: string | null }[];
  path?: string;
  csrf?: string;
  staffEmail?: string;
}) {
  return (
    <Layout title="Borrowers" staff path={props.path ?? "/staff/patrons"} csrf={props.csrf} staffEmail={props.staffEmail}>
      <h1>Borrowers</h1>
      <form class="search" action="/staff/patrons" method="get" role="search">
        <label class="visually-hidden" for="patron-q">Search borrowers</label>
        <input id="patron-q" type="search" name="q" value={props.query} placeholder="Name, card number, or email" />
        <button class="btn primary" type="submit">Search</button>
      </form>
      <p class="action-row">
        <a class="btn secondary" href="/staff/patrons/new">Add a borrower</a>
        <a class="btn secondary" href="/staff/patrons/duplicates">Possible duplicates</a>
      </p>
      <ul class="hits">
        {props.patrons.map((patron) => (
          <li class={patron.photo_key ? "with-photo" : undefined}>
            {patron.photo_key ? <img class="portrait" src={`/staff/patrons/${patron.id}/photo`} alt="" /> : null}
            <a href={`/staff/patrons/${patron.id}`}>{[patron.preferred_name || patron.first_name, patron.surname].filter(Boolean).join(" ") || patron.email || "Borrower"}</a>
            <span class="call">{patron.card_number}</span>
          </li>
        ))}
      </ul>
      {props.patrons.length === 0 ? <p class="empty">No borrowers matched.</p> : null}
    </Layout>
  );
}

export function PatronEditPage(props: {
  patron: PatronFields & { id?: number; card_number?: string };
  categories: { code: string; label: string }[];
  loans: PatronLoanRow[];
  csrf: string;
  canAnonymise: boolean;
  path?: string;
  staffEmail?: string;
  /** Present only for admins: the borrower's staff account, if any, and branch choices. */
  flash?: string;
  /** Whether notices are on for everyone in Settings (NOTE-7 explains the per-borrower switch against it). */
  noticesLibraryWide?: boolean;
  staffAccess?: { account: { role: string; branch_code: string | null; active: number } | null; branches: { code: string; label: string }[] };
}) {
  const action = props.patron.id == null ? "/staff/patrons" : `/staff/patrons/${props.patron.id}`;
  const name = props.patron.preferred_name || [props.patron.first_name, props.patron.surname].filter(Boolean).join(" ") || "Borrower";
  const categoryLabel = props.categories.find((row) => row.code === props.patron.category)?.label ?? props.patron.category;
  const isNew = props.patron.id == null;
  return (
    <Layout title="Borrower" staff csrf={props.csrf} path={props.path ?? "/staff/patrons"} staffEmail={props.staffEmail} flash={props.flash}>
      <div class="borrower-header">
        <div>
          <h1>{isNew ? "New borrower" : name}</h1>
          {props.patron.card_number ? <p class="call">{props.patron.card_number} · {categoryLabel}</p> : null}
        </div>
        {props.patron.photo_key && props.patron.id != null ? <img class="portrait large" src={`/staff/patrons/${props.patron.id}/photo`} alt="" /> : null}
      </div>
      {!isNew ? (
        <p class="action-row">
          <a class="btn primary" href={`/staff/checkout?patron_id=${props.patron.id}`}>Check out to this borrower</a>
          {props.patron.status === "pending" ? (
            <form method="post" action={`/staff/patrons/${props.patron.id}/approve`} style="display:inline">
              {csrfField(props.csrf)}
              <button class="btn primary" type="submit">Approve</button>
            </form>
          ) : null}
          {props.patron.email ? <a class="btn secondary" href={`mailto:${props.patron.email}`}>Email borrower</a> : null}
        </p>
      ) : null}
      {!isNew && props.patron.id != null ? (
        <PhoneCircToggle
          id={props.patron.id}
          csrf={props.csrf}
          enabled={props.patron.phone_circ_enabled === 1}
        />
      ) : null}
      {!isNew && props.patron.id != null ? (
        <NoticesToggle
          id={props.patron.id}
          csrf={props.csrf}
          enabled={props.patron.notices_enabled === 1}
          libraryWide={props.noticesLibraryWide ?? false}
          hasEmail={Boolean(props.patron.email)}
        />
      ) : null}
      <p class="label">Loans</p>
      {props.loans.length > 0 ? (
        <table>
          <thead><tr><th>Title</th><th>Barcode</th><th>Due</th><th>Status</th></tr></thead>
          <tbody>
            {props.loans.map((loan) => (
              <tr>
                <td><cite>{loan.title}</cite></td>
                <td class="call">{loan.barcode}</td>
                <td><time datetime={loan.due_at.slice(0, 10)}>{loan.due_at.slice(0, 10)}</time></td>
                <td>{loan.returned_at ? `Returned ${loan.returned_at.slice(0, 10)}` : "On loan"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p class="empty">Nothing on loan.</p>
      )}
      <p class="label">Details</p>
      <form class="stack" method="post" action={action}>
        {patronFields(props.patron, props.categories, props.csrf)}
        {isNew ? (
          <label class="field inline-check">
            <input type="checkbox" name="phone_circ_enabled" value="1" checked={props.patron.phone_circ_enabled === 1} />
            May check out and return with own phone
          </label>
        ) : null}
        <button class="btn primary" type="submit">Save</button>
      </form>
      {props.patron.id != null && props.staffAccess ? (
        <StaffAccessSection patronId={props.patron.id} email={props.patron.email} csrf={props.csrf} {...props.staffAccess} />
      ) : null}
      {props.patron.id != null ? (
        <div class="danger-zone">
          <p class="label">Danger zone</p>
          <p class="muted">Merge folds a duplicate record into this one. Unlink removes the Google sign-in link. Anonymise permanently clears personal data.</p>
          <p>
            <a class="btn danger" href={`/staff/patrons/${props.patron.id}/merge`}>Merge with another borrower</a>
          </p>
          <form class="inline-form" method="post" action={`/staff/patrons/${props.patron.id}/unlink`}>
            {csrfField(props.csrf)}
            <button class="btn danger" type="submit">Unlink Google</button>
          </form>
          {props.canAnonymise ? (
            <p>
              <a class="btn danger" href={`/staff/patrons/${props.patron.id}/anonymise/confirm`}>Anonymise</a>
            </p>
          ) : null}
        </div>
      ) : null}
    </Layout>
  );
}

function StaffAccessSection(props: {
  patronId: number;
  email: string;
  csrf: string;
  account: { role: string; branch_code: string | null; active: number } | null;
  branches: { code: string; label: string }[];
}) {
  const account = props.account;
  const branchLabel = (code: string | null) => (code ? (props.branches.find((b) => b.code === code)?.label ?? code) : "All branches");
  return (
    <section class="staff-access">
      <p class="label">Staff access</p>
      {!props.email ? (
        <p class="muted">Add an email address before giving this borrower staff access.</p>
      ) : (
        <>
          {account && account.active ? (
            <p>Signs in as {account.role === "admin" ? "an admin" : "staff"} ({branchLabel(account.branch_code)}) with {props.email}. <a href="/staff/users">Staff accounts</a></p>
          ) : (
            <p class="muted">
              {account ? "Staff account inactive. " : "Not staff. "}
              No email is sent: after saving, ask them to sign in with Google using {props.email}.
            </p>
          )}
          <form class="inline-form" method="post" action="/staff/users">
            {csrfField(props.csrf)}
            <input type="hidden" name="email" value={props.email} />
            <input type="hidden" name="next" value={`/staff/patrons/${props.patronId}`} />
            <label class="field">Role
              <select name="role">
                <option value="staff" selected={account?.role !== "admin"}>Staff</option>
                <option value="admin" selected={account?.role === "admin"}>Admin</option>
              </select>
            </label>
            <label class="field">Branch limit
              <select name="branch">
                <option value="">All branches</option>
                {props.branches.map((b) => <option value={b.code} selected={account?.branch_code === b.code}>{b.label}</option>)}
              </select>
            </label>
            <button class="btn primary" type="submit">{account && account.active ? "Update staff access" : "Make staff"}</button>
          </form>
        </>
      )}
    </section>
  );
}

export function ConfirmPage(props: {
  title: string;
  message: string;
  action: string;
  csrf: string;
  confirmLabel?: string;
  staff?: boolean;
  path?: string;
}) {
  return (
    <Layout title={props.title} staff={props.staff} csrf={props.csrf} path={props.path}>
      <h1>{props.title}</h1>
      <p class="banner">{props.message}</p>
      <form class="stack" method="post" action={props.action}>
        {csrfField(props.csrf)}
        <button class="btn danger" type="submit">{props.confirmLabel ?? "Confirm"}</button>
        <a class="btn secondary" href={props.staff ? "/staff" : "/"}>Cancel</a>
      </form>
    </Layout>
  );
}

export function MessagePage(props: {
  title: string;
  message: string;
  staff?: boolean;
  action?: { href: string; label: string };
  csrf?: string;
  path?: string;
}) {
  return (
    <Layout title={props.title} staff={props.staff} csrf={props.csrf} path={props.path}>
      <h1>{props.title}</h1>
      <p class="banner">{props.message}</p>
      {props.action ? <p><a class="btn primary" href={props.action.href}>{props.action.label}</a></p> : null}
    </Layout>
  );
}

export function AuthPage(props: {
  csrf: string;
  googleConfigured: boolean;
  mailConfigured?: boolean;
  devMode?: boolean;
  next?: string;
  signedInName?: string;
}) {
  return (
    <Layout title="Sign in" csrf={props.csrf} signedInName={props.signedInName} kicker="Account" noindex>
      <h1>Sign in</h1>
      {props.devMode ? (
        <p class="banner status good">Local dev mode: use the quick staff sign-in button below to test without Google OAuth.</p>
      ) : null}
      <div class="auth-actions">
        {props.devMode ? (
          <p>
            <a class="btn primary auth-btn" href={`/auth/dev${props.next ? `?next=${encodeURIComponent(props.next)}` : ""}`}>
              Sign in as Staff (Local Dev)
            </a>
          </p>
        ) : null}
        {props.googleConfigured ? (
          <p>
            <a class="btn secondary auth-btn" href={`/auth/google${props.next ? `?next=${encodeURIComponent(props.next)}` : ""}`}>
              Sign in with Google
            </a>
          </p>
        ) : (
          <p class="muted">Google sign-in is not configured yet.</p>
        )}
        {props.mailConfigured || props.devMode ? (
          <>
            <p class="or-divider" role="separator"><span>or</span></p>
            <form class="stack auth-email" method="post" action="/auth/email">
              {csrfField(props.csrf)}
              {props.next ? <input type="hidden" name="next" value={props.next} /> : null}
              <label class="field">Email
                <input class="medium" type="email" name="email" required autocomplete="email" enterkeyhint="send" />
              </label>
              <button class="btn secondary auth-btn" type="submit">Email me a link</button>
            </form>
          </>
        ) : (
          <p class="muted">No Google account? Ask at the desk and we'll sign you in.</p>
        )}
      </div>
      <p><a href="/register">New here? Register</a></p>
      <p class="muted">Staff sign in uses the same page.</p>
    </Layout>
  );
}

/** ACCT-3, step one: confirm the email address before asking for anything else. */
export function RegisterStartPage(props: { csrf: string; googleConfigured: boolean; mailConfigured: boolean }) {
  return (
    <Layout title="Register" csrf={props.csrf} kicker="Account" noindex>
      <h1>Register</h1>
      {props.googleConfigured || props.mailConfigured ? <p>First, confirm your email address.</p> : <p>Please ask at the desk to join.</p>}
      <div class="auth-actions">
        {props.googleConfigured ? <p><a class="btn secondary auth-btn" href="/auth/google">Continue with Google</a></p> : null}
        {props.googleConfigured && props.mailConfigured ? <p class="or-divider" role="separator"><span>or</span></p> : null}
        {props.mailConfigured ? (
          <form class="stack auth-email" method="post" action="/register/email">
            {csrfField(props.csrf)}
            <label class="field">Email
              <input class="medium" type="email" name="email" required autocomplete="email" enterkeyhint="send" />
            </label>
            <button class="btn secondary auth-btn" type="submit">Email me a link</button>
          </form>
        ) : null}
      </div>
      <p><a href="/auth">Already registered? Sign in</a></p>
    </Layout>
  );
}

export function RegisterPage(props: {
  csrf: string;
  email: string;
  surname: string;
  firstName: string;
  categories: { code: string; label: string }[];
}) {
  return (
    <Layout title="Register" csrf={props.csrf} kicker="Account" noindex>
      <h1>Register</h1>
      <form class="stack" method="post" action="/register">
        {csrfField(props.csrf)}
        <label class="field">Surname (required)
          <input class="medium" name="surname" value={props.surname} required autocomplete="family-name" />
        </label>
        <label class="field">First name
          <input class="medium" name="first_name" value={props.firstName} autocomplete="given-name" />
        </label>
        <label class="field">Email (required)
          <input class="medium" type="email" name="email" value={props.email} required readonly autocomplete="email" />
        </label>
        <label class="field">Phone (required)
          <input class="short" type="tel" name="phone" required autocomplete="tel" enterkeyhint="next" />
        </label>
        <label class="field">Category
          <select class="medium" name="category">
            {props.categories.map((category) => (
              <option value={category.code}>{category.label}</option>
            ))}
          </select>
          <span class="field-hint">Community, Student, or Staff — staff will check this when they approve you.</span>
        </label>
        <label class="field inline-check">
          <input type="checkbox" name="agree" value="1" required />
          I agree to the <a href="/terms">library terms</a> <span class="required-note">Required</span>
        </label>
        <button class="btn primary" type="submit">Register</button>
      </form>
    </Layout>
  );
}

export type AccountLoan = {
  id: number;
  recordId: number;
  title: string;
  author: string;
  barcode: string;
  dueAt: string;
  due: string;
  overdue: boolean;
  renewalsLeft?: number;
};

export type AccountHold = { id: number; recordId: number; title: string; author: string; ready: boolean; statusText: string };

/** ACCT-4 (UX-143): title and author for a loan or hold row, linked to the record. */
function AccountWork(props: { recordId?: number; title: string; author: string }) {
  return (
    <>
      {props.recordId ? (
        <a class="account-title" href={`/records/${props.recordId}`}><cite>{props.title}</cite></a>
      ) : (
        <cite class="account-title">{props.title}</cite>
      )}
      {props.author ? <span class="account-byline">{props.author}</span> : null}
    </>
  );
}

export function AccountPage(props: {
  csrf: string;
  staff: boolean;
  photo: boolean;
  loans: AccountLoan[];
  history: { title: string; author: string; returnedAt: string; returned: string }[];
  holds: AccountHold[];
  contact: { preferred_name: string; first_name?: string; phone: string; email: string; category?: string };
  phoneCirc?: boolean;
  overdue?: number;
  openingHours?: string;
  signedInName?: string;
  flash?: string;
}) {
  const name = props.contact.preferred_name || props.contact.first_name || props.signedInName || "";
  const overdue = props.overdue ?? 0;
  return (
    <Layout title="Account" csrf={props.csrf} staff={false} app showStaff={props.staff} signedInName={name || "Account"} kicker="Account" flash={props.flash}>
      <div class="account-page">
        <h1>{name ? `Kia ora, ${name}` : "Kia ora"}</h1>
        {/* PAT-5: the card number is never shown to borrowers. */}
        {props.contact.category ? <p class="muted account-meta">{props.contact.category}</p> : null}
        {props.openingHours ? <p class="account-meta">Opening hours: {props.openingHours}</p> : null}
        <p class="account-alert" data-overdue={overdue} hidden={overdue === 0}>
          {overdue === 0 ? null : overdue === 1 ? "1 book is overdue. Please return or renew it." : `${overdue} books are overdue. Please return or renew them.`}
        </p>

        <p class="label">{props.loans.length > 0 ? `On loan (${props.loans.length})` : "On loan"}</p>
        {props.loans.length > 0 ? (
          <ul class="account-list">
            {props.loans.map((loan) => (
              <li class={loan.overdue ? "overdue" : undefined}>
                <div class="account-item">
                  <AccountWork recordId={loan.recordId} title={loan.title} author={loan.author} />
                  <span class="account-status">
                    {loan.overdue ? "Overdue, was due " : "Due "}
                    <time datetime={loan.dueAt.slice(0, 10)}>{loan.due}</time>
                  </span>
                </div>
                <form method="post" action={`/account/loans/${loan.id}/renew`}>
                  {csrfField(props.csrf)}
                  <button class="btn secondary" type="submit" disabled={loan.renewalsLeft === 0} aria-label={`Renew ${loan.title}`}>Renew</button>
                </form>
              </li>
            ))}
          </ul>
        ) : (
          <p class="empty">Nothing on loan.</p>
        )}

        <p class="label">{props.holds.length > 0 ? `Holds (${props.holds.length})` : "Holds"}</p>
        {props.holds.length > 0 ? (
          <ul class="account-list">
            {props.holds.map((hold) => (
              <li class={hold.ready ? "ready" : undefined}>
                <div class="account-item">
                  <AccountWork recordId={hold.recordId} title={hold.title} author={hold.author} />
                  <span class="account-status">{hold.statusText}</span>
                </div>
                <form method="post" action={`/account/holds/${hold.id}/cancel`}>
                  {csrfField(props.csrf)}
                  <button class="btn secondary" type="submit" aria-label={`Cancel hold on ${hold.title}`}>Cancel hold</button>
                </form>
              </li>
            ))}
          </ul>
        ) : (
          <p class="empty">No holds. Reserve a book from its catalogue page.</p>
        )}

        {props.phoneCirc ? (
          <>
            <p class="label">Borrow or return</p>
            <p class="phone-circ-actions">
              <a class="btn primary" href="/account/scan?mode=borrow">Scan to borrow</a>
              <a class="btn secondary" href="/account/scan?mode=return">Scan to return</a>
            </p>
            <p class="muted account-hint">Each opens your camera. No camera, or the barcode won't scan? You can type it there instead.</p>
          </>
        ) : null}

        <details class="fold">
          <summary>Borrowing history</summary>
          {props.history.length > 0 ? (
            <ul class="account-list compact">
              {props.history.map((loan) => (
                <li>
                  <div class="account-item">
                    <AccountWork title={loan.title} author={loan.author} />
                    <span class="account-status">Returned <time datetime={loan.returnedAt.slice(0, 10)}>{loan.returned}</time></span>
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <p class="empty">No history yet.</p>
          )}
        </details>

        <details class="fold">
          <summary>Contact details</summary>
          {props.photo ? (
            <>
              <img class="portrait" src="/account/photo" alt="" />
              <p class="muted">From your Google account</p>
            </>
          ) : null}
          <form class="stack" method="post" action="/account">
            {csrfField(props.csrf)}
            <label class="field">Email
              <input class="medium" value={props.contact.email} readonly />
            </label>
            <label class="field">Preferred name
              <input class="medium" name="preferred_name" value={props.contact.preferred_name} />
            </label>
            <label class="field">Phone
              <input class="short" type="tel" name="phone" value={props.contact.phone} />
            </label>
            <button class="btn primary" type="submit">Save</button>
          </form>
        </details>

        <form class="account-sign-out" method="post" action="/auth/sign-out">
          {csrfField(props.csrf)}
          <button class="btn secondary" type="submit" data-sign-out>Sign out</button>
        </form>
      </div>
      <script src="/pwa.js" />
    </Layout>
  );
}

export function AppHomePage(props: {
  csrf: string;
  signedIn: boolean;
  signedInName?: string;
  staff?: boolean;
  loans: { id: number; title: string; due_at: string; barcode: string }[];
}) {
  return (
    <Layout title="App" csrf={props.csrf} app showStaff={props.staff} signedInName={props.signedInName} kicker="App">
      {props.signedIn ? (
        <>
          <h1>Borrow with the app</h1>
          <p><a class="btn primary app-action" href="/account/scan?mode=borrow">Scan to borrow</a></p>
          <p><a class="btn secondary app-action" href="/account/scan?mode=return">Scan to return</a></p>
          <p class="label">Current loans</p>
          {props.loans.length > 0 ? (
            <ul class="squares">
              {props.loans.map((loan) => (
                <li><cite class="work">{displayTitle(loan.title)}</cite> due {loan.due_at.slice(0, 10)}</li>
              ))}
            </ul>
          ) : (
            <p class="empty">Nothing on loan.</p>
          )}
          <div data-a2hs data-a2hs-signed-in="1">
            <p class="muted" data-a2hs-ios hidden>On iPhone or iPad, use Share, then Add to Home Screen.</p>
            <p class="muted" data-a2hs-android hidden>Install the app from the browser menu.</p>
          </div>
        </>
      ) : (
        <>
          <h1>Borrow with the app</h1>
          <p><a class="btn primary" href="/auth?next=/app">Sign in</a></p>
        </>
      )}
      <script src="/pwa.js" />
      <script src="/a2hs.js" />
    </Layout>
  );
}

export type DeskPatron = {
  id: number;
  name: string;
  card: string;
  category: string;
  photo?: boolean;
  expiry?: string;
  restrictedUntil?: string;
  restrictionNote?: string;
  onLoan?: number;
  overdue?: number;
  holds?: DeskHold[];
};

/** CIRC-13: a hold shown on the Check out page once the borrower is chosen. */
export type DeskHold = {
  id: number;
  recordId: number;
  title: string;
  author: string;
  ready: boolean;
  /** The copy on the holds shelf, for waiting holds. */
  barcode?: string;
  callNumber?: string;
  statusText: string;
};

/**
 * CIRC-13: holds the chosen borrower has waiting for pickup, each with a Lend button that checks out
 * the copy on the holds shelf; holds still in the queue follow in a quieter list.
 */
export function DeskHoldsPanel(props: { csrf: string; patronId: number; holds: DeskHold[] }) {
  const waiting = props.holds.filter((hold) => hold.ready);
  const queued = props.holds.filter((hold) => !hold.ready);
  if (props.holds.length === 0) return null;
  return (
    <section class="desk-holds" id="desk-holds" aria-labelledby="desk-holds-heading">
      {waiting.length > 0 ? (
        <>
          <h2 id="desk-holds-heading">Waiting for pickup</h2>
          <ul class="desk-session desk-hold-list">
            {waiting.map((hold) => (
              <li id={`desk-hold-${hold.id}`}>
                <span class="desk-hold-text">
                  <a href={`/staff/records/${hold.recordId}`}><cite>{hold.title}</cite></a>
                  {hold.author ? <> · {hold.author}</> : null}
                  <br />
                  {hold.callNumber ? <><span class="call">{hold.callNumber}</span> · </> : null}
                  {hold.barcode ? <><span class="call">{hold.barcode}</span> · </> : null}
                  <span class="muted">{hold.statusText}</span>
                </span>
                {hold.barcode ? (
                  <form
                    class="inline-form desk-action"
                    method="post"
                    action="/staff/checkout"
                    hx-post="/staff/checkout"
                    hx-target="#desk-live"
                    hx-swap="afterbegin"
                  >
                    {csrfField(props.csrf)}
                    <input type="hidden" name="patron_id" value={String(props.patronId)} />
                    <input type="hidden" name="barcode" value={hold.barcode} />
                    <button class="btn secondary" type="submit" aria-label={`Lend ${hold.title}`}>Lend</button>
                  </form>
                ) : null}
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {queued.length > 0 ? (
        <>
          {waiting.length > 0 ? (
            <h3 class="muted">Not ready yet</h3>
          ) : (
            <h2 id="desk-holds-heading" class="muted">On hold, not ready yet</h2>
          )}
          <ul class="desk-session desk-hold-list muted">
            {queued.map((hold) => (
              <li id={`desk-hold-${hold.id}`}>
                <span class="desk-hold-text">
                  <cite>{hold.title}</cite>{hold.author ? <> · {hold.author}</> : null} · {hold.statusText}
                </span>
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </section>
  );
}

export function NoticesToggle(props: {
  id: number;
  csrf: string;
  enabled: boolean;
  libraryWide: boolean;
  hasEmail: boolean;
  saved?: boolean;
  next?: string;
}) {
  const hint = !props.hasEmail
    ? "No email address on file, so nothing can be sent."
    : props.libraryWide
      ? "Notices are on for everyone in Settings, so this borrower gets them either way."
      : "Notices are off for everyone in Settings. Tick this to send this borrower's notices anyway: the morning notices, and hold emails from the Holds report.";
  return (
    <form
      class="phone-circ-toggle notices-toggle"
      method="post"
      action={`/staff/patrons/${props.id}/notices`}
      hx-post={props.next ? undefined : `/staff/patrons/${props.id}/notices`}
      hx-target={props.next ? undefined : "closest .notices-toggle"}
      hx-swap={props.next ? undefined : "outerHTML"}
    >
      {csrfField(props.csrf)}
      {props.next ? <input type="hidden" name="next" value={props.next} /> : null}
      <label class="field inline-check">
        <input
          type="checkbox"
          name="notices_enabled"
          value="1"
          checked={props.enabled}
          data-autosubmit
        />
        Send this borrower email notices
      </label>
      <span class="muted" role="status">{props.saved ? "Saved" : props.enabled || props.libraryWide ? "On" : "Off"}</span>
      <p class="field-hint">{hint}</p>
    </form>
  );
}

export function PhoneCircToggle(props: { id: number; csrf: string; enabled: boolean; saved?: boolean }) {
  return (
    <form
      class="phone-circ-toggle"
      method="post"
      action={`/staff/patrons/${props.id}/phone-circ`}
      hx-post={`/staff/patrons/${props.id}/phone-circ`}
      hx-target="closest .phone-circ-toggle"
      hx-swap="outerHTML"
    >
      {csrfField(props.csrf)}
      <label class="field inline-check">
        <input
          type="checkbox"
          name="phone_circ_enabled"
          value="1"
          checked={props.enabled}
          data-autosubmit
        />
        May check out and return with own phone
      </label>
      <span class="muted" role="status">{props.saved ? "Saved" : props.enabled ? "On" : "Off"}</span>
      <p class="field-hint">Even when phone circulation is open library-wide, you can switch this borrower off.</p>
    </form>
  );
}

export type DeskCheckoutRow = {
  title: string;
  barcode: string;
  callNumber?: string;
  dueAt: string;
  ok: boolean;
  message?: string;
};

export type PatronSuggestRow = {
  id: number;
  name: string;
  card: string;
  category: string;
  photo?: boolean;
  status?: string;
};

export function PatronSuggestList(props: { rows: PatronSuggestRow[]; csrf: string; query?: string }) {
  return (
    <ul role="listbox" id="patron-results" class="patron-results" aria-label="Matching borrowers">
      {props.rows.length === 0 && props.query && props.query.length >= 2 ? (
        <li class="muted">No borrowers match.</li>
      ) : null}
      {props.rows.map((row, index) => (
        <li role="option" aria-selected={index === 0 ? "true" : "false"}>
          <form method="post" action="/staff/checkout" hx-post="/staff/checkout" hx-target="#desk" hx-swap="outerHTML">
            {csrfField(props.csrf)}
            <input type="hidden" name="patron_id" value={String(row.id)} />
            <button type="submit" class="patron-option">
              {row.photo ? <img class="portrait tiny" src={`/staff/patrons/${row.id}/photo`} alt="" /> : <span class="portrait tiny placeholder" aria-hidden="true" />}
              <span class="patron-option-text">
                <strong>{row.name}</strong>
                <span class="call">{row.card}</span>
              </span>
              {row.status ? <span class="status warning">{row.status}</span> : <span class="muted">{row.category}</span>}
            </button>
          </form>
        </li>
      ))}
    </ul>
  );
}

/** CIRC-3: lend after a warning. Shown only when the warning is one staff may override. */
export function LendAnywayForm(props: { csrf: string; patronId: number; barcode: string }) {
  return (
    <form class="inline-form" method="post" action="/staff/checkout" hx-post="/staff/checkout" hx-target="#desk-live" hx-swap="afterbegin">
      {csrfField(props.csrf)}
      <input type="hidden" name="patron_id" value={String(props.patronId)} />
      <input type="hidden" name="barcode" value={props.barcode} />
      <input type="hidden" name="override" value="1" />
      <button class="btn secondary" type="submit">Lend anyway</button>
    </form>
  );
}

export function DeskCheckoutWorkspace(props: {
  csrf: string;
  patron?: DeskPatron | null;
  rows?: DeskCheckoutRow[];
  error?: string;
  confirm?: boolean;
  matchCount?: number;
}) {
  return (
    <div id="desk" class="desk-workspace">
      {!props.patron ? (
        <>
          <label class="field">Borrower <span class="required-note">Required</span>
            <input
              class="medium"
              name="patron"
              id="patron-lookup"
              form="find-borrower"
              required
              autofocus
              placeholder="Name, card, or email"
              hx-get="/staff/patrons/suggest"
              hx-trigger="input changed delay:250ms, search"
              hx-target="#patron-results"
              hx-swap="outerHTML"
              hx-include="this"
              autocomplete="off"
              aria-controls="patron-results"
              aria-autocomplete="list"
            />
          </label>
          <PatronSuggestList rows={[]} csrf={props.csrf} />
          <form
            id="find-borrower"
            class="inline-form"
            method="post"
            action="/staff/checkout"
            hx-post="/staff/checkout"
            hx-target="#desk"
            hx-swap="outerHTML"
            hx-include="#patron-lookup"
          >
            {csrfField(props.csrf)}
            <button class="btn primary" type="submit">Find borrower</button>
          </form>
          {props.matchCount != null && props.matchCount > 1 ? (
            <p class="error" role="alert">{props.matchCount} borrowers match: choose one</p>
          ) : null}
          {props.error ? <div class="error" id="checkout-error" role="alert"><p>{props.error}</p></div> : null}
        </>
      ) : (
        <>
          <div class="receipt" id="borrower-card">
            {props.patron.photo ? <img class="portrait" src={`/staff/patrons/${props.patron.id}/photo`} alt="" /> : null}
            <div>
              <h2>{props.patron.name}</h2>
              <p><span class="call">{props.patron.card}</span><span class="muted">{props.patron.category}</span></p>
              {props.patron.restrictedUntil ? (
                <p class="status critical">Restricted until {props.patron.restrictedUntil.slice(0, 10)}{props.patron.restrictionNote ? `: ${props.patron.restrictionNote}` : ""}</p>
              ) : null}
              <p class="muted">
                On loan: {props.patron.onLoan ?? 0}
                {(props.patron.overdue ?? 0) > 0 ? <> · Overdue: {props.patron.overdue}</> : null}
              </p>
              <p><a href="/staff/checkout">Change borrower</a></p>
            </div>
          </div>
          <div class="desk-barcode-row">
          <form
            class="inline-form"
            method="post"
            action="/staff/checkout"
            hx-post="/staff/checkout"
            hx-target="#desk-live"
            hx-swap="afterbegin"
          >
            {csrfField(props.csrf)}
            <input type="hidden" name="patron_id" value={String(props.patron.id)} />
            <label class="field">Barcode <span class="required-note">Required</span>
              <input
                class="short"
                name="barcode"
                required
                autofocus
                aria-invalid={props.error ? "true" : undefined}
                aria-describedby={props.error ? "checkout-error" : undefined}
              />
            </label>
            <button class="btn primary" type="submit">Lend</button>
          </form>
          <button type="button" class="btn secondary desk-scan-open" data-desk-scan>Scan</button>
          </div>
          {props.error ? (
            <div class="error" id="checkout-error" role="alert">
              <p>{props.error}</p>
              {props.confirm ? <LendAnywayForm csrf={props.csrf} patronId={props.patron.id} barcode={(props.rows ?? []).at(-1)?.barcode ?? ""} /> : null}
            </div>
          ) : null}
          <DeskHoldsPanel csrf={props.csrf} patronId={props.patron.id} holds={props.patron.holds ?? []} />
          <ul id="desk-live" class="desk-session" aria-live="polite">
            {(props.rows ?? []).map((row) => (
              <li class={row.ok ? "status good" : "status critical"}>
                {row.ok ? (
                  <>✓ <cite>{row.title}</cite>{row.callNumber ? <> · <span class="call">{row.callNumber}</span></> : null} · due {row.dueAt.slice(0, 10)}</>
                ) : (
                  <>✗ {row.message}</>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

export function DeskCheckoutPage(props: {
  csrf: string;
  path?: string;
  staffEmail?: string;
  isAdmin?: boolean;
  flash?: string;
  patron?: DeskPatron | null;
  rows?: DeskCheckoutRow[];
  error?: string;
  confirm?: boolean;
  matchCount?: number;
}) {
  return (
    <Layout
      title="Check out"
      staff
      csrf={props.csrf}
      path={props.path ?? "/staff/checkout"}
      staffEmail={props.staffEmail}
      isAdmin={props.isAdmin}
      flash={props.flash}
    >
      <h1>Check out</h1>
      <DeskCheckoutWorkspace {...props} />
    </Layout>
  );
}

export type OutNow = {
  total: number;
  rows: { barcode: string; title: string; borrower: string; dueDate: string; overdue: boolean }[];
};

export function DeskCheckinWorkspace(props: {
  csrf: string;
  branches: { code: string; label: string }[];
  branch?: string;
  rows?: { barcode: string; title?: string; borrower?: string; message: string; ok: boolean; action?: string }[];
  outNow?: OutNow;
}) {
  return (
    <div id="checkin-desk" class="desk-workspace">
      <form
        class="stack"
        method="post"
        action="/staff/checkin"
        hx-post="/staff/checkin"
        hx-target="#checkin-live"
        hx-swap="afterbegin"
      >
        {csrfField(props.csrf)}
        <label class="field">Branch
          <select class="medium" name="branch" id="checkin-branch" required>
            {props.branches.map((branch) => (
              <option value={branch.code} selected={branch.code === props.branch}>{branch.label}</option>
            ))}
          </select>
        </label>
        <div class="desk-barcode-row">
          <div class="inline-form">
            <label class="field">Barcode <span class="required-note">Required</span>
              <input class="short" name="barcode" required autofocus autocomplete="off" autocapitalize="characters" />
            </label>
            <button class="btn primary" type="submit">Return</button>
          </div>
          <button type="button" class="btn secondary desk-scan-open" data-desk-scan data-scan-continuous="1">Scan with camera</button>
        </div>
      </form>
      <ul id="checkin-live" class="desk-session" aria-live="polite">
        {(props.rows ?? []).map((row) => (
          <li class={row.ok ? (row.action?.startsWith("Hold") || row.action?.startsWith("Send") ? "status warning" : "status good") : "status critical"}>
            <span class="call">{row.barcode}</span>
            {row.title ? <> · <cite>{row.title}</cite></> : null}
            {row.borrower ? <span class="muted"> · from {row.borrower}</span> : null}
            <strong class="desk-action">{row.action ?? row.message}</strong>
          </li>
        ))}
      </ul>
      {props.outNow ? (
        <section class="out-now" aria-labelledby="out-now-heading">
          <h2 id="out-now-heading">Out now <span class="muted" data-out-count>({props.outNow.total})</span></h2>
          {props.outNow.rows.length === 0 ? (
            <p class="empty">Nothing is out.</p>
          ) : (
            <form
              method="post"
              action="/staff/checkin"
              hx-post="/staff/checkin"
              hx-target="#checkin-live"
              hx-swap="afterbegin"
            >
              {csrfField(props.csrf)}
              <input type="hidden" name="branch" value={props.branch ?? ""} data-branch-sync />
              <label class="field">Filter
                <input class="medium" type="search" data-filter-list="#out-now-list" placeholder="Title, barcode or borrower" autocomplete="off" />
              </label>
              <ul id="out-now-list" class="out-now-list">
                {props.outNow.rows.map((row) => (
                  <li data-out-barcode={row.barcode}>
                    <span class="out-main">
                      <cite>{displayTitle(row.title) || "Untitled"}</cite>
                      <span class="muted"> · <span class="call">{row.barcode}</span>{row.borrower ? <> · {row.borrower}</> : null}</span>
                    </span>
                    <span class={row.overdue ? "out-due overdue" : "out-due"}>
                      {row.overdue ? "Overdue, due " : "Due "}{row.dueDate}
                    </span>
                    <button class="btn secondary" type="submit" name="barcode" value={row.barcode}>Return</button>
                  </li>
                ))}
              </ul>
              {props.outNow.total > props.outNow.rows.length ? (
                <p class="muted">Showing {props.outNow.rows.length} of {props.outNow.total}, overdue first. Type or scan the barcode for the rest.</p>
              ) : null}
            </form>
          )}
        </section>
      ) : null}
    </div>
  );
}

export function DeskCheckinPage(props: {
  csrf: string;
  path?: string;
  staffEmail?: string;
  branches: { code: string; label: string }[];
  branch?: string;
  rows?: { barcode: string; title?: string; borrower?: string; message: string; ok: boolean; action?: string }[];
  outNow?: OutNow;
}) {
  return (
    <Layout
      title="Check in"
      staff
      csrf={props.csrf}
      path={props.path ?? "/staff/checkin"}
      staffEmail={props.staffEmail}
      kicker={props.branch ? `Staff · ${displayCode(props.branch, Object.fromEntries(props.branches.map((b) => [b.code, b.label])))}` : "Staff"}
    >
      <h1>Check in</h1>
      <DeskCheckinWorkspace {...props} />
    </Layout>
  );
}

export { B_SUBCLASSES, LC_CLASSES };

function searchHref(state: SearchState): string {
  const params = new URLSearchParams();
  if (state.q) params.set("q", state.q);
  if (state.sort && state.sort !== "relevance") params.set("sort", state.sort);
  if (state.branch) params.set("branch", state.branch);
  if (state.type) params.set("type", state.type);
  if (state.collection) params.set("collection", state.collection);
  if (state.decade) params.set("decade", state.decade);
  if (state.lcc) params.set("lcc", state.lcc);
  if (state.au) params.set("au", state.au);
  if (state.su) params.set("su", state.su);
  if (state.available) params.set("available", state.available);
  if (state.offset) params.set("offset", String(state.offset));
  const qs = params.toString();
  return qs ? `/?${qs}` : "/";
}

function clearAllHref(state: SearchState): string {
  return searchHref({ q: state.q, sort: state.sort });
}

function hiddenSearchFields(state: SearchState, skip: string[] = []) {
  const entries: [string, string | undefined][] = [
    ["q", state.q],
    ["sort", state.sort],
    ["branch", state.branch],
    ["type", state.type],
    ["collection", state.collection],
    ["decade", state.decade],
    ["lcc", state.lcc],
    ["au", state.au],
    ["su", state.su],
    ["available", state.available],
  ];
  return entries
    .filter(([key, value]) => value && !skip.includes(key))
    .map(([key, value]) => <input type="hidden" name={key} value={value!} />);
}

/** OPAC-13: stands in for a narrowed search opened from outside the site. A form, because crawlers follow links. */
export function ShowSearchPage(props: { state: SearchState }) {
  return (
    <Layout title="Catalogue" noindex>
      <h1>Show this search?</h1>
      <p>This link opens a search with several filters. Press the button to see the books.</p>
      <form method="get" action="/">
        {hiddenSearchFields(props.state)}
        {props.state.offset ? <input type="hidden" name="offset" value={String(props.state.offset)} /> : null}
        <input type="hidden" name="show" value="1" />
        <button type="submit" class="btn primary">Show the books</button>
      </form>
    </Layout>
  );
}

function facetHref(facet: Facet, state: SearchState): string {
  const next = { ...state, offset: 0 };
  if (facet.name === "branch") next.branch = state.branch === facet.value ? undefined : facet.value;
  else if (facet.name === "subject") next.su = state.su === facet.value ? undefined : facet.value;
  else if (facet.name === "author") next.au = state.au === facet.value ? undefined : facet.value;
  else if (facet.name === "item_type") next.type = state.type === facet.value ? undefined : facet.value;
  else if (facet.name === "collection") next.collection = state.collection === facet.value ? undefined : facet.value;
  else if (facet.name === "decade") {
    const decade = facet.value.slice(0, 3);
    next.decade = state.decade === decade ? undefined : decade;
  }
  return searchHref(next);
}

export type StaffHoldsReportPageProps = {
  data: StaffHoldsReportData;
  /** patron id → when a "hold ready" email last went to them (NOTE-6). */
  emailed?: Record<number, string>;
  branches: { code: string; label: string }[];
  selectedBranch: string;
  timeZone: string;
  now: Date;
  csrf: string;
  path?: string;
  staffEmail?: string;
  isAdmin?: boolean;
  flash?: string | null;
};

/** NOTE-6: waiting holds grouped by borrower, in the order each borrower first appears. */
function groupByPatron<T extends { patronId: number }>(rows: T[]): T[][] {
  const groups = new Map<number, T[]>();
  for (const row of rows) {
    const group = groups.get(row.patronId) ?? [];
    group.push(row);
    groups.set(row.patronId, group);
  }
  return [...groups.values()];
}

export function StaffHoldsReportPage(props: StaffHoldsReportPageProps) {
  const { data, branches, selectedBranch, timeZone, now, csrf } = props;
  const { waiting, toPull, onLoan, totalCount } = data;
  const csvUrl = `/staff/reports/holds?format=csv${selectedBranch ? `&branch=${encodeURIComponent(selectedBranch)}` : ""}`;

  return (
    <Layout title="Holds" staff csrf={csrf} path={props.path} staffEmail={props.staffEmail} isAdmin={props.isAdmin} kicker="Staff" flash={props.flash ?? undefined}>
      <h1>Holds</h1>
      <p class="muted">
        {totalCount} active {totalCount === 1 ? "hold" : "holds"} · {waiting.length} waiting for pickup · {toPull.length} to pull from stacks · {onLoan.length} on loan
      </p>

      <div class="section-toolbar">
        <form class="inline-form" method="get" action="/staff/reports/holds">
          <label class="field">
            Branch
            <select class="medium" name="branch">
              <option value="">All branches</option>
              {branches.map((b) => (
                <option value={b.code} selected={b.code === selectedBranch}>
                  {b.label}
                </option>
              ))}
            </select>
          </label>
          <button class="btn secondary" type="submit">Apply</button>
        </form>
        <a class="btn secondary" href={csvUrl}>Download CSV</a>
      </div>

      {totalCount === 0 ? (
        <p class="empty">No holds waiting.</p>
      ) : (
        <>
          {waiting.length > 0 ? (
            <section class="stack">
              <p class="label">Waiting for pickup ({waiting.length})</p>
              <table>
                <thead>
                  <tr>
                    <th>Patron</th>
                    <th>Title</th>
                    <th>Call number</th>
                    <th>Barcode</th>
                    <th>Pickup branch</th>
                    <th>Expires</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {groupByPatron(waiting).map((group) => {
                    const first = group[0]!;
                    const emailedAt = props.emailed?.[first.patronId];
                    const upToDate = Boolean(emailedAt && group.every((row) => (row.waitingSince ?? "") <= emailedAt));
                    const emailHref = `/staff/patrons/${first.patronId}/holds-email${selectedBranch ? `?branch=${encodeURIComponent(selectedBranch)}` : ""}`;
                    return group.map((row, index) => (
                      <tr class={index === 0 ? "hold-group-start" : "hold-group-cont"}>
                        {index === 0 ? (
                          <td rowspan={group.length}>
                            <a href={`/staff/patrons/${row.patronId}`}>{row.patronName}</a>
                            <br />
                            <span class="call muted">{row.patronCard}</span>
                            <div class="hold-email">
                              {row.patronEmail ? (
                                <a class="btn secondary" href={emailHref}>
                                  {upToDate ? "Email again" : "Email"}
                                </a>
                              ) : (
                                <div class="muted">No email on file</div>
                              )}
                              {row.patronEmail && emailedAt ? (
                                <div class="muted">
                                  {upToDate ? "Emailed" : "Last emailed"} {formatDate(emailedAt, timeZone, now)}
                                </div>
                              ) : null}
                            </div>
                          </td>
                        ) : null}
                        <td>
                          <cite class="work">
                            <a href={`/staff/records/${row.recordId}`}>{displayTitle(row.title)}</a>
                          </cite>
                          {row.author ? <div class="muted">{row.author}</div> : null}
                        </td>
                        <td class="call">{row.callNumber || "—"}</td>
                        <td class="call">{row.barcode || "—"}</td>
                        <td>{row.pickupBranch}</td>
                        <td>
                          {row.expiresAt ? (
                            <time datetime={row.expiresAt.slice(0, 10)}>
                              {formatDate(row.expiresAt, timeZone, now)}
                            </time>
                          ) : (
                            "—"
                          )}
                        </td>
                        <td>
                          <form method="post" action={`/staff/holds/${row.holdId}/cancel`}>
                            {csrfField(csrf)}
                            <button class="btn secondary" type="submit">Cancel</button>
                          </form>
                        </td>
                      </tr>
                    ));
                  })}
                </tbody>
              </table>
            </section>
          ) : null}

          <section class="stack">
            <p class="label">To pull from stacks ({toPull.length})</p>
            {toPull.length === 0 ? (
              <p class="empty">No items to pull from the stacks.</p>
            ) : (
              <table>
                <thead>
                  <tr>
                    <th>Call number</th>
                    <th>Title</th>
                    <th>Pickup branch</th>
                    <th>Barcode</th>
                    <th>Patron</th>
                    <th>Placed</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {toPull.map((row) => (
                    <tr>
                      <td class="call">{row.callNumber || "—"}</td>
                      <td>
                        <cite class="work">
                          <a href={`/staff/records/${row.recordId}`}>{displayTitle(row.title)}</a>
                        </cite>
                        {row.author ? <div class="muted">{row.author}</div> : null}
                      </td>
                      <td>{row.pickupBranch}</td>
                      <td class="call">{row.barcode || "—"}</td>
                      <td>
                        <a href={`/staff/patrons/${row.patronId}`}>{row.patronName}</a>
                        <br />
                        <span class="call muted">{row.patronCard}</span>
                      </td>
                      <td>
                        <time datetime={row.placedAt.slice(0, 10)}>
                          {formatDate(row.placedAt, timeZone, now)}
                        </time>
                      </td>
                      <td>
                        <form method="post" action={`/staff/holds/${row.holdId}/cancel`}>
                          {csrfField(csrf)}
                          <button class="btn secondary" type="submit">Cancel</button>
                        </form>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>

          <section class="stack">
            <p class="label">Awaiting return ({onLoan.length})</p>
            {onLoan.length === 0 ? (
              <p class="empty">No holds waiting for returned items.</p>
            ) : (
              <table>
                <thead>
                  <tr>
                    <th>Title</th>
                    <th>Call number</th>
                    <th>Patron</th>
                    <th>Queue</th>
                    <th>Earliest due</th>
                    <th>Placed</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {onLoan.map((row) => (
                    <tr>
                      <td>
                        <cite class="work">
                          <a href={`/staff/records/${row.recordId}`}>{displayTitle(row.title)}</a>
                        </cite>
                        {row.author ? <div class="muted">{row.author}</div> : null}
                      </td>
                      <td class="call">{row.callNumber || "—"}</td>
                      <td>
                        <a href={`/staff/patrons/${row.patronId}`}>{row.patronName}</a>
                        <br />
                        <span class="call muted">{row.patronCard}</span>
                      </td>
                      <td>{row.queuePosition ? `${row.queuePosition} of ${row.totalInQueue ?? row.queuePosition}` : "1"}</td>
                      <td>
                        {row.earliestDue ? (
                          <time datetime={row.earliestDue.slice(0, 10)}>
                            {formatDate(row.earliestDue, timeZone, now)}
                          </time>
                        ) : (
                          "On loan"
                        )}
                      </td>
                      <td>
                        <time datetime={row.placedAt.slice(0, 10)}>
                          {formatDate(row.placedAt, timeZone, now)}
                        </time>
                      </td>
                      <td>
                        <form method="post" action={`/staff/holds/${row.holdId}/cancel`}>
                          {csrfField(csrf)}
                          <button class="btn secondary" type="submit">Cancel</button>
                        </form>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>
        </>
      )}
    </Layout>
  );
}
