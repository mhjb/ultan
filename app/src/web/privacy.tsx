import { libraryName } from "../lib/brand.ts";
import { Layout } from "./layout.tsx";

/** Public privacy notice (NZ Privacy Act 2020). Wording uses the library name and settings, never instance strings. */
export function PrivacyPage(props: { contactEmail: string; address: string; retentionYears: number | null }) {
  const name = libraryName();
  const history =
    props.retentionYears == null
      ? "We keep your borrowing history until you ask us to remove it."
      : `We remove your name from loans ${props.retentionYears} ${props.retentionYears === 1 ? "year" : "years"} after they are returned. The library keeps a record that the item was borrowed, but not who borrowed it.`;
  const contact = [
    props.contactEmail ? (
      <>
        email <a href={`mailto:${props.contactEmail}`}>{props.contactEmail}</a>
      </>
    ) : null,
    props.address ? <>visit us at {props.address}</> : null,
  ].filter(Boolean);
  return (
    <Layout title="Privacy" kicker="About">
      <article>
        <h1>Privacy</h1>
        <p>
          This page explains what personal information {name} keeps, why we keep it, and how you can see, correct or remove it.
          We follow the Privacy Act 2020.
        </p>

        <h2>What we keep</h2>
        <ul>
          <li>
            <strong>Your borrower details.</strong> Your name, preferred name, email, phone, card number and borrower category.
            We also keep any notes staff add to your record, such as a restriction.
          </li>
          <li>
            <strong>What you borrow.</strong> Your current loans and reservations, and the items you have borrowed before (your borrowing history).
          </li>
          <li>
            <strong>Google sign-in, if you use it.</strong> Google tells us your email, your name, an account number so we can recognise you
            next time, and your profile picture. We keep the picture so desk staff can recognise you. We never see your Google password.
          </li>
          <li>
            <strong>Notifications, if you turn them on.</strong> The address your browser gives us for sending due-date and reservation alerts.
          </li>
          <li>
            <strong>Searches.</strong> We count the words people search for each day, so we can improve the catalogue.
            These counts are not linked to you.
          </li>
          <li>
            <strong>A cookie.</strong> One cookie keeps you signed in and protects forms. We use no advertising or tracking cookies.
          </li>
        </ul>

        <h2>Why we keep it</h2>
        <p>
          We use your information to lend you items, send reminders and reservation notices, and show you your own loans and history.
          We do not sell it, share it for marketing, or use it for anything else.
        </p>

        <h2>Who can see it</h2>
        <p>
          Library staff can see it, and so can you, under My account. The self-service kiosk does not show other borrowers' details.
        </p>

        <h2>Where it is stored</h2>
        <p>
          The catalogue runs on Cloudflare, whose servers may be outside New Zealand. Google handles sign-in if you choose it.
          Cloudflare also keeps short-lived technical logs, including IP addresses, to run and protect the service.
        </p>

        <h2>How long we keep it</h2>
        <p>
          We keep your borrower details while you borrow from us. {history} When you have nothing on loan, you can ask us to
          anonymise your record. This removes your name, contact details, photo and Google link.
        </p>

        <h2>Seeing, correcting or removing your information</h2>
        <p>
          You can ask to see the information we hold about you, ask us to correct it, or ask us to remove it.
          {contact.length ? <> To do this, ask at the desk, or {contact.map((part, index) => <>{index ? " or " : ""}{part}</>)}.</> : <> To do this, ask at the desk.</>}
        </p>
        <p>
          If you are not happy with how we handle your information, you can complain to the{" "}
          <a href="https://www.privacy.org.nz/">Office of the Privacy Commissioner</a>.
        </p>
      </article>
    </Layout>
  );
}
