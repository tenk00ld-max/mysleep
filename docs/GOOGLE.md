# Activer « Continuer avec Google »

1. Va sur https://console.cloud.google.com et crée un projet (par exemple « MySleep »).
2. Menu **API et services → Écran de consentement OAuth** :
   - type d'utilisateur **Externe** ;
   - nom de l'application : MySleep, ton e-mail de contact ;
   - champs d'application : `openid`, `email`, `profile` ;
   - ajoute ton adresse Google dans **Utilisateurs test**.
3. Menu **API et services → Identifiants → Créer des identifiants → ID client OAuth** :
   - type : **Application Web** ;
   - **URI de redirection autorisés** : `http://localhost:3000/auth/google/callback`
     (et plus tard `https://ton-domaine/auth/google/callback` quand le site sera en ligne).
4. Copie l'**ID client** et le **Code secret du client** dans `server/.env` :
   ```
   GOOGLE_CLIENT_ID=xxxxxxxx.apps.googleusercontent.com
   GOOGLE_CLIENT_SECRET=xxxxxxxx
   PUBLIC_URL=http://localhost:3000
   ```
5. Redémarre le serveur. Il doit afficher « Connexion Google : activée ».

Même avec Google, MySleep demande ensuite un pseudo, un mot de passe et la double authentification : un compte Google piraté ne suffit pas pour prendre le contrôle de ton PC.
