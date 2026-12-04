import type { Env } from "../env";

export interface Mail {
  to: string;
  subject: string;
  text: string;
  html?: string;
  /** The call-to-action link (set by linkMail). Its origin decides whether the console fallback may print it. */
  link?: string;
}

export type MailChannel = "resend" | "email-binding" | "console" | "none";

export interface MailResult {
  channel: MailChannel;
  sent: boolean;
  /** Short reason when sending failed; never contains secrets. */
  error?: string;
}

export interface Mailer {
  readonly channel: MailChannel;
  send(mail: Mail): Promise<MailResult>;
}

const PRODUCT = "Ardhamaindha? by Vasista";

/** Resend's HTTP API (https://resend.com/docs/api-reference/emails/send-email). */
function resendMailer(apiKey: string, from: string): Mailer {
  return {
    channel: "resend",
    async send(mail) {
      try {
        const res = await fetch("https://api.resend.com/emails", {
          method: "POST",
          headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
          body: JSON.stringify({ from, to: [mail.to], subject: mail.subject, text: mail.text, ...(mail.html ? { html: mail.html } : {}) }),
        });
        if (!res.ok) return { channel: "resend", sent: false, error: `Resend returned ${res.status}` };
        return { channel: "resend", sent: true };
      } catch {
        return { channel: "resend", sent: false, error: "Could not reach Resend" };
      }
    },
  };
}

/** Cloudflare Email Service (send_email binding). */
function bindingMailer(binding: SendEmail, from: string): Mailer {
  return {
    channel: "email-binding",
    async send(mail) {
      try {
        await binding.send({ from, to: mail.to, subject: mail.subject, text: mail.text, ...(mail.html ? { html: mail.html } : {}) });
        return { channel: "email-binding", sent: true };
      } catch (e) {
        return { channel: "email-binding", sent: false, error: e instanceof Error ? e.message.slice(0, 200) : "Email binding failed" };
      }
    },
  };
}

/** Offline/dev fallback: print the email (including its link) to the Worker console. Local development only. */
const consoleMailer: Mailer = {
  channel: "console",
  async send(mail) {
    console.log(`[mail:console] to=${mail.to} subject="${mail.subject}"\n${mail.text}`);
    return { channel: "console", sent: true };
  },
};

/**
 * No provider outside local development: send nothing and log nothing that carries a link. Links in
 * emails are secrets (password resets, invitations), and Workers Logs are readable by more people than
 * the recipient. Invitation links are still shown to the admin in the UI.
 */
const noMailer: Mailer = {
  channel: "none",
  async send(mail) {
    console.warn(`[mail] not sent, no email provider is configured (subject="${mail.subject}")`);
    return { channel: "none", sent: false, error: "No email service is configured" };
  },
};

const LOCAL_ORIGIN = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;

/**
 * Whether emails may be printed to the console when no provider is configured. MAIL_CONSOLE "on" or
 * "off" decides; otherwise only when the link points at a localhost origin (local development).
 */
export function consoleMailAllowed(env: Env, link?: string): boolean {
  const flag = env.MAIL_CONSOLE?.trim().toLowerCase();
  if (flag === "on") return true;
  if (flag === "off") return false;
  if (!link) return false;
  try {
    return LOCAL_ORIGIN.test(new URL(link).origin);
  } catch {
    return false;
  }
}

/** Resend if RESEND_API_KEY is set, else the EMAIL binding if configured, else the console (local only), else nothing. */
export function getMailer(env: Env, link?: string): Mailer {
  const from = env.MAIL_FROM?.trim();
  if (env.RESEND_API_KEY && from) return resendMailer(env.RESEND_API_KEY, from);
  if (env.EMAIL && from) return bindingMailer(env.EMAIL, from);
  return consoleMailAllowed(env, link) ? consoleMailer : noMailer;
}

export function sendMail(env: Env, mail: Mail): Promise<MailResult> {
  return getMailer(env, mail.link).send(mail);
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** A plain email with one call-to-action link. */
export function linkMail(to: string, subject: string, intro: string, action: string, url: string, outro = ""): Mail {
  const text = [`Hello,`, "", intro, "", `${action}: ${url}`, ...(outro ? ["", outro] : []), "", `— ${PRODUCT}`].join("\n");
  const html = `<p>Hello,</p><p>${escapeHtml(intro)}</p><p><a href="${escapeHtml(url)}">${escapeHtml(action)}</a></p>${
    outro ? `<p>${escapeHtml(outro)}</p>` : ""
  }<p>— ${escapeHtml(PRODUCT)}</p>`;
  return { to, subject, text, html, link: url };
}
