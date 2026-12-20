# MySleep Premium

## Les offres

| Offre | Prix | Paiement |
|---|---|---|
| Mensuel | 5,99 € / mois | sans engagement |
| Engagement 1 an | 3,99 € / mois | 12 mois minimum (47,88 €) |
| Annuel | 34,99 € / an | en une fois (2,92 € / mois) |

Les limites de chaque offre sont dans `server/src/plans.js`.

| | Gratuit | Premium | Appliqué |
|---|---|---|---|
| PC reliés | 1 | 5 | dès maintenant |
| Couleur Or, avatars Couronne et Mouton d'or | non | oui | dès maintenant |
| Résolution max | 1080p | 4K | avec le bureau à distance |
| Images par seconde max | 30 | 120 | avec le bureau à distance |
| Durée de session | 2 h | sans limite | avec le bureau à distance |
| Transfert de fichiers, relais prioritaire | non | oui | avec le bureau à distance |
| Réveil programmé | non | oui | avec le réveil à distance |

## Avant d'encaisser de l'argent : à lire

- **Statut légal** : vendre un abonnement en France demande un statut, par exemple micro-entreprise. Il faut aussi des CGV, des mentions légales et une politique de confidentialité sur le site.
- **Stripe** exige un titulaire de compte majeur. Un mineur doit passer par un parent ou un responsable légal.
- **Honnêteté** : la page de vente indique ce qui est déjà disponible et ce qui arrivera avec le bureau à distance. Garde-la à jour.

## Brancher Stripe

1. Crée un compte sur stripe.com et reste en **mode test** pour commencer.
2. Dans **Catalogue de produits**, crée le produit « MySleep Premium » avec 3 prix récurrents :
   - 5,99 € par mois ;
   - 3,99 € par mois ;
   - 34,99 € par an.
3. Copie les identifiants `price_…` dans `STRIPE_PRICE_MONTHLY`, `STRIPE_PRICE_COMMIT` et `STRIPE_PRICE_YEARLY`.
4. Dans **Développeurs → Clés API**, copie la clé secrète dans `STRIPE_SECRET_KEY`.
5. Dans **Développeurs → Webhooks**, ajoute l'adresse `https://TON-SITE/api/billing/webhook` avec les événements suivants :
   - `checkout.session.completed` ;
   - `customer.subscription.created` ;
   - `customer.subscription.updated` ;
   - `customer.subscription.deleted`.

   Copie le « secret de signature » dans `STRIPE_WEBHOOK_SECRET`.
6. Dans **Paramètres → Portail client**, active le portail : c'est là que tes clients gèrent leurs factures et leur carte.
7. Sur Render, ajoute ces variables dans **Environment**, puis redéploie (pas à pas complet : [HEBERGEMENT-GRATUIT.md](HEBERGEMENT-GRATUIT.md)).

L'engagement d'un an est appliqué par MySleep : une résiliation pendant l'engagement programme l'arrêt à la fin des 12 mois (`cancel_at`).

## Offrir Premium

Mets des adresses e-mail dans `PREMIUM_EMAILS`, séparées par des virgules, par exemple la tienne. Ces comptes sont Premium sans payer.
