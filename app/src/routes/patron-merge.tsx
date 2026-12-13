import type { Context, Hono } from "hono";
import type { Database, Statement } from "../db/database.ts";
import {
  choicesFromForm,
  defaultMergeChoices,
  findDuplicateGroups,
  MERGE_FIELDS,
  planMerge,
  type MergeChoices,
  type MergeField,
  type MergePatron,
  type MergeResult,
} from "../domain/patron-merge.ts";
import { patronPhotoKey } from "../domain/patrons.ts";
import type { ObjectBucket } from "../storage.ts";
import { flashRedirect } from "../web/flash.ts";
import { csrfField, Layout } from "../web/layout.tsx";
import { ErrorPage } from "../web/pages.tsx";
import { staffShell } from "../web/staff-context.ts";

type Vars = { csrf: string; email: string; staffRole: string | null; form: Record<string, string> };
type Ctx = Context<{ Variables: Vars }>;

type Activity = { onLoan: number; history: number; holds: number; google: number; notices: number };

const FIELD_LABELS: Record<MergeField, string> = {
  card: "Card number",
  name: "Name",
  category: "Category",
  email: "Email",
  phone: "Phone",
  expiry: "Expiry",
  photo: "Photo",
};

const PATRON_COLUMNS = `id, card_number, surname, first_name, preferred_name, category, email, phone, expiry, staff_note,
  restriction_note, restricted_until, phone_circ_enabled, notices_enabled, status, extra, photo_key, koha_borrowernumber`;

function displayName(p: { surname: string; first_name: string; preferred_name: string; email?: string }): string {
  const full = [p.first_name, p.surname].filter(Boolean).join(" ");
  if (p.preferred_name && full && p.preferred_name !== p.first_name) return `${full} (${p.preferred_name})`;
  return full || p.preferred_name || p.email || "Borrower";
}

/** PAT-6: staff merge two borrower records, choosing which details to keep, after a confirm step. */
export function registerPatronMerge(app: Hono<{ Variables: Vars }>, db: Database, now: () => Date, options: { bucket?: ObjectBucket }): void {
  async function load(id: number): Promise<MergePatron | null> {
    if (!Number.isInteger(id) || id <= 0) return null;
    return (
      (await db.get<MergePatron>(`select ${PATRON_COLUMNS} from patrons where id = ? and anonymised_at is null and merged_into is null`, [id])) ?? null
    );
  }

  async function activity(id: number): Promise<Activity> {
    const row = await db.get<Activity>(
      `select (select count(*) from loans where patron_id = ? and returned_at is null) as onLoan,
              (select count(*) from loans where patron_id = ? and returned_at is not null) as history,
              (select count(*) from holds where patron_id = ? and status in ('queued', 'waiting')) as holds,
              (select count(*) from patron_identities where patron_id = ?) as google,
              (select count(*) from notices where patron_id = ?) as notices`,
      [id, id, id, id, id],
    );
    return row ?? { onLoan: 0, history: 0, holds: 0, google: 0, notices: 0 };
  }

  async function categoryLabel(): Promise<(code: string) => string> {
    const rows = await db.all<{ code: string; label: string }>("select code, label from lookups where kind = 'patron_category'");
    return (code) => rows.find((row) => row.code === code)?.label ?? code;
  }

  async function pair(c: Ctx): Promise<{ a: MergePatron; b: MergePatron } | Response> {
    const a = await load(Number(c.req.param("id")));
    const b = await load(Number(c.req.param("other")));
    if (!a || !b || a.id === b.id) {
      return c.html(
        <ErrorPage title="Merge borrowers" message="Pick two different borrowers that are still active." staff action={{ href: "/staff/patrons/duplicates", label: "Possible duplicates" }} />,
        404,
      );
    }
    return { a, b };
  }

  function fieldValue(p: MergePatron, field: MergeField, label: (code: string) => string): string {
    switch (field) {
      case "card": return p.card_number;
      case "name": return displayName(p);
      case "category": return label(p.category);
      case "email": return p.email || "—";
      case "phone": return p.phone || "—";
      case "expiry": return p.expiry || "—";
      case "photo": return p.photo_key ? "Has a photo" : "—";
    }
  }

  async function candidates(): Promise<MergePatron[]> {
    return db.all<MergePatron>(`select ${PATRON_COLUMNS} from patrons where anonymised_at is null and merged_into is null`);
  }

  app.get("/staff/patrons/duplicates", async (c) => {
    const patrons = await candidates();
    const byId = new Map(patrons.map((p) => [p.id, p]));
    const groups = findDuplicateGroups(patrons);
    const label = await categoryLabel();
    return c.html(
      <Layout title="Possible duplicate borrowers" {...staffShell(c, "/staff/patrons")}>
        <h1>Possible duplicate borrowers</h1>
        <p class="muted">Borrowers who share an email address, or a surname and first name. Compare a pair to merge them; nothing changes until you confirm.</p>
        {groups.length === 0 ? <p class="empty">No likely duplicates.</p> : null}
        {groups.map((group) => {
          const [first, ...rest] = group.ids;
          return (
            <section class="merge-group">
              <p class="label">Same {group.reasons.join(" and ")}</p>
              <table>
                <thead><tr><th>Name</th><th>Card</th><th>Category</th><th>Email</th><th></th></tr></thead>
                <tbody>
                  {group.ids.map((id) => {
                    const p = byId.get(id)!;
                    return (
                      <tr>
                        <td><a href={`/staff/patrons/${id}`}>{displayName(p)}</a></td>
                        <td class="call">{p.card_number}</td>
                        <td>{label(p.category)}</td>
                        <td>{p.email}</td>
                        <td>{id === first ? null : <a class="btn secondary" href={`/staff/patrons/${first}/merge/${id}`}>Compare</a>}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              {rest.length > 1 ? <p class="muted">Merge one pair at a time.</p> : null}
            </section>
          );
        })}
      </Layout>,
    );
  });

  app.get("/staff/patrons/:id{[0-9]+}/merge", async (c) => {
    const self = await load(Number(c.req.param("id")));
    if (!self) return c.html(<ErrorPage title="Merge borrowers" message="Borrower not found." staff action={{ href: "/staff/patrons", label: "Borrowers" }} />, 404);
    const query = (c.req.query("q") ?? "").trim();
    const all = await candidates();
    const group = findDuplicateGroups(all).find((g) => g.ids.includes(self.id));
    const likely = all.filter((p) => p.id !== self.id && group?.ids.includes(p.id));
    const lowered = query.toLowerCase();
    const matches = query
      ? all
          .filter((p) => p.id !== self.id)
          .filter((p) => p.card_number === query || [p.surname, p.first_name, p.preferred_name, p.email].some((v) => v.toLowerCase().includes(lowered)))
          .slice(0, 20)
      : [];
    const label = await categoryLabel();
    const list = (rows: MergePatron[]) => (
      <ul class="hits">
        {rows.map((p) => (
          <li>
            <a href={`/staff/patrons/${self.id}/merge/${p.id}`}>{displayName(p)}</a> <span class="call">{p.card_number} · {label(p.category)}</span> {p.email ? <span class="muted">{p.email}</span> : null}
          </li>
        ))}
      </ul>
    );
    return c.html(
      <Layout title="Merge borrowers" {...staffShell(c, "/staff/patrons")}>
        <h1>Merge {displayName(self)} with…</h1>
        <p class="call">{self.card_number} · {label(self.category)}</p>
        {likely.length > 0 ? (<><p class="label">Likely duplicates</p>{list(likely)}</>) : null}
        <form class="search" action={`/staff/patrons/${self.id}/merge`} method="get" role="search">
          <label class="visually-hidden" for="merge-q">Find the other borrower</label>
          <input id="merge-q" type="search" name="q" value={query} placeholder="Name, card number, or email" />
          <button class="btn primary" type="submit">Search</button>
        </form>
        {query ? (matches.length > 0 ? list(matches) : <p class="empty">No other borrowers matched.</p>) : null}
        <p><a class="btn secondary" href={`/staff/patrons/${self.id}`}>Back to borrower</a></p>
      </Layout>,
    );
  });

  app.get("/staff/patrons/:id{[0-9]+}/merge/:other{[0-9]+}", async (c) => {
    const found = await pair(c);
    if (found instanceof Response) return found;
    const { a, b } = found;
    const choices = choicesFromForm(c.req.query(), defaultMergeChoices(a, b));
    const label = await categoryLabel();
    const [actA, actB] = [await activity(a.id), await activity(b.id)];
    const activityText = (x: Activity) =>
      `${x.onLoan} on loan · ${x.history} returned · ${x.holds} holds · ${x.google ? "Google sign-in linked" : "no Google sign-in"}`;
    return c.html(
      <Layout title="Merge borrowers" {...staffShell(c, "/staff/patrons")}>
        <h1>Merge borrowers</h1>
        <p class="muted">Choose which details to keep. The record whose card number you keep stays; everything from the other one (loans, borrowing history, holds, notices, Google sign-in) moves onto it, and the other record is retired. Staff notes and restrictions from both are kept.</p>
        <form class="stack" method="get" action={`/staff/patrons/${a.id}/merge/${b.id}/confirm`}>
          <table class="merge-table">
            <thead>
              <tr>
                <th></th>
                <th><a href={`/staff/patrons/${a.id}`}>{displayName(a)}</a></th>
                <th><a href={`/staff/patrons/${b.id}`}>{displayName(b)}</a></th>
              </tr>
            </thead>
            <tbody>
              {MERGE_FIELDS.map((field) => (
                <tr>
                  <th scope="row">{FIELD_LABELS[field]}</th>
                  {(["a", "b"] as const).map((s) => {
                    const p = s === "a" ? a : b;
                    return (
                      <td>
                        <label class="merge-choice">
                          <input type="radio" name={field} value={s} checked={choices[field] === s} />
                          {field === "photo" && p.photo_key ? <img class="portrait" src={`/staff/patrons/${p.id}/photo`} alt="" /> : null}
                          <span class={field === "card" ? "call" : undefined}>{fieldValue(p, field, label)}</span>
                        </label>
                      </td>
                    );
                  })}
                </tr>
              ))}
              <tr>
                <th scope="row">Activity</th>
                <td class="muted">{activityText(actA)}</td>
                <td class="muted">{activityText(actB)}</td>
              </tr>
            </tbody>
          </table>
          <p class="action-row">
            <button class="btn primary" type="submit">Review merge</button>
            <a class="btn secondary" href={`/staff/patrons/${a.id}`}>Cancel</a>
          </p>
        </form>
      </Layout>,
    );
  });

  app.get("/staff/patrons/:id{[0-9]+}/merge/:other{[0-9]+}/confirm", async (c) => {
    const found = await pair(c);
    if (found instanceof Response) return found;
    const { a, b } = found;
    const choices = choicesFromForm(c.req.query(), defaultMergeChoices(a, b));
    const plan = planMerge(a, b, choices, now().toISOString().slice(0, 10));
    const keep = plan.keepId === a.id ? a : b;
    const drop = keep === a ? b : a;
    const moving = await activity(drop.id);
    const label = await categoryLabel();
    const query = new URLSearchParams(choices).toString();
    return c.html(
      <Layout title="Confirm merge" {...staffShell(c, "/staff/patrons")}>
        <h1>Confirm merge</h1>
        <p class="banner">
          {displayName(drop)} (card {drop.card_number}) will be merged into card {keep.card_number} and retired. This cannot be undone.
        </p>
        <p class="label">The merged borrower</p>
        <table>
          <tbody>
            <tr><th scope="row">Card number</th><td class="call">{keep.card_number}</td></tr>
            <tr><th scope="row">Name</th><td>{displayName(plan.fields)}</td></tr>
            <tr><th scope="row">Category</th><td>{label(plan.fields.category)}</td></tr>
            <tr><th scope="row">Email</th><td>{plan.fields.email || "—"}</td></tr>
            <tr><th scope="row">Phone</th><td>{plan.fields.phone || "—"}</td></tr>
            <tr><th scope="row">Expiry</th><td>{plan.fields.expiry || "—"}</td></tr>
            <tr><th scope="row">Photo</th><td>{plan.photoFrom != null ? <img class="portrait" src={`/staff/patrons/${plan.photoFrom}/photo`} alt="" /> : "—"}</td></tr>
            <tr><th scope="row">Staff note</th><td style="white-space:pre-line">{plan.fields.staff_note}</td></tr>
            {plan.fields.restricted_until || plan.fields.restriction_note ? (
              <tr><th scope="row">Restriction</th><td>{[plan.fields.restriction_note, plan.fields.restricted_until ? `until ${plan.fields.restricted_until}` : ""].filter(Boolean).join(" ")}</td></tr>
            ) : null}
          </tbody>
        </table>
        <p class="label">Moving from card {drop.card_number}</p>
        <p>
          {moving.onLoan} on loan, {moving.history} returned loans, {moving.holds} holds, {moving.notices} notices
          {moving.google ? ", and its Google sign-in" : ""}.
        </p>
        <form class="stack" method="post" action={`/staff/patrons/${a.id}/merge/${b.id}`}>
          {csrfField(c.get("csrf"))}
          {MERGE_FIELDS.map((field) => <input type="hidden" name={field} value={choices[field]} />)}
          <p class="action-row">
            <button class="btn danger" type="submit">Merge borrowers</button>
            <a class="btn secondary" href={`/staff/patrons/${a.id}/merge/${b.id}?${query}`}>Back</a>
          </p>
        </form>
      </Layout>,
    );
  });

  app.post("/staff/patrons/:id{[0-9]+}/merge/:other{[0-9]+}", async (c) => {
    const found = await pair(c);
    if (found instanceof Response) return found;
    const { a, b } = found;
    const choices: MergeChoices = choicesFromForm(c.get("form"), defaultMergeChoices(a, b));
    const at = now().toISOString();
    const plan = planMerge(a, b, choices, at.slice(0, 10));
    await db.batch(mergeStatements(plan, { at, actor: c.get("email"), keepCard: (plan.keepId === a.id ? a : b).card_number, dropCard: (plan.keepId === a.id ? b : a).card_number }));
    await movePhoto(plan);
    return flashRedirect(c, `/staff/patrons/${plan.keepId}`, "Borrowers merged.");
  });

  async function movePhoto(plan: MergeResult): Promise<void> {
    const bucket = options.bucket;
    if (!bucket) return;
    const dropKey = patronPhotoKey(plan.dropId);
    try {
      if (plan.photoFrom === plan.dropId) {
        const object = await bucket.get(dropKey);
        if (object) {
          await bucket.put(patronPhotoKey(plan.keepId), await object.arrayBuffer(), { httpMetadata: { contentType: object.httpMetadata?.contentType ?? "image/jpeg" } });
        } else {
          await db.run("update patrons set photo_key = null where id = ?", [plan.keepId]);
        }
      }
      await bucket.delete(dropKey);
    } catch {
      // The merge stands even if the photo could not be copied.
    }
  }
}

/** One batch, so the merge happens completely or not at all (D1 has no interactive transactions). */
export function mergeStatements(
  plan: MergeResult,
  meta: { at: string; actor: string; keepCard: string; dropCard: string },
): Statement[] {
  const { keepId, dropId, fields } = plan;
  const move = (table: string): Statement => ({ sql: `update ${table} set patron_id = ? where patron_id = ?`, params: [keepId, dropId] });
  return [
    // Retire the other record first: its email must be gone before sign-in looks borrowers up by email.
    {
      sql: `update patrons set surname = '', first_name = '', preferred_name = '', email = '', phone = '', staff_note = '',
              restriction_note = '', restricted_until = null, photo_key = null, phone_circ_enabled = 0, notices_enabled = 0,
              koha_borrowernumber = ?, status = 'merged', anonymised_at = ?, merged_into = ? where id = ?`,
      params: [plan.dropKohaBorrowernumber, meta.at, keepId, dropId],
    },
    {
      sql: `update patrons set surname = ?, first_name = ?, preferred_name = ?, category = ?, email = ?, phone = ?, expiry = ?,
              staff_note = ?, restriction_note = ?, restricted_until = ?, phone_circ_enabled = ?, notices_enabled = ?, status = ?,
              extra = ?, koha_borrowernumber = ?, photo_key = ? where id = ?`,
      params: [
        fields.surname, fields.first_name, fields.preferred_name, fields.category, fields.email, fields.phone, fields.expiry,
        fields.staff_note, fields.restriction_note, fields.restricted_until, fields.phone_circ_enabled, fields.notices_enabled,
        fields.status, fields.extra, fields.koha_borrowernumber, plan.photoFrom != null ? patronPhotoKey(keepId) : null, keepId,
      ],
    },
    move("loans"),
    move("holds"),
    move("notices"),
    move("patron_identities"),
    move("push_subscriptions"),
    move("sessions"),
    move("audit_log"),
    // Records merged earlier into the retired one now point at the survivor.
    { sql: "update patrons set merged_into = ? where merged_into = ?", params: [keepId, dropId] },
    {
      sql: "insert into audit_log (at, actor_type, actor_id, action, patron_id, details) values (?, 'staff', ?, 'patron-merge', ?, ?)",
      params: [meta.at, meta.actor, keepId, JSON.stringify({ mergedId: dropId, mergedCard: meta.dropCard, keptCard: meta.keepCard })],
    },
  ];
}
