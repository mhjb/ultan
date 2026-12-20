import type { Child } from "hono/jsx";
import { THEME_FONTS, themeAccent, themeCss } from "../domain/theme.ts";
import { libraryName, libraryShortName, libraryTheme } from "../lib/brand.ts";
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
  const look = libraryTheme();
  const lookCss = themeCss(look);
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
        <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
        <meta name="theme-color" content={themeAccent(look)} />
        <title>{props.title ? `${props.title} — ${shortName}` : name}</title>
        <link rel="icon" href="/favicon.svg" type="image/svg+xml" />
        <link rel="apple-touch-icon" href="/apple-touch-icon.png" />
        <link rel="preload" href={THEME_FONTS[look.bodyFont].regular} as="font" type="font/woff2" crossorigin="anonymous" />
        <link rel="stylesheet" href="/site.css" />
        {lookCss ? <style dangerouslySetInnerHTML={{ __html: lookCss }} /> : null}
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
        {props.kiosk ? null : <script src="/covers.js" defer />}
        {props.kiosk ? null : <script src="/autosubmit.js" defer />}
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
                    <a href="/">Catalogue</a>
                    <a href="/account">Account</a>
                  </>
                ) : props.signedInName || props.showStaff ? (
                  <>
                    <a href="/">Search</a>
                    {props.signedInName ? <a href="/account">Account</a> : null}
                    {props.showStaff ? <a href="/staff">Staff</a> : null}
                  </>
                ) : (
                  <>
                    <a href="/">Search</a>
                    <a href="/auth">Sign in</a>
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
              <StaffPane path={props.path} isAdmin={props.isAdmin !== false} csrf={props.csrf} />
            </div>
            <div class="staff-content">
              <main class="wrap" id="main">
                {props.flash ? <p class="banner good" role="status">{props.flash}</p> : null}
                {props.children}
              </main>
            </div>
            <nav class="staff-bottom-bar" aria-label="Staff shortcuts">
              <a href="/staff">Desk</a>
              <a href="/staff/checkout">Check out</a>
              <a href="/staff/checkin">Check in</a>
              <a href="/staff/search">Find</a>
              <button type="button" data-menu-toggle="1" aria-controls="staff-pane" aria-expanded="false">More</button>
            </nav>
            <dialog class="desk-scan-sheet" id="desk-scan-sheet" aria-label="Scan barcode">
              <div class="scan-sheet-head">
                <p class="label" style="margin:0">Scan barcode</p>
                <button type="button" class="btn secondary" data-desk-scan-close>Close</button>
              </div>
              <div class="scan-frame" id="desk-scan-frame">
                <video id="desk-camera" playsinline muted />
                <div class="scan-guide" aria-hidden="true" />
                <button type="button" class="btn primary" id="desk-scan-start">Start camera</button>
                <button type="button" class="btn secondary scan-torch" id="desk-torch" hidden>Torch</button>
              </div>
              <p id="desk-scan-status" class="muted" role="status" aria-live="polite">Point at the barcode</p>
              <input type="hidden" id="desk-scan-code" />
            </dialog>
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
            <p class="version">
              <a href="/privacy">Privacy</a> · {appVersionLabel()}
            </p>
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
