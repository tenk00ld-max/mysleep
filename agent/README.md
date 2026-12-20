# MySleep Agent (Windows)

Programme C# / .NET 10 (WinForms) qui vit près de l'horloge de Windows. C'est la **phase 3**, première version.

## Ce qu'il fait aujourd'hui

- **Liaison** : il relie le PC à ton compte avec un code à usage unique (valable 10 minutes) affiché sur la page « Mes PC ».
- **État** : toutes les 30 secondes, il dit au site que le PC est allumé. Il prévient aussi quand le PC part en veille (« EN VEILLE ») ou quand Windows s'arrête (« HORS LIGNE »).
  - Si le site n'a plus de nouvelles, il affiche « NON DISPONIBLE ». Il n'invente jamais un état.
- **Démarrage auto** : il se lance avec Windows. Le réglage se trouve dans le registre de l'utilisateur, sans droits administrateur.
- **Journal** : les journaux sont dans `%LOCALAPPDATA%\MySleep\logs` et sont gardés 7 jours.

## Sécurité

- **Connexions** : l'agent fait uniquement des appels **sortants en HTTPS**. Aucun port n'est ouvert sur le PC ni sur la box.
- **Commandes** : il n'exécute **aucune commande** venant de l'extérieur. Le bureau à distance (phases 4 et 5) passera par une session authentifiée.
- **Jeton secret** : le jeton du PC est chiffré avec **DPAPI**. Seul ton compte Windows, sur ce PC, peut le relire.
  - Il est rangé dans `%APPDATA%\MySleep\agent.json`.
  - Le serveur, lui, n'en garde que l'empreinte SHA-256.
- **Retrait** : si tu cliques sur « Oublier ce PC » sur le site, le jeton est refusé. L'agent le détecte et se délie tout seul.

## Compilation

GitHub Actions compile `MySleepAgent.exe` à chaque modification du dossier `agent/` et le publie dans les **Releases** du dépôt. Le workflow est `.github/workflows/agent.yml`. Le site propose alors le lien automatiquement.

Pour compiler à la main, avec le SDK .NET 10 :

```
dotnet publish agent/MySleep.Agent -c Release -r win-x64 --self-contained true -p:PublishSingleFile=true -o publish
```

Le fichier fait environ 50 Mo, car il embarque .NET : rien d'autre à installer sur le PC.

## Fichiers

| Fichier | Rôle |
|---|---|
| `Program.cs` | démarrage, une seule instance à la fois |
| `TrayApp.cs` | icône, menu, battement de cœur, veille et arrêt |
| `PairForm.cs` | fenêtre « Relier ce PC » |
| `ServerClient.cs` | appels HTTPS vers le site |
| `AgentConfig.cs` | réglages et jeton chiffré (DPAPI) |
| `Autostart.cs` | lancement au démarrage de Windows |
| `PixelIcon.cs` | la lune en pixels, dessinée en code |
| `Log.cs` | journal |
