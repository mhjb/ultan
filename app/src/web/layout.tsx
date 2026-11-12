import type { Child } from "hono/jsx";
import { libraryName, libraryShortName } from "../lib/brand.ts";
import { appVersionLabel } from "../lib/version.ts";

export function Layout(props: {
  title: string;
  csrf?: string;
  staff?: boolean;
  kiosk?: boolean;
  app?: boolean;
  head?: Child;
  children: Child;
}) {
  const name = libraryName();
  const shortName = libraryShortName();
  const dense = props.app || props.staff;
  return (
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>{props.title ? `${props.title} — ${shortName}` : name}</title>
        <link rel="stylesheet" href="/site.css" />
        <link rel="manifest" href="/manifest.webmanifest" />
        {props.head}
        {props.staff ? <script src="/vendor/htmx.min.js"></script> : null}
      </head>
      <body class={dense ? "app" : undefined} hx-headers={props.csrf ? JSON.stringify({ "x-csrf-token": props.csrf }) : undefined}>
        <header class="band">
          <div class="wrap">
            <a class="brand" href={props.kiosk ? "/kiosk" : "/"}>{name}</a>
            {props.kiosk ? null : (
              <nav class="nav">
                {props.staff ? <a href="/staff">Admin</a> : <a href="/auth">Sign in</a>}
                <a href="/account">My loans</a>
              </nav>
            )}
          </div>
        </header>
        <main class={props.kiosk ? "wrap kiosk" : "wrap"}>{props.children}</main>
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
