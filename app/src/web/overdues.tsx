import { formatDate } from "../domain/clock.ts";
import { type OverdueBorrower, type OverduesReportData, overdueLabel } from "../domain/overdues.ts";
import { displayTitle } from "../domain/text.ts";
import { csrfField, Layout } from "./layout.tsx";

export type StaffOverduesPageProps = {
  data: OverduesReportData;
  branches: { code: string; label: string }[];
  selectedBranch: string;
  timeZone: string;
  now: Date;
  shell: Record<string, unknown> & { csrf: string };
};

function Contact(props: { borrower: OverdueBorrower }) {
  const { patronEmail, patronPhone } = props.borrower;
  if (!patronEmail && !patronPhone) return <span class="muted">No contact details</span>;
  return (
    <>
      {patronEmail ? <a href={`mailto:${patronEmail}`}>{patronEmail}</a> : null}
      {patronEmail && patronPhone ? <br /> : null}
      {patronPhone ? <a href={`tel:${patronPhone.replace(/[^0-9+]/g, "")}`}>{patronPhone}</a> : null}
    </>
  );
}

export function StaffOverduesPage(props: StaffOverduesPageProps) {
  const { data, branches, selectedBranch, timeZone, now, shell } = props;
  const branchLabel = new Map(branches.map((b) => [b.code, b.label]));
  const csvUrl = `/staff/reports/overdues?format=csv${selectedBranch ? `&branch=${encodeURIComponent(selectedBranch)}` : ""}`;
  const back = `/staff/reports/overdues${selectedBranch ? `?branch=${encodeURIComponent(selectedBranch)}` : ""}`;
  return (
    <Layout title="Overdues" {...shell}>
      <h1>Overdues</h1>
      <p class="muted">
        {data.itemCount} {data.itemCount === 1 ? "item" : "items"} overdue · {data.borrowerCount}{" "}
        {data.borrowerCount === 1 ? "borrower" : "borrowers"}
        {data.waitingCount > 0 ? <> · {data.waitingCount} wanted by someone else</> : null}
      </p>

      <div class="section-toolbar">
        <form class="inline-form" method="get" action="/staff/reports/overdues">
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

      {data.itemCount === 0 ? (
        <p class="empty">Nothing is overdue.</p>
      ) : (
        data.bands.map((band) => (
          <section class="stack" id={`overdue-${band.key}`}>
            <p class="label">
              {band.label} ({band.borrowers.reduce((n, b) => n + b.loans.length, 0)})
            </p>
            {band.borrowers.length === 0 ? (
              <p class="empty">None.</p>
            ) : (
              <>
                <p class="muted">{band.hint}</p>
                <table>
                  <thead>
                    <tr>
                      <th>Borrower</th>
                      <th>Contact</th>
                      <th>Overdue</th>
                      <th>Title</th>
                      <th>Call number</th>
                      <th>Barcode</th>
                      {band.key === "year" ? <th>Action</th> : null}
                    </tr>
                  </thead>
                  <tbody>
                    {band.borrowers.map((borrower) =>
                      borrower.loans.map((loan, index) => (
                        <tr>
                          {index === 0 ? (
                            <>
                              <td rowspan={borrower.loans.length}>
                                {borrower.patronId == null ? (
                                  <span class="muted">No borrower recorded</span>
                                ) : (
                                  <>
                                    <a href={`/staff/patrons/${borrower.patronId}`}>{borrower.patronName}</a>
                                    <br />
                                    <span class="call muted">{borrower.patronCard}</span>
                                  </>
                                )}
                                {borrower.lastNoticeAt ? (
                                  <div class="muted">
                                    Last notice{" "}
                                    <time datetime={borrower.lastNoticeAt.slice(0, 10)}>{formatDate(borrower.lastNoticeAt, timeZone, now)}</time>
                                  </div>
                                ) : null}
                              </td>
                              <td rowspan={borrower.loans.length}>
                                <Contact borrower={borrower} />
                              </td>
                            </>
                          ) : null}
                          <td>
                            <strong>{overdueLabel(loan.daysOverdue)}</strong>
                            <div class="muted">
                              Due <time datetime={loan.dueAt.slice(0, 10)}>{formatDate(loan.dueAt, timeZone, now)}</time>
                            </div>
                          </td>
                          <td>
                            <cite class="work">
                              <a href={`/staff/records/${loan.recordId}`}>{displayTitle(loan.title)}</a>
                            </cite>
                            {loan.author ? <div class="muted">{loan.author}</div> : null}
                            {loan.waiting > 0 ? (
                              <div>
                                <a href="/staff/reports/holds">{loan.waiting} waiting</a>
                              </div>
                            ) : null}
                          </td>
                          <td class="call">
                            {loan.callNumber || "—"}
                            {loan.branch && branches.length > 1 ? <div class="muted">{branchLabel.get(loan.branch) ?? loan.branch}</div> : null}
                          </td>
                          <td class="call">{loan.barcode || "—"}</td>
                          {band.key === "year" ? (
                          <td>
                            <form method="post" action="/staff/items/lost">
                              {csrfField(shell.csrf)}
                              <input type="hidden" name="barcode" value={loan.barcode} />
                              <input type="hidden" name="lost" value="1" />
                              <input type="hidden" name="back" value={back} />
                              <button class="btn secondary" type="submit">Mark lost</button>
                            </form>
                          </td>
                          ) : null}
                        </tr>
                      )),
                    )}
                  </tbody>
                </table>
              </>
            )}
          </section>
        ))
      )}
    </Layout>
  );
}
