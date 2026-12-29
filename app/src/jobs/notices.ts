import { fillSubject, fillTemplate, renderEmailBody } from "../domain/email-templates.ts";
import { noticeForLoan, noticesAllowed, parseNoticeDays } from "../domain/notices.ts";
import { displayAuthor } from "../domain/text.ts";
import type { Database } from "../db/database.ts";
import { loadTemplate, setting } from "../db/queries.ts";

export type SendResult = { ok: boolean; error?: string };

export async function runNotices(
  db: Database,
  now: Date,
  send: (message: { to: string; subject: string; text: string; html?: string }) => Promise<SendResult>,
  sendPush?: (message: { endpoint: string; keys: string; text: string }) => Promise<SendResult>,
): Promise<{ sent: number; failed: number; skipped?: "disabled" }> {
  // Off until staff turn it on (Settings → Notices), so a staging copy of real borrowers is never emailed by accident.
  // While it is off, borrowers switched on one at a time (NOTE-7) still get theirs.
  const libraryWide = (await setting(db, "notices_enabled")) === "1";
  const byPatron = new Map([...(await noticeGroups(db, now))].filter(([, group]) => noticesAllowed(libraryWide, group.noticesEnabled)));
  if (!libraryWide && byPatron.size === 0) return { sent: 0, failed: 0, skipped: "disabled" };
  let sent = 0;
  let failed = 0;
  for (const [patronId, group] of byPatron) {
    const message = digestMessage(await loadTemplate(db, "digest"), group);
    const body = message.text;
    const result = await send({ to: group.email, subject: message.subject, text: message.text, html: message.html });
    await db.run(
      "insert into notices (patron_id, kind, body, sent_at, status, error) values (?, 'digest', ?, ?, ?, ?)",
      [patronId, body, now.toISOString(), result.ok ? "sent" : "failed", result.error ?? ""],
    );
    if (result.ok) sent += 1;
    else failed += 1;
    if (sendPush) {
      const devices = await db.all<{ endpoint: string; keys: string }>(
        "select endpoint, keys from push_subscriptions where patron_id = ?",
        [patronId],
      );
      for (const device of devices) await sendPush({ endpoint: device.endpoint, keys: device.keys, text: body });
    }
  }
  return { sent, failed };
}

export async function previewNotices(db: Database, now: Date): Promise<{ to: string; subject: string; text: string }[]> {
  const byPatron = await noticeGroups(db, now);
  const messages = [];
  for (const group of byPatron.values()) {
    const template = await loadTemplate(db, "digest");
    const message = digestMessage(template, group);
    messages.push({ to: group.email, subject: message.subject, text: message.text });
  }
  return messages;
}

async function noticeGroups(db: Database, now: Date) {
  const zone = (await setting(db, "timezone")) ?? "UTC";
  // A setting that can't be read sends nothing of that kind, and never stops the rest of the morning's work.
  const dueSoonDays = parseNoticeDays((await setting(db, "due_soon_days")) ?? "3")?.[0] ?? null;
  const overdueDays = parseNoticeDays((await setting(db, "overdue_days")) ?? "1,14,28") ?? [];
  const loans = await db.all<{
    patron_id: number;
    email: string;
    first_name: string;
    notices_enabled: number;
    title: string;
    author: string;
    due_at: string;
  }>(
    `select l.patron_id, p.email, p.first_name, p.notices_enabled, r.title, r.author, l.due_at
     from loans l
     join patrons p on p.id = l.patron_id
     join items i on i.id = l.item_id
     join records r on r.id = i.record_id
     where l.returned_at is null and p.email != ''`,
  );
  const byPatron = new Map<number, { email: string; firstName: string; noticesEnabled: number; items: { title: string; author: string; kind: string }[] }>();
  for (const loan of loans) {
    const kind = noticeForLoan(loan.due_at, now, zone, dueSoonDays, overdueDays);
    if (!kind) continue;
    const group = byPatron.get(loan.patron_id) ?? { email: loan.email, firstName: loan.first_name, noticesEnabled: loan.notices_enabled, items: [] };
    group.items.push({ title: loan.title, author: loan.author ?? "", kind });
    byPatron.set(loan.patron_id, group);
  }
  return byPatron;
}

/** NOTE-8: the morning email for one borrower, from the digest template, with HTML and plain-text parts. */
function digestMessage(
  template: { subject: string; body: string },
  group: { firstName: string; items: { title: string; author: string }[] },
): { subject: string; text: string; html: string } {
  const values = { "patron.first_name": group.firstName };
  const items = group.items.map((item) => ({ "item.title": item.title, "item.author": displayAuthor(item.author) }));
  const source = fillTemplate(template.body, values, items);
  return { subject: fillSubject(template.subject, values), ...renderEmailBody(source) };
}
