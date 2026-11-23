import type { Database } from "../db/database.ts";
import type { OverdueLoan } from "../domain/overdues.ts";

/** Open loans past their due date, with the borrower, the copy, queued holds and the last notice sent. */
export async function staffOverdues(db: Database, now: Date, options?: { branch?: string }): Promise<OverdueLoan[]> {
  const branchFilter = options?.branch ? " and i.current_branch = ?" : "";
  const rows = await db.all<{
    loan_id: number;
    due_at: string;
    checked_out_at: string;
    renewals: number | null;
    barcode: string;
    call_number: string | null;
    branch: string | null;
    record_id: number;
    title: string;
    author: string;
    patron_id: number | null;
    first_name: string | null;
    preferred_name: string | null;
    surname: string | null;
    card_number: string | null;
    email: string | null;
    phone: string | null;
    last_notice_at: string | null;
    waiting: number;
  }>(
    `select l.id as loan_id, l.due_at, l.checked_out_at, l.renewals,
            i.barcode, i.call_number, i.current_branch as branch,
            r.id as record_id, r.title, r.author,
            p.id as patron_id, p.first_name, p.preferred_name, p.surname, p.card_number, p.email, p.phone,
            (select max(n.sent_at) from notices n where n.patron_id = p.id and n.status = 'sent') as last_notice_at,
            (select count(*) from holds h where h.record_id = r.id and h.status = 'queued') as waiting
     from loans l
     join items i on i.id = l.item_id
     join records r on r.id = i.record_id
     left join patrons p on p.id = l.patron_id
     where l.returned_at is null and l.due_at < ?${branchFilter}
     order by l.due_at`,
    options?.branch ? [now.toISOString(), options.branch] : [now.toISOString()],
  );
  return rows.map((row) => {
    const given = (row.preferred_name || row.first_name || "").trim();
    const name = [given, (row.surname ?? "").trim()].filter(Boolean).join(" ");
    return {
      loanId: row.loan_id,
      dueAt: row.due_at,
      checkedOutAt: row.checked_out_at,
      renewals: row.renewals ?? 0,
      barcode: row.barcode,
      callNumber: row.call_number ?? "",
      branch: row.branch ?? "",
      recordId: row.record_id,
      title: row.title,
      author: row.author,
      patronId: row.patron_id,
      patronName: row.patron_id == null ? "" : name || row.card_number || `Borrower ${row.patron_id}`,
      patronCard: row.card_number ?? "",
      patronEmail: row.email ?? "",
      patronPhone: row.phone ?? "",
      lastNoticeAt: row.last_notice_at,
      waiting: row.waiting,
    };
  });
}
