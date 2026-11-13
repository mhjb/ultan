import type { Child } from "hono/jsx";
import { libraryName, libraryShortName } from "../lib/brand.ts";
import { appVersionLabel } from "../lib/version.ts";
import { StaffPane } from "./staff-nav.tsx";

export function Layout(props: {
  title: string;
  csrf?: string;
  staff?: boolean;
  kiosk?: boolean;
  app?: boolean;
  htmx?: boolean;
  kicker?: string;
  path?: string;
  isAdmin?: boolean;
  signedInName?: string;
  staffEmail?: string;
  flash?: string;
  head?: Child;
  noindex?: boolean;
  /** Public catalogue/account: show Staff nav when the session has a staff role. */
  showStaff?: boolean;
  children: Child;
}) {
  const name = libraryName();
  const shortName = libraryShortName();
  const dense = props.app || props.staff;
  const loadHtmx = Boolean(props.staff || props.app || props.htmx);
  const privateSurface = Boolean(props.staff || props.app || props.kiosk || props.noindex);
  const kicker =
    props.kicker ??
    (props.kiosk ? "Kiosk" : props.staff ? "Staff" : props.app ? "My account" : "Catalogue");
  return (
    <html lang="en-NZ">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>{props.title ? `${props.title} — ${shortName}` : name}</title>
        <link rel="icon" href="/favicon.svg" type="image/svg+xml" />
        <link rel="apple-touch-icon" href="/favicon.svg" />
        <link rel="preload" href="/fonts/ibm-plex-sans-latin-400.woff2" as="font" type="font/woff2" crossorigin="anonymous" />
        <link rel="stylesheet" href="/site.css" />
        <link rel="manifest" href="/manifest.webmanifest" />
        {loadHtmx ? (
          <meta
            name="htmx-config"
            content='{"responseHandling":[{"code":"204","swap":false},{"code":"[23]..","swap":true},{"code":"422","swap":true},{"code":"[45]..","swap":false,"error":true}]}'
          />
        ) : null}
        {privateSurface ? <meta name="robots" content="noindex,nofollow" /> : null}
        {props.head}
        {loadHtmx ? <script src="/vendor/htmx.min.js"></script> : null}
      </head>
      <body
        class={[dense ? "app" : "", props.kiosk ? "kiosk-body" : ""].filter(Boolean).join(" ") || undefined}
        hx-headers={props.csrf ? JSON.stringify({ "x-csrf-token": props.csrf }) : undefined}
      >
        <a class="skip-link" href="#main">Skip to content</a>
        <header class="band">
          <div class="wrap">
            <div class="brand-block">
              <p class="kicker">{kicker}</p>
              <a class="brand" href={props.kiosk ? "/kiosk" : props.staff ? "/staff" : "/"}>
                {name}
              </a>
            </div>
            {props.kiosk ? null : (
              <nav class="nav" aria-label="Site">
                {props.staff ? (
                  <>
                    <a href="/staff">Staff</a>
                    <a href="/">Catalogue</a>
                    {props.staffEmail ? <span class="muted">{props.staffEmail}</span> : null}
                    {props.csrf ? (
                      <form method="post" action="/auth/sign-out">
                        {csrfField(props.csrf)}
                        <button class="linkish" type="submit">Sign out</button>
                      </form>
                    ) : null}
                  </>
                ) : (
                  <>
                    <a href="/">Search</a>
                    <a href="/account">My account</a>
                    {props.showStaff ? <a href="/staff">Staff</a> : null}
                    {props.signedInName ? (
                      <>
                        <span>{props.signedInName}</span>
                        {props.csrf ? (
                          <form method="post" action="/auth/sign-out">
                            {csrfField(props.csrf)}
                            <button class="linkish" type="submit">Sign out</button>
                          </form>
                        ) : null}
                      </>
                    ) : (
                      <a href="/auth">Sign in</a>
                    )}
                  </>
                )}
              </nav>
            )}
          </div>
        </header>
        {props.staff ? (
          <div class="staff-shell" id="staff-shell">
            <button
              type="button"
              class="btn secondary menu-toggle"
              aria-controls="staff-pane"
              aria-expanded="false"
              data-menu-toggle="1"
            >
              Menu
            </button>
            <div id="staff-pane">
              <StaffPane path={props.path} isAdmin={props.isAdmin !== false} />
            </div>
            <div class="staff-content">
              <main class="wrap" id="main">
                {props.flash ? <p class="banner good" role="status">{props.flash}</p> : null}
                {props.children}
              </main>
            </div>
            <script src="/staff-shell.js" />
          </div>
        ) : (
          <main class={props.kiosk ? "wrap kiosk" : "wrap"} id="main">
            {props.flash ? <p class="banner good" role="status">{props.flash}</p> : null}
            {props.children}
          </main>
        )}
        <footer class="site-foot">
          <div class="wrap">
            <p class="version">{appVersionLabel()}</p>
          </div>
        </footer>
      </body>
    </html>
  );
}

export function csrfField(token: string) {
  return <input type="hidden" name="csrf" value={token} />;
}

export function ErrorPage(props: {
  title: string;
  message: string;
  status?: number;
  staff?: boolean;
  action?: { href: string; label: string };
  csrf?: string;
}) {
  return (
    <Layout title={props.title} staff={props.staff} csrf={props.csrf}>
      <h1>{props.title}</h1>
      <p class="banner">{props.message}</p>
      {props.action ? (
        <p>
          <a class="btn primary" href={props.action.href}>{props.action.label}</a>
        </p>
      ) : (
        <p>
          <a href={props.staff ? "/staff" : "/"}>Back</a>
        </p>
      )}
    </Layout>
  );
}
