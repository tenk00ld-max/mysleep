// Inscription en 4 étapes (4 moutons) : e-mail → code → pseudo + mot de passe → double authentification.
import { get, post } from './api.js';
import { afterAuthUrl, busy, formData, initPasswordToggles, initPublicShell, showFormError, toast } from './ui.js';

initPublicShell();
initPasswordToggles();

const $ = (s) => document.querySelector(s);
const STEPS = ['email', 'code', 'profile', 'totp', 'recovery'];
let currentEmail = '';

function show(step) {
  STEPS.forEach((s) => { $(`#step-${s}`).hidden = s !== step; });
  const index = Math.min(STEPS.indexOf(step), 3);
  document.querySelectorAll('.sheep').forEach((el, i) => {
    el.classList.toggle('is-done', i < index || step === 'recovery');
    el.classList.toggle('is-current', i === index && step !== 'recovery');
  });
  $('#sheep-label').textContent = step === 'recovery' ? 'Quatre moutons sur quatre'
    : step === 'totp' ? 'Mouton 4 sur 4 (facultatif)' : `Mouton ${index + 1} sur 4`;
  const first = $(`#step-${step} input`);
  if (first) first.focus();
  if (step === 'totp') loadTotp();
}

// --- Reprise : Google, rechargement de la page, compte sans A2F ---
get('/api/auth/state').then((s) => {
  if (s.email) currentEmail = s.email;
  $('#profile-email').textContent = currentEmail;
  if (s.stage === 'profile') show('profile');
  else if (s.stage === 'totp-setup') show('totp');
  else if (s.stage === 'totp') location.href = '/login.html?step=totp';
  else if (s.stage === 'full') location.href = '/app/dashboard.html';
  else show('email');
}).catch(() => show('email'));

get('/api/config').then((cfg) => {
  if (!cfg.googleEnabled) {
    $('#google-btn').setAttribute('aria-disabled', 'true');
    $('#google-btn').removeAttribute('href');
    $('#google-off').hidden = false;
  }
}).catch(() => {});

// --- 1. E-mail ---
async function startEmail(email, button) {
  const res = await busy(button, 'Envoi du code…', () => post('/api/auth/email/start', { email }));
  if (res.next === 'password') {
    toast('Un compte existe déjà avec cette adresse. Connecte-toi.');
    location.href = `/login.html?email=${encodeURIComponent(email)}`;
    return;
  }
  currentEmail = res.email;
  $('#code-email').textContent = res.email;
  $('#dev-notice').hidden = res.delivered;
  show('code');
}

$('#form-email').addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = e.currentTarget;
  showFormError(form, null);
  const { email } = formData(form);
  if (!email) return showFormError(form, { message: 'Entre ton adresse e-mail.', field: 'email' });
  try { await startEmail(email.trim(), form.querySelector('[type=submit]')); }
  catch (err) { showFormError(form, err); }
});

// --- 2. Code ---
$('#form-code').addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = e.currentTarget;
  showFormError(form, null);
  try {
    await busy(form.querySelector('[type=submit]'), 'Vérification…', () =>
      post('/api/auth/email/verify', { email: currentEmail, code: formData(form).code }));
    $('#profile-email').textContent = currentEmail;
    show('profile');
  } catch (err) {
    showFormError(form, err);
    if (err.code === 'expired') $('#code').value = '';
  }
});

$('#resend').addEventListener('click', async (e) => {
  try {
    await startEmail(currentEmail, e.currentTarget);
    toast('Nouveau code envoyé.', 'ok');
  } catch (err) { toast(err.message, 'error'); }
});
$('#change-email').addEventListener('click', () => show('email'));

// --- 3. Pseudo + mot de passe ---
function strength(pwd) {
  let n = 0;
  if (pwd.length >= 10) n++;
  if (pwd.length >= 14) n++;
  const kinds = [/[a-z]/, /[A-Z]/, /\d/, /[^a-zA-Z0-9]/].filter((r) => r.test(pwd)).length;
  if (kinds >= 3) n++;
  if (kinds === 4 || pwd.length >= 18) n++;
  return Math.min(n, 4);
}
$('#new-password').addEventListener('input', (e) => {
  const n = strength(e.target.value);
  const bar = $('#strength-bar');
  bar.style.width = `${n * 25}%`;
  bar.style.setProperty('--n', String(n || 1));
});

$('#form-profile').addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = e.currentTarget;
  const data = formData(form);
  showFormError(form, null);
  if (data.password !== data.passwordConfirm) {
    return showFormError(form, { message: 'Les deux mots de passe ne sont pas identiques.', field: 'passwordConfirm' });
  }
  try {
    await busy(form.querySelector('[type=submit]'), 'Création du compte…', () => post('/api/auth/profile', data));
    show('totp');
  } catch (err) {
    if (err.code === 'stage') { toast(err.message, 'error'); show('email'); return; }
    showFormError(form, err);
  }
});

// --- 4. Double authentification ---
async function loadTotp() {
  try {
    const t = await get('/api/auth/totp/setup');
    $('#qr').src = t.qr;
    $('#secret').textContent = t.secret;
  } catch (err) {
    toast(err.message, 'error');
    if (err.status === 401) location.href = '/login.html';
  }
}

let recoveryCodes = [];
$('#form-totp').addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = e.currentTarget;
  showFormError(form, null);
  try {
    const res = await busy(form.querySelector('[type=submit]'), 'Vérification…', () => post('/api/auth/totp/confirm', formData(form)));
    recoveryCodes = res.recoveryCodes;
    const list = $('#recovery-codes');
    list.replaceChildren(...recoveryCodes.map((c) => Object.assign(document.createElement('li'), { textContent: c })));
    show('recovery');
  } catch (err) {
    showFormError(form, err);
    $('#totp-code').select();
  }
});

$('#skip-totp').addEventListener('click', async (e) => {
  try {
    await busy(e.currentTarget, 'Un instant…', () => post('/api/auth/totp/skip'));
    sessionStorage.setItem('ms-flash', 'Compte créé ! Pense à activer la double authentification dans ton profil.');
    location.href = afterAuthUrl();
  } catch (err) {
    toast(err.message, 'error');
  }
});

// --- 5. Codes de secours ---
const codesText = () => `Codes de secours MySleep (un usage chacun)\n\n${recoveryCodes.join('\n')}\n`;
$('#copy-codes').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText(codesText()); toast('Codes copiés.', 'ok'); }
  catch { toast('Copie impossible : sélectionne les codes à la main.', 'error'); }
});
$('#download-codes').addEventListener('click', () => {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([codesText()], { type: 'text/plain' }));
  a.download = 'mysleep-codes-de-secours.txt';
  a.click();
  URL.revokeObjectURL(a.href);
});
$('#codes-saved').addEventListener('change', (e) => {
  const go = $('#go-app');
  if (e.target.checked) { go.href = sessionStorage.getItem('ms-after-signup') || '/app/dashboard.html'; go.removeAttribute('aria-disabled'); }
  else { go.removeAttribute('href'); go.setAttribute('aria-disabled', 'true'); }
});
