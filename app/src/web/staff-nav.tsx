/** UX-30: persistent staff side pane. */

export type StaffNavProps = {
  path?: string;
  isAdmin?: boolean;
};

const desk = [
  { href: "/staff/checkout", label: "Check out" },
  { href: "/staff/checkin", label: "Check in" },
  { href: "/staff/reports/holds", label: "Holds" },
  { href: "/staff/patrons", label: "Borrowers" },
  { href: "/staff/patrons?status=pending", label: "Registrations to approve" },
];

const catalogue = [
  { href: "/staff/records/new", label: "Add a record" },
  { href: "/staff/call-numbers", label: "Needs a call number" },
  { href: "/staff/covers", label: "Needs a cover" },
  { href: "/staff/authorities", label: "Authorities" },
  { href: "/staff/cleanup", label: "Clean-up" },
  { href: "/staff/topics", label: "Topics" },
  { href: "/staff/lists", label: "Lists" },
  { href: "/staff/labels", label: "Labels" },
  { href: "/staff/stocktake", label: "Stocktake" },
  { href: "/staff/changes", label: "Catalogue changes" },
];

const reports = [
  { href: "/staff/reports/loans", label: "Current loans" },
  { href: "/staff/reports/overdues", label: "Overdues" },
  { href: "/staff/items/away", label: "Items away from home" },
  { href: "/staff/items/lost", label: "Lost and found" },
  { href: "/staff/reports", label: "Reports" },
  { href: "/staff/analytics", label: "Analytics" },
  { href: "/staff/audit", label: "Audit log" },
];

const setup = [
  { href: "/staff/rules", label: "Loan rules" },
  { href: "/staff/calendar", label: "Closed days" },
  { href: "/staff/branches", label: "Branches" },
  { href: "/staff/sources", label: "Catalogue sources" },
  { href: "/staff/settings", label: "Settings" },
  { href: "/staff/users", label: "Staff and kiosks" },
  { href: "/staff/notices/templates", label: "Email templates" },
  { href: "/staff/notices", label: "Notice preview" },
  { href: "/staff/koha", label: "Koha consumers" },
];

function current(path: string | undefined, href: string) {
  if (!path) return false;
  if (href.includes("?")) return path === href || path.startsWith(href);
  const target = href.split("?")[0]!;
  if (target === "/staff") return path === "/staff";
  if (target === "/staff/patrons" && (path.includes("status=pending") || path.startsWith("/staff/patrons?"))) {
    return path === "/staff/patrons" || /^\/staff\/patrons\/\d+/.test(path);
  }
  if (target === "/staff/patrons") {
    return path === "/staff/patrons" || /^\/staff\/patrons\/\d+/.test(path);
  }
  return path === target || path.startsWith(`${target}/`);
}

function Group(props: { title: string; open?: boolean; items: { href: string; label: string }[]; path?: string }) {
  const matches = props.items
    .map((item) => ({ item, on: current(props.path, item.href) }))
    .filter((row) => row.on);
  const best = matches.sort((a, b) => b.item.href.length - a.item.href.length)[0]?.item.href;
  return (
    <details class="fold" open={props.open ?? true}>
      <summary>{props.title}</summary>
      <nav aria-label={props.title}>
        {props.items.map((item) => (
          <a href={item.href} aria-current={item.href === best ? "page" : undefined}>
            {item.label}
          </a>
        ))}
      </nav>
    </details>
  );
}

export function StaffPane(props: StaffNavProps & { csrf?: string }) {
  const path = props.path ?? "";
  return (
    <aside class="pane staff-nav" aria-label="Staff">
      <form class="stack" action="/staff/search" method="get" role="search">
        <label class="field" for="staff-q">
          Find
          <input id="staff-q" class="short" type="search" name="q" placeholder="Barcode, card, name, ISBN" />
        </label>
        <button class="btn secondary" type="submit">Search</button>
      </form>
      <p><a href="/staff" aria-current={path === "/staff" ? "page" : undefined}>Desk home</a></p>
      <Group title="Desk" items={desk} path={path} />
      <Group title="Catalogue" items={catalogue} path={path} />
      <Group title="Reports" items={reports} path={path} />
      {props.isAdmin ? <Group title="Setup" items={setup} path={path} /> : null}
      {props.csrf ? (
        <form class="stack pane-sign-out" method="post" action="/auth/sign-out">
          <input type="hidden" name="csrf" value={props.csrf} />
          <button class="btn secondary" type="submit">Sign out</button>
        </form>
      ) : null}
    </aside>
  );
}
