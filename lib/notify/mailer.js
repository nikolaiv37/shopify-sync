/**
 * Outgoing email for automation summaries.
 *
 * Two providers, chosen by environment variables (first match wins):
 *   1. SMTP  — SMTP_HOST, SMTP_USER, SMTP_PASS (+ SMTP_PORT, default 465).
 *              Gmail / Google Workspace: smtp.gmail.com + an app password.
 *   2. Resend — RESEND_API_KEY (+ MAIL_FROM with a verified domain).
 * MAIL_FROM is optional for SMTP (defaults to SMTP_USER).
 */

import nodemailer from 'nodemailer';

export function mailStatus(env = process.env) {
  if (env.SMTP_HOST && env.SMTP_USER && env.SMTP_PASS) {
    return { configured: true, provider: 'smtp', label: /gmail|google/i.test(env.SMTP_HOST) ? 'Gmail' : 'SMTP', from: env.MAIL_FROM || env.SMTP_USER };
  }
  if (env.RESEND_API_KEY) {
    return { configured: true, provider: 'resend', label: 'Resend', from: env.MAIL_FROM || 'Mebelcenter Операции <onboarding@resend.dev>' };
  }
  return { configured: false, provider: null, label: null, from: null };
}

export const EMAIL_RE = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]{2,}$/;

export async function sendMail({ to, subject, html, text }, env = process.env) {
  const recipients = (Array.isArray(to) ? to : [to]).filter((e) => EMAIL_RE.test(e));
  if (!recipients.length) throw Object.assign(new Error('Няма валиден получател.'), { statusCode: 400 });
  const status = mailStatus(env);
  if (!status.configured) throw Object.assign(new Error('Имейлът не е настроен. Добавете SMTP или Resend данни във Vercel.'), { statusCode: 412 });

  if (status.provider === 'smtp') {
    const port = Number.parseInt(env.SMTP_PORT || '465', 10);
    const transport = nodemailer.createTransport({
      host: env.SMTP_HOST, port, secure: port === 465,
      auth: { user: env.SMTP_USER, pass: env.SMTP_PASS },
      connectionTimeout: 15_000, greetingTimeout: 15_000, socketTimeout: 30_000,
    });
    const info = await transport.sendMail({ from: status.from, to: recipients.join(', '), subject, html, text });
    return { provider: 'smtp', id: info.messageId, accepted: info.accepted?.length ?? recipients.length };
  }

  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: status.from, to: recipients, subject, html, text }),
    signal: AbortSignal.timeout(20_000),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(`Resend: ${body.message || res.status}`), { statusCode: 502 });
  return { provider: 'resend', id: body.id, accepted: recipients.length };
}
