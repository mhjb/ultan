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
  staff?: boolean;
}) {
  return (
    <Layout title="Catalogue" staff={props.staff}>
      <form class="search" action="/" method="get" role="search">
        <label class="visually-hidden" for="q">Search the catalogue</label>
        <input id="q" type="search" name="q" value={props.query} placeholder="Title, author, subject, ISBN, call number" />
        <button type="submit">Search</button>
      </form>
      <p><a href="/search">Advanced search</a></p>
      {props.message ? <p class="banner">{props.message}</p> : null}
      {props.facets.length > 0 ? (
        <p class="facets">
          {props.facets.map((facet) => (
            <a href={facetHref(facet)}>{facet.value} ({facet.count})</a>
          ))}
        </p>
      ) : null}
      <ul class="hits">
        {props.hits.map((hit) => (
          <li class="with-cover">
            <img class="cover" src={`/covers/record/${hit.id}?fetch=1`} alt="" />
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
  staff?: boolean;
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
    <Layout title={props.record.title} head={head} staff={props.staff} csrf={props.csrf}>
      <article>
        <img class="cover large" src={`/covers/record/${props.record.id}?fetch=1`} alt="" />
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
        <p>
          <a href={`/records/${props.record.id}/citation.ris`}>Download RIS</a>
          {" · "}
          <a href={`/records/${props.record.id}/citation.bib`}>Download BibTeX</a>
        </p>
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

export function StaffHome(props: { csrf?: string; pending?: number; summary?: string; failed?: number }) {
  return (
    <Layout title="Staff" staff csrf={props.csrf}>
      <h1>Staff</h1>
      {props.pending ? <p class="banner"><a href="/staff/patrons?status=pending">{props.pending} registration waiting</a></p> : null}
      <ul>
        <li><a href="/staff/checkout">Check out</a></li>
        <li><a href="/staff/checkin">Check in</a></li>
        <li><a href="/staff/patrons">Borrowers</a></li>
        <li><a href="/staff/copy">Copy a record</a></li>
        <li><a href="/staff/records/new">Add a record</a></li>
        <li><a href="/staff/authorities">Authorities</a></li>
        <li><a href="/staff/reports/loans">Current loans</a></li>
        <li><a href="/staff/reports/overdues">Overdues</a></li>
        <li><a href="/staff/reports/holds">Holds</a></li>
        <li><a href="/staff/notices">Notice preview</a></li>
        <li><a href="/staff/calendar">Closed days</a></li>
        <li><a href="/staff/rules">Loan rules</a></li>
        <li><a href="/staff/branches">Branches</a></li>
        <li><a href="/staff/labels">Labels</a></li>
        <li><a href="/staff/audit">Audit log</a></li>
        <li><a href="/staff/items/away">Items away from home</a></li>
        <li><a href="/staff/items/lost">Mark lost or found</a></li>
        <li><a href="/staff/stocktake">Stocktake</a></li>
        <li><a href="/staff/changes">Catalogue changes</a></li>
        <li><a href="/staff/call-numbers">Needs a call number</a></li>
        <li><a href="/staff/topics">Topics</a></li>
        <li><a href="/staff/lists">Lists</a></li>
        <li><a href="/staff/reports">Reports</a></li>
        <li><a href="/staff/analytics">Analytics</a></li>
        <li><a href="/staff/settings">Settings</a></li>
        <li><a href="/staff/users">Staff and kiosks</a></li>
        <li><a href="/staff/notices/template">Notice template</a></li>
        <li><a href="/staff/koha">Koha consumers</a></li>
      </ul>
      {props.summary ? <p>{props.summary}</p> : null}
      {props.failed ? <p class="banner"><a href="/staff/notices">{props.failed} notice failed</a></p> : null}
      {props.csrf ? (
        <form method="post" action="/staff/backup">
          {csrfField(props.csrf)}
          <button type="submit">Save a backup</button>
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
      <label>Surname <input name="surname" value={patron.surname} required /></label>
      <label>First name <input name="first_name" value={patron.first_name} /></label>
      <label>Preferred name <input name="preferred_name" value={patron.preferred_name} /></label>
      <label>Category <select name="category">{categories.map((category) => <option value={category.code} selected={category.code === patron.category}>{category.label}</option>)}</select></label>
      <label>Email <input type="email" name="email" value={patron.email} /></label>
      <label>Phone <input name="phone" value={patron.phone} /></label>
      <label>Expiry <input name="expiry" value={patron.expiry} placeholder="YYYY-MM-DD" /></label>
      <label>Staff note <textarea name="staff_note">{patron.staff_note}</textarea></label>
      <label>Restriction note <input name="restriction_note" value={patron.restriction_note} /></label>
      <label>Restricted until <input name="restricted_until" value={patron.restricted_until} placeholder="YYYY-MM-DD" /></label>
      <label>Phone circulation <input type="checkbox" name="phone_circ_enabled" value="1" checked={patron.phone_circ_enabled === 1} /></label>
    </>
  );
}

export function PatronListPage(props: {
  query: string;
  patrons: { id: number; card_number: string; surname: string; first_name: string; email: string; category: string; photo_key?: string | null }[];
}) {
  return (
    <Layout title="Borrowers" staff>
      <h1>Borrowers</h1>
      <form class="search" action="/staff/patrons" method="get" role="search">
        <input type="search" name="q" value={props.query} placeholder="Name, card number, or email" />
        <button type="submit">Search</button>
      </form>
      <p><a href="/staff/patrons/new">Add a borrower</a></p>
      <ul class="hits">
        {props.patrons.map((patron) => (
          <li class={patron.photo_key ? "with-photo" : undefined}>
            {patron.photo_key ? <img class="portrait" src={`/staff/patrons/${patron.id}/photo`} alt="" /> : null}
            <a href={`/staff/patrons/${patron.id}`}>{[patron.surname, patron.first_name].filter(Boolean).join(", ") || patron.email || "Borrower"}</a>
            <span class="call">{patron.card_number}</span>
          </li>
        ))}
      </ul>
    </Layout>
  );
}

export function PatronEditPage(props: {
  patron: PatronFields & { id?: number; card_number?: string };
  categories: { code: string; label: string }[];
  loans: PatronLoanRow[];
  csrf: string;
  canAnonymise: boolean;
}) {
  const action = props.patron.id == null ? "/staff/patrons" : `/staff/patrons/${props.patron.id}`;
  return (
    <Layout title="Borrower" staff csrf={props.csrf}>
      <h1>{props.patron.card_number ? <span class="call">{props.patron.card_number}</span> : "New borrower"}</h1>
      {props.patron.photo_key && props.patron.id != null ? <img class="portrait large" src={`/staff/patrons/${props.patron.id}/photo`} alt="" /> : null}
      <form class="stack" method="post" action={action}>
        {patronFields(props.patron, props.categories, props.csrf)}
        <button type="submit">Save</button>
      </form>
      {props.loans.length > 0 ? (
        <>
          <h2>Loans</h2>
          <ul>
            {props.loans.map((loan) => (
              <li>{loan.title} <span class="call">{loan.barcode}</span> due {loan.due_at.slice(0, 10)}{loan.returned_at ? ` returned ${loan.returned_at.slice(0, 10)}` : ""}</li>
            ))}
          </ul>
        </>
      ) : null}
      {props.patron.id != null && props.patron.status === "pending" ? (
        <form method="post" action={`/staff/patrons/${props.patron.id}/approve`}>
          {csrfField(props.csrf)}
          <button type="submit">Approve</button>
        </form>
      ) : null}
      {props.patron.id != null ? (
        <form method="post" action={`/staff/patrons/${props.patron.id}/unlink`}>
          {csrfField(props.csrf)}
          <button type="submit">Unlink Google</button>
        </form>
      ) : null}
      {props.canAnonymise && props.patron.id != null ? (
        <form method="post" action={`/staff/patrons/${props.patron.id}/anonymise`}>
          {csrfField(props.csrf)}
          <button type="submit">Anonymise</button>
        </form>
      ) : null}
    </Layout>
  );
}

export function MessagePage(props: { title: string; message: string; staff?: boolean; action?: { href: string; label: string } }) {
  return (
    <Layout title={props.title} staff={props.staff}>
      <h1>{props.title}</h1>
      <p class="banner">{props.message}</p>
      {props.action ? <p><a href={props.action.href}>{props.action.label}</a></p> : null}
    </Layout>
  );
}

export function RegisterPage(props: {
  csrf: string;
  email: string;
  surname: string;
  firstName: string;
  categories: { code: string; label: string }[];
  lockedEmail: boolean;
}) {
  return (
    <Layout title="Register" csrf={props.csrf}>
      <h1>Register</h1>
      <form class="stack" method="post" action="/register">
        {csrfField(props.csrf)}
        <label>Surname <input name="surname" value={props.surname} required /></label>
        <label>First name <input name="first_name" value={props.firstName} /></label>
        <label>Email <input type="email" name="email" value={props.email} required readonly={props.lockedEmail} /></label>
        <label>Phone <input name="phone" required /></label>
        <label>Category <select name="category">{props.categories.map((category) => <option value={category.code}>{category.label}</option>)}</select></label>
        <label>I agree to the library terms <input type="checkbox" name="agree" value="1" required /></label>
        <button type="submit">Register</button>
      </form>
    </Layout>
  );
}

export function AccountPage(props: {
  csrf: string;
  staff: boolean;
  photo: boolean;
  loans: { id: number; title: string; due_at: string; barcode: string }[];
  history: { title: string; due_at: string; returned_at: string }[];
  holds: { id: number; title: string; status: string; position: string }[];
  contact: { preferred_name: string; phone: string; email: string };
  phoneCirc?: boolean;
  overdue?: number;
  openingHours?: string;
  returnBranch?: string;
}) {
  return (
    <Layout title="My account" csrf={props.csrf} staff={props.staff} app>
      <h1>My account</h1>
      <p data-overdue={props.overdue ?? 0}>{props.openingHours ? `Opening hours: ${props.openingHours}` : null}</p>
      <form class="search" action="/" method="get" role="search">
        <label class="visually-hidden" for="account-q">Search</label>
        <input id="account-q" type="search" name="q" />
        <button type="submit">Search</button>
      </form>
      <p><a href="/account/scan">Scan a barcode</a></p>
      {props.photo ? <img class="portrait" src="/account/photo" alt="" /> : null}
      <h2>Current loans</h2>
      <ul>
        {props.loans.map((loan) => (
          <li>
            {loan.title} <span class="call">{loan.barcode}</span> due {loan.due_at.slice(0, 10)}
            <form method="post" action={`/account/loans/${loan.id}/renew`}>
              {csrfField(props.csrf)}
              <button type="submit">Renew</button>
            </form>
          </li>
        ))}
      </ul>
      <h2>Holds</h2>
      <ul>
        {props.holds.map((hold) => (
          <li>
            {hold.title} {hold.status} {hold.position}
            <form method="post" action={`/account/holds/${hold.id}/cancel`}>
              {csrfField(props.csrf)}
              <button type="submit">Cancel</button>
            </form>
          </li>
        ))}
      </ul>
      <h2>Borrowing history</h2>
      <ul>
        {props.history.map((loan) => (
          <li>{loan.title} returned {loan.returned_at.slice(0, 10)}</li>
        ))}
      </ul>
      <h2>Contact details</h2>
      <form class="stack" method="post" action="/account">
        {csrfField(props.csrf)}
        <label>Email <input value={props.contact.email} readonly /></label>
        <label>Preferred name <input name="preferred_name" value={props.contact.preferred_name} /></label>
        <label>Phone <input name="phone" value={props.contact.phone} /></label>
        <button type="submit">Save</button>
      </form>
      {props.phoneCirc ? (
        <>
          <h2>Return</h2>
          <form method="post" action="/app/checkin">
            {csrfField(props.csrf)}
            <label>Where are you returning it? <input name="branch" value={props.returnBranch ?? ""} required /></label>
            <label>Barcode <input name="barcode" required /></label>
            <button type="submit">Return</button>
          </form>
          <form method="post" action="/app/checkout">
            {csrfField(props.csrf)}
            <label>Check out barcode <input name="barcode" required /></label>
            <button type="submit">Check out</button>
          </form>
        </>
      ) : null}
      <h2>Reminders</h2>
      <form method="post" action="/account/push">
        {csrfField(props.csrf)}
        <label>Endpoint <input name="endpoint" placeholder="https://example.org.nz/push" /></label>
        <label>Key <input name="p256dh" /></label>
        <label>Auth <input name="auth" /></label>
        <button type="submit">Turn on reminders</button>
      </form>
      <form method="post" action="/auth/sign-out" data-sign-out="1">
        {csrfField(props.csrf)}
        <button type="submit">Sign out</button>
      </form>
      <script src="/pwa.js" />
    </Layout>
  );
}

function facetHref(facet: Facet): string {
  if (facet.name === "branch") return `/?branch=${encodeURIComponent(facet.value)}`;
  if (facet.name === "subject") return `/?q=${encodeURIComponent(`su:"${facet.value}"`)}`;
  if (facet.name === "item_type") return `/?type=${encodeURIComponent(facet.value)}`;
  if (facet.name === "collection") return `/?collection=${encodeURIComponent(facet.value)}`;
  if (facet.name === "decade") return `/?decade=${encodeURIComponent(facet.value.slice(0, 3))}`;
  return `/?q=${encodeURIComponent(`au:"${facet.value}"`)}`;
}
