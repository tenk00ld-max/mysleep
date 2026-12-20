# Mettre MySleep en ligne gratuitement

Tout se fait depuis Chrome (ChromeOS compris) : rien à installer.

| Rôle | Service gratuit | Ce que tu obtiens |
|---|---|---|
| Le site + le serveur | **Render** (offre Free) | une adresse `https://mysleep-xxxx.onrender.com` en HTTPS |
| Les données (comptes, PC, abonnements) | **Neon** (Postgres Free) | une base qui ne s'efface pas |
| Les e-mails (codes d'inscription) | **Brevo** (Free, 300 e-mails/jour) | les codes arrivent vraiment dans la boîte mail |
| Le paiement | **Stripe** en mode test | paiements simulés, aucun argent réel |

Compte environ **30 minutes**. Fais les étapes dans l'ordre : chaque étape donne une valeur à coller dans Render à l'étape 4.

> **Pourquoi pas seulement Render ?** Sur l'offre gratuite de Render, le disque est effacé à chaque redémarrage : sans Neon, tous les comptes disparaîtraient. Render bloque aussi l'envoi d'e-mails « classique » (SMTP) : MySleep passe donc par l'API de Brevo.

---

## 1. La base de données (Neon)

1. Va sur **neon.com** → *Sign up* (le plus simple : « Continue with GitHub »).
2. Crée un projet :
   - Nom : `mysleep` ;
   - Version Postgres : celle proposée ;
   - Région : **AWS Europe Central 1 (Frankfurt)**, la même région que le site, donc plus rapide.
3. Sur la page du projet, clique **Connect**. Copie la *connection string*, qui ressemble à :
   ```
   postgresql://neondb_owner:xxxxxxxx@ep-xxxx-pooler.eu-central-1.aws.neon.tech/neondb?sslmode=require&channel_binding=require
   ```
   C'est ta valeur **`DATABASE_URL`**. Colle-la telle quelle : MySleep gère lui-même le chiffrement.

⚠️ Cette adresse contient le mot de passe de la base. Ne la mets jamais dans GitHub ni dans un message : uniquement dans Render.

MySleep crée tout seul sa table au premier démarrage.

## 2. Les e-mails (Brevo)

1. Va sur **brevo.com** → crée un compte gratuit.
2. Ajoute l'adresse d'envoi : menu **Expéditeurs, domaines et IP dédiées** → **Expéditeurs** → *Ajouter un expéditeur*.
   - Mets ton adresse, par exemple ton Gmail.
   - Brevo t'envoie un code pour la confirmer.
   - Cette adresse est ta valeur **`MAIL_FROM`**.
3. Crée une clé : menu **SMTP et API** → onglet **Clés API** → *Générer une nouvelle clé API*.
   - Copie-la (elle commence par `xkeysib-`) : c'est ta valeur **`BREVO_API_KEY`**.
   - Brevo ne la montre qu'une fois.

Avec une adresse Gmail comme expéditeur, les premiers e-mails peuvent arriver dans les **spams** : pense à regarder ce dossier. Un nom de domaine à toi règle ce problème, mais il n'est pas gratuit.

Si les e-mails ne partent pas, l'inscription affiche « L'e-mail n'a pas pu être envoyé ». MySleep ne prétend jamais avoir envoyé un code qui n'est pas parti.

## 3. Le paiement en mode test (Stripe)

Suis **docs/PREMIUM.md → « Brancher Stripe »** en restant en **mode test** (interrupteur « Mode test » ou « Environnement de test » en haut du tableau de bord). Tu obtiens 5 valeurs :

| Valeur | Où la trouver | Commence par |
|---|---|---|
| `STRIPE_SECRET_KEY` | Développeurs → Clés API → clé secrète | `sk_test_` |
| `STRIPE_PRICE_MONTHLY` | Catalogue de produits → prix 5,99 €/mois | `price_` |
| `STRIPE_PRICE_COMMIT` | prix 3,99 €/mois | `price_` |
| `STRIPE_PRICE_YEARLY` | prix 34,99 €/an | `price_` |
| `STRIPE_WEBHOOK_SECRET` | Webhooks / Destinations d'événements → ton point de terminaison | `whsec_` |

Le webhook demande l'adresse du site, que tu ne connais qu'après l'étape 4. Tu peux le créer à la fin, puis ajouter `STRIPE_WEBHOOK_SECRET` dans Render.

Tant que la clé commence par `sk_test_`, la page Premium affiche un bandeau « Mode test : aucun vrai paiement ». Paie avec :

| Champ | Valeur |
|---|---|
| Carte | `4242 4242 4242 4242` |
| Date | n'importe quelle date future |
| Code | n'importe quels 3 chiffres |

## 4. Le site (Render)

1. Va sur **render.com** → *Get Started* → « GitHub ». Autorise l'accès au dépôt `mysleep`.
2. Clique **New** → **Blueprint**, puis choisis le dépôt `mysleep`.
   - Render lit le fichier `render.yaml` et prépare le service `mysleep`, offre **Free**, à Francfort.
3. Render demande les valeurs. Colle celles des étapes 1 à 3 :

| Variable | Obligatoire ? |
|---|---|
| `DATABASE_URL` | **oui** |
| `BREVO_API_KEY`, `MAIL_FROM` | oui pour recevoir les codes par e-mail |
| `STRIPE_…` (5 valeurs) | pour tester le paiement |
| `PREMIUM_EMAILS` | facultatif : ton adresse, pour être Premium sans payer |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | facultatif (voir docs/GOOGLE.md) |

   Laisse vide ce que tu n'utilises pas.
4. Clique **Apply** ou **Deploy**. Après 2 à 3 minutes, ton adresse `https://mysleep-xxxx.onrender.com` apparaît en haut.
5. Dans l'onglet **Logs**, tu dois voir :
   ```
   Paiement Premium : activé (Stripe, mode test)
   Données          : base Postgres ep-xxxx…neon.tech
   Envoi d'e-mails  : activé (Brevo (API HTTPS))
   ```
   Si « Données » affiche « fichier », alors `DATABASE_URL` est vide : corrige-le dans **Environment**.

Pour modifier une valeur plus tard : onglet **Environment** → *Edit* → *Save, rebuild and deploy*.

Chaque `git push` sur `main` redéploie le site tout seul. Les comptes restent, car ils sont dans Neon.

## 5. Finir Stripe

Crée maintenant le webhook Stripe (étape 3) avec l'adresse :
```
https://mysleep-xxxx.onrender.com/api/billing/webhook
```
Colle ensuite son secret `whsec_…` dans `STRIPE_WEBHOOK_SECRET` sur Render.

Test complet :

1. Crée un compte sur ton site.
2. Va sur **Premium** → choisis une offre → paie avec la carte 4242.
3. Tu reviens sur ton profil en **Premium**. Il faut parfois quelques secondes : c'est le webhook qui confirme le paiement.
4. Dans **Profil → Abonnement**, essaie *Maintenir pour résilier* puis *Reprendre l'abonnement*.

## 6. Relier ton PC Windows

Sur ton PC :

1. Installe l'agent depuis la page **Installer** de *ton* site.
2. Au premier lancement, indique l'adresse du site : `https://mysleep-xxxx.onrender.com`.
3. Entre le code de liaison affiché sur le tableau de bord.

---

## Ce que « gratuit » veut dire, honnêtement

- **Mise en veille du site (Render)**
  - Sans aucune visite ni PC connecté pendant 15 minutes, Render met le site en pause.
  - La visite suivante prend **environ 1 minute** à charger.
  - Tant que ton PC est allumé avec l'agent, il garde le site éveillé : il envoie un petit message toutes les 4 minutes, et ce message est fait pour ça.
  - Pour que le site soit *toujours* réveillé, même PC éteint : crée un compte gratuit sur **cron-job.org**, ajoute une tâche qui ouvre `https://mysleep-xxxx.onrender.com/api/config` **toutes les 14 minutes**, et c'est tout.
  - Render donne 750 h par mois : ça suffit pour un seul site allumé en permanence (744 h au maximum).
- **Base (Neon)**
  - 0,5 Go de stockage, très largement suffisant ici.
  - Un quota de calcul mensuel, et la base se met en pause après 5 min sans écriture.
  - MySleep ménage ce quota : les battements de cœur et « vu à l'instant » sont regroupés et écrits **au plus toutes les 30 minutes**.
  - Les changements importants (compte, PC relié, abonnement, veille) sont écrits tout de suite.
  - Tout est aussi écrit quand Render arrête le site.
- **E-mails (Brevo)** : 300 par jour.
- **Bureau à distance**
  - L'image et le son ne passent pas par Render : ils vont **directement** de ton PC au Chromebook (WebRTC). Le site sert seulement à les mettre en relation, donc l'offre gratuite ne ralentit pas l'image.
  - Le relais TURN (pour les réseaux très fermés) n'est pas disponible gratuitement. Dans la plupart des réseaux, la connexion directe marche sans lui.
- **Nom de domaine**
  - L'adresse `….onrender.com` est gratuite, avec HTTPS.
  - Un nom à toi (`mysleep.fr`…) se loue environ 7 à 12 € par an. On le branche ensuite dans Render → *Settings* → *Custom Domains*.
- **Mode test** : aucun vrai paiement. Pour vendre pour de vrai, lis d'abord la partie « Avant d'encaisser de l'argent » de docs/PREMIUM.md.

## En cas de problème

| Ce que tu vois | Cause probable | Solution |
|---|---|---|
| Logs : `Base Postgres injoignable` | `DATABASE_URL` mal copiée | Recopie-la depuis Neon → *Connect*, en entier |
| Logs : `Données : fichier …` | `DATABASE_URL` vide | Ajoute-la dans **Environment** |
| Inscription : « L'e-mail n'a pas pu être envoyé » | clé Brevo fausse, ou expéditeur non confirmé | Vérifie `BREVO_API_KEY` et que `MAIL_FROM` est validée chez Brevo. La raison exacte est dans les Logs |
| Payé mais toujours Gratuit | webhook absent ou secret faux | Stripe → webhook → « Tentatives » : une erreur 400 veut dire `STRIPE_WEBHOOK_SECRET` faux |
| Le site met 1 minute à s'ouvrir | Render s'était mis en pause | Normal sur l'offre gratuite. Pour l'éviter, voir cron-job.org plus haut |
