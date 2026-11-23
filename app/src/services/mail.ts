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

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!);
}

/** The one-time sign-in email. Plain text first; the HTML part is the same words with a button. */
export function signInMessage(input: { to: string; link: string; libraryName: string; minutes: number; replyTo?: string }): MailMessage {
  const subject = `Sign in to ${input.libraryName}`;
  const text = [
    `Use this link to sign in to ${input.libraryName}:`,
    "",
    input.link,
    "",
    `It works once and expires in ${input.minutes} minutes.`,
    "If you didn't ask to sign in, you can ignore this email.",
  ].join("\n");
  const name = escapeHtml(input.libraryName);
  const href = escapeHtml(input.link);
  const html = `<p>Use this link to sign in to ${name}:</p>
<p><a href="${href}" style="display:inline-block;padding:10px 16px;background:#1f3a5f;color:#ffffff;text-decoration:none;border-radius:4px">Sign in</a></p>
<p style="color:#555">Or paste this address into your browser:<br>${href}</p>
<p style="color:#555">It works once and expires in ${input.minutes} minutes. If you didn't ask to sign in, you can ignore this email.</p>`;
  return { to: input.to, subject, text, html, replyTo: input.replyTo };
}
