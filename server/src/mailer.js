// Envoi des e-mails (code de vérification).
// Sans configuration SMTP, le code est affiché dans la console du serveur (mode développement).
import { config, mailEnabled } from './config.js';

let transport = null;

async function getTransport() {
  if (transport) return transport;
  const { default: nodemailer } = await import('nodemailer');
  transport = nodemailer.createTransport({
    host: config.smtp.host,
    port: config.smtp.port,
    secure: config.smtp.port === 465,
    auth: config.smtp.user ? { user: config.smtp.user, pass: config.smtp.pass } : undefined,
  });
  return transport;
}

export async function sendVerificationCode(email, code) {
  if (!mailEnabled()) {
    console.log(`\n  [MySleep] Aucun SMTP configuré : code de vérification pour ${email} → ${code}\n`);
    return { delivered: false };
  }
  const t = await getTransport();
  await t.sendMail({
    from: `MySleep <${config.smtp.from}>`,
    to: email,
    subject: `Ton code MySleep : ${code}`,
    text: `Bonjour,\n\nVoici ton code de vérification MySleep : ${code}\n\nIl expire dans 10 minutes.\nSi tu n'as rien demandé, ignore ce message.\n\nZzz… MySleep`,
    html: `<div style="font-family:sans-serif;background:#0d0e1a;color:#e6e8f5;padding:24px">
      <p>Voici ton code de vérification MySleep :</p>
      <p style="font-size:32px;letter-spacing:8px;color:#f2e7a6;font-weight:bold">${code}</p>
      <p>Il expire dans 10 minutes. Si tu n'as rien demandé, ignore ce message.</p>
      <p style="color:#9aa6ff">Zzz… MySleep</p></div>`,
  });
  return { delivered: true };
}
