import type { Env } from "../env";

export interface Mail {
  to: string;
  subject: string;
  text: string;
  html?: string;
}

export type MailChannel = "resend" | "email-binding" | "console";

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

/** Offline/dev fallback: print the email (including its link) to the Worker console. */
const consoleMailer: Mailer = {
  channel: "console",
  async send(mail) {
    console.log(`[mail:console] to=${mail.to} subject="${mail.subject}"\n${mail.text}`);
    return { channel: "console", sent: true };
  },
};

/** Resend if RESEND_API_KEY is set, else the EMAIL binding if configured, else the console. */
export function getMailer(env: Env): Mailer {
  const from = env.MAIL_FROM?.trim();
  if (env.RESEND_API_KEY && from) return resendMailer(env.RESEND_API_KEY, from);
  if (env.EMAIL && from) return bindingMailer(env.EMAIL, from);
  return consoleMailer;
}

export function sendMail(env: Env, mail: Mail): Promise<MailResult> {
  return getMailer(env).send(mail);
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** A plain email with one call-to-action link. */
export function linkMail(to: string, subject: string, intro: string, action: string, url: string, outro = ""): Mail {
  const text = [`Hello,`, "", intro, "", `${action}: ${url}`, ...(outro ? ["", outro] : []), "", `— ${PRODUCT}`].join("\n");
  const html = `<p>Hello,</p><p>${escapeHtml(intro)}</p><p><a href="${escapeHtml(url)}">${escapeHtml(action)}</a></p>${
    outro ? `<p>${escapeHtml(outro)}</p>` : ""
  }<p>— ${escapeHtml(PRODUCT)}</p>`;
  return { to, subject, text, html };
}
