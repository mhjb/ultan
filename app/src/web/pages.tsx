import { apa7, chicago, coins, type CitationSource } from "../domain/citations.ts";
import type { HoldingView, SearchHit, Facet } from "../services/search.ts";
import type { Child } from "hono/jsx";
import { csrfField, Layout } from "./layout.tsx";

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

export function HomePage(props: {
  query: string;
  hits: SearchHit[];
  facets: Facet[];
  message?: string;
}) {
  return (
    <Layout title="Catalogue">
      <form class="search" action="/" method="get" role="search">
        <label class="visually-hidden" for="q">Search the catalogue</label>
        <input id="q" type="search" name="q" value={props.query} placeholder="Title, author, subject, ISBN, call number" />
        <button type="submit">Search</button>
      </form>
      {props.message ? <p class="banner">{props.message}</p> : null}
      {props.facets.length > 0 ? (
        <p class="facets">
          {props.facets.map((facet) => (
            <a href={`/?q=${encodeURIComponent(`au:"${facet.value}"`)}`}>{facet.value} ({facet.count})</a>
          ))}
        </p>
      ) : null}
      <ul class="hits">
        {props.hits.map((hit) => (
          <li>
            <div>
              <a href={`/records/${hit.id}`}>{hit.title || "Untitled"}</a>
              <div class="muted">{hit.author}{hit.pubYear ? ` · ${hit.pubYear}` : ""}</div>
            </div>
            <div class="call">{hit.callNumber}</div>
          </li>
        ))}
      </ul>
      {props.query && props.hits.length === 0 ? <p>No records matched.</p> : null}
    </Layout>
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
  holdings: HoldingView[];
  csrf?: string;
  signedIn?: boolean;
}) {
  const source = citationSource(props.record);
  const subjects = JSON.parse(props.record.subjects) as string[];
  const isbns = JSON.parse(props.record.isbns) as string[];
  const head = (
    <>
      {props.head}
      <meta name="citation_title" content={props.record.title} />
      <meta name="citation_author" content={props.record.author} />
      <meta name="citation_publication_date" content={props.record.pub_year} />
      <meta name="citation_publisher" content={props.record.publisher} />
    </>
  );
  return (
    <Layout title={props.record.title} head={head}>
      <article>
        <h1>{props.record.title || "Untitled"}</h1>
        <p>{props.record.author}</p>
        <p class="muted">
          {[props.record.edition, props.record.publisher, props.record.pub_year].filter(Boolean).join(" · ")}
        </p>
        {props.record.series ? <p>Series: {props.record.series}</p> : null}
        {props.record.notes ? <p>{props.record.notes}</p> : null}
        {subjects.length > 0 ? (
          <p>
            {subjects.map((subject) => (
              <a href={`/?q=${encodeURIComponent(`su:"${subject}"`)}`}>{subject}</a>
            ))}
          </p>
        ) : null}
        {isbns.length > 0 ? <p class="muted">ISBN {isbns.join(", ")}</p> : null}
        <h2>Copies</h2>
        <table>
          <thead>
            <tr>
              <th>Call number</th>
              <th>Branch</th>
              <th>Collection</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {props.holdings.map((holding) => (
              <tr>
                <td class="call">{holding.callNumber}</td>
                <td>{holding.branch}</td>
                <td>{holding.collection}{holding.enumchron ? ` ${holding.enumchron}` : ""}</td>
                <td>{statusLabel(holding)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <h2>Citation</h2>
        <p>{apa7(source)}</p>
        <p>{chicago(source)}</p>
        <span class="Z3988" title={coins(source)} />
        {props.signedIn && props.csrf ? (
          <form method="post" action={`/records/${props.record.id}/holds`}>
            {csrfField(props.csrf)}
            <label>Pickup branch <input name="pickup" required /></label>
            <button type="submit">Place a hold</button>
          </form>
        ) : null}
      </article>
    </Layout>
  );
}

function statusLabel(holding: HoldingView): string {
  if (holding.status === "not_for_loan") return "Reference — library use only";
  if (holding.status === "on_loan" && holding.dueAt) return `On loan until ${holding.dueAt.slice(0, 10)}`;
  if (holding.status === "on_hold") return "On hold";
  if (holding.status === "available") return holding.location ? `Available · ${holding.location}` : "Available";
  return holding.status.replaceAll("_", " ");
}

export function StaffHome() {
  return (
    <Layout title="Staff" staff>
      <h1>Staff</h1>
      <ul>
        <li><a href="/staff/checkout">Check out</a></li>
        <li><a href="/staff/checkin">Check in</a></li>
        <li><a href="/staff/patrons">Borrowers</a></li>
        <li><a href="/staff/records/new">Add a record</a></li>
        <li><a href="/staff/reports/loans">Current loans</a></li>
        <li><a href="/staff/items/away">Items away from home</a></li>
      </ul>
    </Layout>
  );
}

export function MessagePage(props: { title: string; message: string; staff?: boolean }) {
  return (
    <Layout title={props.title} staff={props.staff}>
      <h1>{props.title}</h1>
      <p class="banner">{props.message}</p>
    </Layout>
  );
}
