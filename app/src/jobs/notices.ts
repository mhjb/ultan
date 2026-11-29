import { noticeForLoan, noticesAllowed, renderNotice } from "../domain/notices.ts";
import type { Database } from "../db/database.ts";
import { setting } from "../db/queries.ts";

export type SendResult = { ok: boolean; error?: string };

export async function runNotices(
  db: Database,
  now: Date,
  send: (message: { to: string; subject: string; text: string }) => Promise<SendResult>,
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
    const template = await db.get<{ subject: string; body: string }>(
      "select subject, body from notice_templates where kind = 'digest'",
    );
    const body = renderNotice(template?.body ?? "{{patron.first_name}}\n{{#items}}{{item.title}}\n{{/items}}", {
      first_name: group.firstName,
    }, group.items.map((item) => ({ title: item.title })));
    const result = await send({ to: group.email, subject: template?.subject ?? "Library notice", text: body });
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
    const template = await db.get<{ subject: string; body: string }>(
      "select subject, body from notice_templates where kind = 'digest'",
    );
    messages.push({
      to: group.email,
      subject: template?.subject ?? "Library notice",
      text: renderNotice(template?.body ?? "{{patron.first_name}}\n{{#items}}{{item.title}}\n{{/items}}", {
        first_name: group.firstName,
      }, group.items.map((item) => ({ title: item.title }))),
    });
  }
  return messages;
}

async function noticeGroups(db: Database, now: Date) {
  const zone = (await setting(db, "timezone")) ?? "UTC";
  const dueSoonDays = Number((await setting(db, "due_soon_days")) ?? "3");
  const overdueDays = JSON.parse((await setting(db, "overdue_days")) ?? "[1,14,28]") as number[];
  const loans = await db.all<{
    patron_id: number;
    email: string;
    first_name: string;
    notices_enabled: number;
    title: string;
    due_at: string;
  }>(
    `select l.patron_id, p.email, p.first_name, p.notices_enabled, r.title, l.due_at
     from loans l
     join patrons p on p.id = l.patron_id
     join items i on i.id = l.item_id
     join records r on r.id = i.record_id
     where l.returned_at is null and p.email != ''`,
  );
  const byPatron = new Map<number, { email: string; firstName: string; noticesEnabled: number; items: { title: string; kind: string }[] }>();
  for (const loan of loans) {
    const kind = noticeForLoan(loan.due_at, now, zone, dueSoonDays, overdueDays);
    if (!kind) continue;
    const group = byPatron.get(loan.patron_id) ?? { email: loan.email, firstName: loan.first_name, noticesEnabled: loan.notices_enabled, items: [] };
    group.items.push({ title: loan.title, kind });
    byPatron.set(loan.patron_id, group);
  }
  return byPatron;
}
