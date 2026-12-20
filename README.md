# MySleep

Logiciel personnel de bureau à distance : depuis Chrome sur ton Chromebook, retrouve ton PC Windows, où que tu sois.

| Partie | Dossier | État |
|---|---|---|
| Site web (présentation, comptes, profil, installation) | `web/` | ✅ Fonctionnel |
| Serveur (comptes, sessions, double authentification, Google) | `server/` | ✅ Fonctionnel |
| Agent Windows (C#) | `agent/` | ⏳ Prochaine étape |
| Relais de réveil | `relay/` | 📅 Phase 8 |

L'architecture complète, les difficultés techniques (dont le réveil par clé Wi-Fi USB) et le planning sont dans [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).

---

## Mettre le site en ligne gratuitement (Render + Neon + Brevo + Stripe test)

Tout se fait depuis Chrome, sans rien installer : suis [`docs/HEBERGEMENT-GRATUIT.md`](docs/HEBERGEMENT-GRATUIT.md) (environ 30 minutes).

---

## Lancer le site depuis un Chromebook (sans rien installer)

1. Ouvre **https://stackblitz.com/github/tenk00ld-max/mysleep** dans Chrome.
2. Connecte-toi avec ton compte GitHub quand StackBlitz le demande (le dépôt est privé).
3. StackBlitz installe tout et lance le serveur tout seul. Le site s'ouvre dans l'aperçu à droite.
4. Les codes de vérification s'affichent dans le **terminal** en bas.

Les comptes créés dans StackBlitz disparaissent quand tu fermes l'onglet : c'est pour tester.

## Lancer le site sur ton PC Windows

### 1. Installer Node.js (une seule fois)
1. Va sur https://nodejs.org et télécharge la version **LTS**.
2. Lance l'installateur et garde les options par défaut.
3. Ouvre **PowerShell** (touche Windows, tape `powershell`, Entrée) et vérifie :
   ```
   node --version
   ```
   Tu dois voir `v22` ou plus.

### 2. Placer le projet
Copie le dossier `mysleep` où tu veux, par exemple `C:\Users\TonNom\mysleep`.

### 3. Installer les dépendances du serveur (une seule fois)
Dans PowerShell :
```
cd C:\Users\TonNom\mysleep\server
npm install
```

### 4. Démarrer
```
npm start
```
Ouvre Chrome sur **http://localhost:3000**. Pour arrêter le serveur : `Ctrl + C` dans PowerShell.

### 5. Créer ton compte
1. Clique sur **Appuie sur Start**, entre ton e-mail.
2. Sans configuration e-mail, le **code de vérification s'affiche dans PowerShell** (ligne `[MySleep] … → 123456`).
3. Choisis ton pseudo et ton mot de passe.
4. Installe une application d'authentification sur ton téléphone (Google Authenticator, Microsoft Authenticator, Aegis, 2FAS), scanne le QR code et entre le code.
5. **Garde tes codes de secours.** Sans eux, perdre ton téléphone = perdre l'accès.

---

## Petites choses à savoir

- **Thème jour / nuit** : l'interrupteur dans l'en-tête, ou <kbd>Alt</kbd> + <kbd>T</kbd>.
- **Recherche** (espace connecté) : <kbd>Ctrl</kbd> + <kbd>K</kbd> ou <kbd>/</kbd>.
- **Préférences** (Profil → Préférences) : thème, lumière qui suit la souris, verre liquide (à couper si le Chromebook rame), animations.
- **Double authentification** : facultative à l'inscription, activable ou désactivable ensuite dans Profil → Sécurité.
- **Actions sensibles** (fermer les sessions, désactiver l'A2F) : il faut **maintenir** le bouton enfoncé.
- **Rester connecté** : case à cocher à la connexion. Sans elle, la session se ferme avec le navigateur ou après 4 h sans activité. Avec elle, tu restes connecté 30 jours sans venir (90 jours au plus). Chaque session reste visible et peut être fermée dans Profil → Sessions.
- **Easter egg** : sur n'importe quelle page, tape ↑ ↑ ↓ ↓ ← → ← → B A (ou clique sur la croix et les boutons de la console). Ailleurs que sur l'accueil, une console de poche monte du bas de l'écran ; on peut la cacher dans Préférences.
- **Photo de profil** : Profil → Importer une image (recadrée en 128 × 128 dans le navigateur, option effet pixel).
- **Premium** : page `premium.html`, configuration dans [`docs/PREMIUM.md`](docs/PREMIUM.md).
- **Agent Windows** : voir [`agent/README.md`](agent/README.md). Sur le site : Mes PC → Relier un PC.

## Configuration (facultatif)

Copie `server/.env.example` en `server/.env` et remplis ce dont tu as besoin, puis redémarre le serveur.

- **Envoi des codes par e-mail** : voir la section SMTP de `.env.example`. Avec Gmail, il faut un *mot de passe d'application* (Compte Google → Sécurité → Validation en deux étapes → Mots de passe des applications).
- **Connexion avec Google** : voir [`docs/GOOGLE.md`](docs/GOOGLE.md). Tant que ce n'est pas configuré, le bouton Google est grisé.

---

## Où sont les données ?

- Comptes et sessions : `server/data/db.json` (créé automatiquement), ou la base Postgres si `DATABASE_URL` est défini (obligatoire en ligne sur Render gratuit). **Ne les partage jamais.**
- Mots de passe : seulement une empreinte scrypt, jamais le mot de passe lui-même.
- Installateur de l'agent : à déposer dans `server/downloads/` ; il apparaîtra tout seul sur la page « Installer l'agent ».

## Structure

```
mysleep/
├── README.md
├── docs/
│   ├── ARCHITECTURE.md      Architecture, difficultés, planning
│   └── GOOGLE.md            Activer la connexion Google
├── web/                     Site (HTML, CSS, JavaScript, sans compilation)
│   ├── index.html           Présentation
│   ├── login.html           Connexion (mot de passe, Google, A2F)
│   ├── signup.html          Inscription en 4 étapes
│   ├── 404.html
│   ├── app/                 Espace connecté (protégé par le serveur)
│   │   ├── dashboard.html   Mes PC
│   │   ├── download.html    Installer l'agent
│   │   └── profile.html     Profil, mot de passe, A2F, sessions
│   ├── css/mysleep.css
│   ├── js/                  Un fichier par page + api.js, ui.js, pixel.js
│   └── assets/favicon.svg
├── server/
│   ├── package.json
│   ├── .env.example
│   ├── src/
│   │   ├── server.js        Point d'entrée, en-têtes de sécurité
│   │   ├── config.js        Lecture de la configuration
│   │   ├── db.js            Stockage JSON
│   │   ├── security.js      Hachage, jetons, limites de tentatives
│   │   ├── sessions.js      Sessions temporaires
│   │   ├── totp.js          Double authentification (RFC 6238)
│   │   ├── mailer.js        Envoi des codes
│   │   └── routes/          auth.js (inscription, connexion) et account.js (profil…)
│   ├── data/                Créé au premier lancement
│   └── downloads/           Installateurs de l'agent
├── agent/                   Agent Windows (phase 3)
└── relay/                   Relais de réveil (phase 8)
```
