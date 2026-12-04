/** What happened to an invitation email (the link is always shown to the admin as well). */
export function MailStatus({ email, to }: { email: { channel: string; sent: boolean; error?: string } | null | undefined; to: string }) {
  if (!email) return <p className="text-sm text-muted-foreground">No email was sent. Share the link yourself.</p>;
  if (email.sent && email.channel === "console")
    return <p className="text-sm text-muted-foreground">No email service is configured, so the email (with this link) was printed to the server console. Share the link yourself.</p>;
  if (email.channel === "none")
    return <p className="text-sm text-muted-foreground">No email service is configured, so no email was sent. Share the link yourself.</p>;
  if (email.sent) return <p className="text-sm text-muted-foreground">We emailed the link to {to}.</p>;
  return <p className="text-sm text-warning">The email to {to} couldn't be sent{email.error ? ` (${email.error})` : ""}. Share the link yourself.</p>;
}
