import { fillSubject, fillTemplate, renderEmailBody, templateDefinition } from "../domain/email-templates.ts";
import type { SendResult } from "../jobs/notices.ts";

export type MailMessage = { to: string; subject: string; text: string; html?: string; replyTo?: string };

/** Sends one message. Never throws: failures come back as { ok: false, error }. */
export type Mailer = (message: MailMessage) => Promise<SendResult>;

/** The subset of Cloudflare's `send_email` binding (Email Sending) that the app uses. */
export type SendEmailBinding = {
  send(message: {
    from: string | { email: string; name: string };
    to: string;
    subject: string;
    text: string;
    html?: string;
    replyTo?: string;
  }): Promise<{ messageId: string }>;
};

/** Mailer backed by a Cloudflare Email Sending binding. `fromName` is read at send time so it follows settings. */
export function cloudflareMailer(binding: SendEmailBinding, fromAddress: string, fromName: () => string): Mailer {
  return async (message) => {
    try {
      await binding.send({
        from: { email: fromAddress, name: fromName() },
        to: message.to,
        subject: message.subject,
        text: message.text,
        ...(message.html ? { html: message.html } : {}),
        ...(message.replyTo ? { replyTo: message.replyTo } : {}),
      });
      return { ok: true };
    } catch (error) {
      const code = (error as { code?: string }).code;
      const text = error instanceof Error ? error.message : String(error);
      return { ok: false, error: code ? `${code}: ${text}` : text };
    }
  };
}

/**
 * The one-time sign-in email, from the sign_in template (NOTE-8). Plain text first; the HTML part is the
 * same words in paragraphs, with the link shown as a button.
 */
export function signInMessage(
  input: { to: string; link: string; libraryName: string; minutes: number; replyTo?: string },
  template?: { subject: string; body: string },
): MailMessage {
  const chosen = template ?? templateDefinition("sign_in")!;
  // The link must always reach the borrower, even if a stored template lost it.
  const bodyTemplate = chosen.body.includes("{{link}}") ? chosen.body : `${chosen.body}\n\n{{link}}`;
  const values = { link: input.link, minutes: String(input.minutes), "library.name": input.libraryName };
  const subject = fillSubject(chosen.subject, values);
  const { text, html } = renderEmailBody(fillTemplate(bodyTemplate, values), { button: { url: input.link, label: "Sign in" } });
  return { to: input.to, subject, text, html, replyTo: input.replyTo };
}
