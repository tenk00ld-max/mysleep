// Page de connexion : mot de passe, puis code de double authentification.
import { get, post } from './api.js';
import { afterAuthUrl, busy, formData, initPasswordToggles, initPublicShell, showFormError, toast } from './ui.js';

initPublicShell();
initPasswordToggles();

const $ = (s) => document.querySelector(s);
const params = new URLSearchParams(location.search);

const MESSAGES = {
  google_off: "La connexion Google n'est pas configurée sur ce serveur. Utilise ton e-mail.",
  google_state: 'La connexion Google a expiré. Réessaie.',
  google_cancel: 'Connexion Google annulée.',
  google_error: "Google n'a pas répondu correctement. Réessaie dans un instant.",
  google_unverified: "Ton adresse Google n'est pas vérifiée. Utilise ton e-mail à la place.",
};

function show(step) {
  $('#step-password').hidden = step !== 'password';
  $('#step-totp').hidden = step !== 'totp';
  (step === 'totp' ? $('#totp-code') : $('#identifier')).focus();
}

function notice(text) {
  const el = $('#login-notice');
  el.textContent = text;
  el.hidden = !text;
}

// Message selon l'adresse (retour de Google, déconnexion…)
if (params.get('error')) notice(MESSAGES[params.get('error')] || 'La connexion a échoué. Réessaie.');
if (params.get('bye')) notice('Bonne nuit ! Tu es déconnecté.');
if (params.get('email')) $('#identifier').value = params.get('email');

get('/api/config').then((cfg) => {
  if (!cfg.googleEnabled) {
    $('#google-btn').setAttribute('aria-disabled', 'true');
    $('#google-btn').removeAttribute('href');
    $('#google-off').hidden = false;
  }
}).catch(() => {});

// Reprendre là où on en était (par exemple après Google).
get('/api/auth/state').then((s) => {
  if (s.stage === 'totp') show('totp');
  else if (s.stage === 'totp-setup' || s.stage === 'profile') location.href = '/signup.html';
  else if (s.stage === 'full') location.href = '/app/dashboard.html';
  else show('password');
}).catch((err) => { notice(err.message); show('password'); });

function route(next) {
  if (next === 'totp') show('totp');
  else location.href = afterAuthUrl();
}

// « Rester connecté » s'applique aussi au bouton Google (le choix est transmis au serveur).
const syncGoogleRemember = () => {
  const g = $('#google-btn');
  if (g.hasAttribute('href')) g.setAttribute('href', $('#remember').checked ? '/auth/google?remember=1' : '/auth/google');
};
$('#remember').addEventListener('change', syncGoogleRemember);

$('#form-password').addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = e.currentTarget;
  const data = formData(form);
  if (!data.identifier || !data.password) {
    return showFormError(form, { message: 'Remplis ton identifiant et ton mot de passe.', field: !data.identifier ? 'identifier' : 'password' });
  }
  showFormError(form, null);
  try {
    const res = await busy(form.querySelector('[type=submit]'), 'Bâillement…', () => post('/api/auth/login', data));
    route(res.next);
  } catch (err) {
    showFormError(form, err);
  }
});

let recoveryMode = false;
$('#use-recovery').addEventListener('click', () => {
  recoveryMode = !recoveryMode;
  const input = $('#totp-code');
  input.value = '';
  if (recoveryMode) {
    input.removeAttribute('maxlength');
    input.removeAttribute('pattern');
    input.inputMode = 'text';
    input.classList.remove('code-input');
    input.placeholder = 'xxxx-xxxx';
    $('#totp-label').textContent = 'Code de secours';
    $('#totp-lead').textContent = 'Entre un de tes codes de secours. Chaque code ne marche qu’une seule fois.';
    $('#use-recovery').textContent = "Utiliser l'application à la place";
  } else {
    input.maxLength = 6;
    input.inputMode = 'numeric';
    input.classList.add('code-input');
    input.placeholder = '';
    $('#totp-label').textContent = "Code de l'application";
    $('#totp-lead').textContent = "Entre le code à 6 chiffres affiché dans ton application d'authentification.";
    $('#use-recovery').textContent = 'Utiliser un code de secours';
  }
  input.focus();
});

$('#restart-login').addEventListener('click', async () => {
  await post('/api/auth/logout').catch(() => {});
  location.href = '/login.html';
});

$('#form-totp').addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = e.currentTarget;
  showFormError(form, null);
  try {
    const res = await busy(form.querySelector('[type=submit]'), 'Vérification…', () => post('/api/auth/totp/verify', formData(form)));
    if (res.usedRecovery) {
      sessionStorage.setItem('ms-flash', `Code de secours utilisé. Il t'en reste ${res.recoveryLeft}.`);
    }
    location.href = '/app/dashboard.html';
  } catch (err) {
    if (err.code === 'stage') {
      toast(err.message, 'error');
      show('password');
      return;
    }
    showFormError(form, err);
    $('#totp-code').select();
  }
});
