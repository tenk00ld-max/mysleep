// Envoi des e-mails (code de vérification, alerte de connexion à un PC).
// - BREVO_API_KEY + MAIL_FROM : envoi par l'API HTTPS de Brevo (marche sur Render gratuit).
// - sinon SMTP_HOST… : envoi SMTP classique (bloqué sur Render gratuit).
// - sinon : le code est affiché dans la console du serveur (mode développement).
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
    connectionTimeout: 15_000,
  });
  return transport;
}

function message(code) {
  return {
    subject: `Ton code MySleep : ${code}`,
    text: `Bonjour,\n\nVoici ton code de vérification MySleep : ${code}\n\nIl expire dans 10 minutes.\nSi tu n'as rien demandé, ignore ce message.\n\nZzz… MySleep`,
    html: `<div style="font-family:sans-serif;background:#0d0e1a;color:#e6e8f5;padding:24px">
      <p>Voici ton code de vérification MySleep :</p>
      <p style="font-size:32px;letter-spacing:8px;color:#f2e7a6;font-weight:bold">${code}</p>
      <p>Il expire dans 10 minutes. Si tu n'as rien demandé, ignore ce message.</p>
      <p style="color:#9aa6ff">Zzz… MySleep</p></div>`,
  };
}

async function sendWithBrevo(email, msg) {
  const res = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: { 'api-key': config.brevo.apiKey, 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({
      sender: { name: 'MySleep', email: config.brevo.from },
      to: [{ email }],
      subject: msg.subject,
      textContent: msg.text,
      htmlContent: msg.html,
    }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    const detail = (await res.text().catch(() => '')).slice(0, 200);
    throw new Error(`Brevo a refusé l'envoi (HTTP ${res.status}) ${detail}`);
  }
}

/** Envoie le code. Renvoie { delivered } ; lève une erreur si l'envoi configuré échoue. */
export async function sendVerificationCode(email, code) {
  if (!mailEnabled()) {
    console.log(`\n  [MySleep] Aucun envoi d'e-mail configuré : code de vérification pour ${email} → ${code}\n`);
    return { delivered: false };
  }
  return deliver(email, message(code));
}

const escapeHtml = (v) => String(v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/** Alerte : quelqu'un vient d'ouvrir une session sur un PC du compte. */
export async function sendConnectionAlert(email, { machine, device, ip, at }) {
  const when = new Date(at).toLocaleString('fr-FR', { timeZone: 'Europe/Paris', dateStyle: 'full', timeStyle: 'short' });
  const settings = `${config.publicUrl}/app/profile.html#securite`;
  const msg = {
    subject: `Connexion à ton PC « ${machine} »`,
    text: `Bonjour,\n\nQuelqu'un vient de se connecter à ton PC « ${machine} » avec ton compte MySleep.\n\n`
      + `Quand : ${when} (heure de Paris)\nAppareil : ${device}\nAdresse IP : ${ip || 'inconnue'}\n\n`
      + `C'est toi ? Tout va bien, rien à faire.\n`
      + `Ce n'est pas toi ? Change ton mot de passe et clique « Déconnecter tous les appareils » : ${settings}\n\n`
      + `Tu peux couper ces e-mails dans ton profil.\n\nZzz… MySleep`,
    html: `<div style="font-family:sans-serif;background:#0d0e1a;color:#e6e8f5;padding:24px">
      <p>Quelqu'un vient de se connecter à ton PC <b style="color:#f2e7a6">« ${escapeHtml(machine)} »</b> avec ton compte MySleep.</p>
      <p style="line-height:1.7">Quand : ${escapeHtml(when)} (heure de Paris)<br>Appareil : ${escapeHtml(device)}<br>Adresse IP : ${escapeHtml(ip || 'inconnue')}</p>
      <p>C'est toi ? Tout va bien, rien à faire.</p>
      <p><b>Ce n'est pas toi ?</b> Change ton mot de passe et clique « Déconnecter tous les appareils » :<br>
      <a style="color:#9aa6ff" href="${escapeHtml(settings)}">${escapeHtml(settings)}</a></p>
      <p style="color:#9aa6ff">Tu peux couper ces e-mails dans ton profil. Zzz… MySleep</p></div>`,
  };
  if (!mailEnabled()) {
    console.log(`  [MySleep] Alerte de connexion pour ${email} : « ${machine} » depuis ${device} (${ip || '?'})`);
    return { delivered: false };
  }
  return deliver(email, msg);
}

async function deliver(email, msg) {
  if (config.brevo.apiKey && config.brevo.from) {
    await sendWithBrevo(email, msg);
  } else {
    const t = await getTransport();
    await t.sendMail({ from: `MySleep <${config.smtp.from}>`, to: email, ...msg });
  }
  return { delivered: true };
}
