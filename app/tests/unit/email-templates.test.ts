import { describe, expect, it } from "vitest";
import { fillSubject, fillTemplate, renderEmailBody, TEMPLATES, templateProblems } from "../../src/domain/email-templates.ts";
import { signInMessage } from "../../src/services/mail.ts";

describe("NOTE-8 email templates", () => {
  it("lists every email the library sends", () => {
    expect(TEMPLATES.map((template) => template.kind).sort()).toEqual(["digest", "hold_ready", "sign_in"]);
  });

  it("fills placeholders, drops lines whose placeholders are all empty, and keeps one blank line", () => {
    const text = fillTemplate("Hello {{name}}\n\n{{address}}\n\n\nBye {{ name }}", { name: "Ada", address: "" });
    expect(text).toBe("Hello Ada\n\nBye Ada");
    expect(fillSubject("Ready  at\n{{library.name}}", { "library.name": "Example Library" })).toBe("Ready at Example Library");
  });

  it("refuses a sign-in template without the link, or an empty subject", () => {
    expect(templateProblems("sign_in", "Sign in", "No link here")).toEqual(["The message must keep {{link}}."]);
    expect(templateProblems("hold_ready", " ", "{{item.title}}")).toEqual(["The subject is empty."]);
    expect(templateProblems("hold_ready", "S", "Body")).toEqual(["The message must keep {{item.title}}."]);
    expect(templateProblems("digest", "S", "Body")).toEqual([]);
  });

  it("builds the sign-in email from a template, and always includes the link", () => {
    const input = { to: "a@example.org.nz", link: "https://example.org.nz/auth/link/abc", libraryName: "Example Library", minutes: 30 };
    const edited = signInMessage(input, { subject: "Your {{library.name}} link", body: "Tap below ({{minutes}} min):\n\n{{link}}" });
    expect(edited.subject).toBe("Your Example Library link");
    expect(edited.text).toBe("Tap below (30 min):\n\nhttps://example.org.nz/auth/link/abc");
    expect(edited.html).toContain('href="https://example.org.nz/auth/link/abc"');
    const lost = signInMessage(input, { subject: "S", body: "Hello" });
    expect(lost.text).toContain(input.link);
    expect(signInMessage(input).text).toContain("expires in 30 minutes");
  });

  it("renders allowed formatting as HTML, shows anything else as text, and keeps a plain-text part", () => {
    const { text, html } = renderEmailBody(
      'Kia ora,\n\n<em>Body</em> & <strong>soul</strong><br>next\n<script>x()</script> <a href="https://example.org.nz/a">our site</a> <a href="javascript:x()">bad</a>',
    );
    expect(html).toContain("<p>Kia ora,</p>");
    expect(html).toContain("<em>Body</em> &amp; <strong>soul</strong><br>next<br>&lt;script&gt;x()&lt;/script&gt;");
    expect(html).toContain('<a href="https://example.org.nz/a">our site</a>');
    expect(html).toContain('&lt;a href="javascript:x()"&gt;bad</a>');
    expect(text).toBe('Kia ora,\n\nBody & soul\nnext\n<script>x()</script> our site (https://example.org.nz/a) <a href="javascript:x()">bad</a>');
  });

  it("turns the sign-in link paragraph into a button", () => {
    const { html } = renderEmailBody("Use this:\n\nhttps://example.org.nz/auth/link/abc", { button: { url: "https://example.org.nz/auth/link/abc", label: "Sign in" } });
    expect(html).toMatch(/<a href="https:\/\/example\.org\.nz\/auth\/link\/abc" style="[^"]+">Sign in<\/a>/);
  });
});
