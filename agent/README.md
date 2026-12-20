# MySleep Agent (Windows)

Programme C# / .NET 10 (WinForms) qui vit près de l'horloge de Windows. Version 0.3 : phases 3 à 9.

> **État honnête** : le cœur réseau (`MySleep.Core` : WebRTC, VP8, Opus, canal de données, canal temps réel) a été vérifié de bout en bout dans Chrome avec un PC de test Linux. Les parties propres à Windows (capture DXGI/GDI, SendInput, son WASAPI, service SYSTEM, diagnostic d'alimentation) **compilent** mais n'ont pas encore été essayées sur un vrai PC Windows. Le journal (`Ouvrir le journal` dans le menu) dira ce qui coince.

## Ce qu'il fait

- **Liaison** : il relie le PC à ton compte avec un code à usage unique (valable 10 minutes) affiché sur la page « Mes PC ».
- **État** : il garde une connexion temps réel avec le site (sinon, un battement HTTP toutes les 30 secondes). Il prévient quand le PC part en veille (« EN VEILLE ») ou quand Windows s'arrête (« HORS LIGNE »).
  - Si le site n'a plus de nouvelles, il affiche « NON DISPONIBLE ». Il n'invente jamais un état.
- **Bureau à distance** (phases 5 à 7) :
  - image de l'écran principal (capture DXGI, repli GDI), encodée en VP8 ;
  - son du PC (WASAPI loopback, jamais le micro), encodé en Opus ;
  - souris (absolue, ou relative en « mode jeu »), molette, clavier par scancodes (AZERTY respecté) ;
  - presse-papiers texte dans les deux sens ;
  - envoi de fichiers (Premium) dans `Téléchargements\MySleep` ;
  - profils Éco 720p / Équilibré 1080p / Fluide 60 i/s / Max (jusqu'à 4K 120, Premium). Si le PC n'arrive pas à suivre, il baisse lui-même les images par seconde ; les vraies valeurs sont affichées dans « Mesures ».
- **Pendant une session** : un bandeau reste affiché sur le PC (« X est connecté à ce PC », bouton Déconnecter). Il n'apparaît pas dans l'image envoyée. Le menu permet aussi de couper la session ou de refuser toute connexion.
- **Réveil à distance** (phase 8) : voir plus bas.
- **Démarrage auto** : il se lance avec Windows (registre de l'utilisateur, sans droits administrateur).
- **Journal** : `%LOCALAPPDATA%\MySleep\logs` (mode service : `%ProgramData%\MySleep\logs`), gardé 7 jours.

## Réveil à distance (phase 8)

L'agent mesure, sans rien promettre :

- les modes de veille du PC et le réveil à heure fixe (API `GetPwrCapabilities`) ;
- si les minuteries de réveil sont autorisées (options d'alimentation) ;
- la carte réseau principale : Wi-Fi ou Ethernet, **USB ou non**, autorisée à réveiller le PC (`powercfg /devicequery wake_armed`).

Deux méthodes, testées pour de vrai depuis la page Mes PC (le PC se met en veille, puis on vérifie qu'il revient) :

- **Réveil programmé** : une tâche Windows « réveiller l'ordinateur pour exécuter cette tâche ». Ne permet pas un réveil à la demande. Programmer une heure est réservé à Premium.
- **Réveil réseau (Wake-on-LAN)** : un **autre PC MySleep allumé sur le même réseau** envoie le paquet magique. Aucun port à ouvrir sur la box. Avec une clé Wi-Fi USB, c'est rarement possible : le test le dira.

« ALLUMER MON PC » n'apparaît qu'après un test réussi. **Un PC complètement éteint ne peut pas être rallumé par MySleep.**

## Mode service (phase 9, option de l'installateur)

Une application normale ne voit pas l'écran de connexion ni les fenêtres UAC. Le **service MySleep** (compte SYSTEM) :

- démarre avant toute session et garde la connexion temps réel ;
- pour chaque session à distance, lance un assistant SYSTEM dans la session affichée, qui suit le bureau actif (connexion, verrouillage, UAC) ;
- peut envoyer **Ctrl+Alt+Suppr** (impossible sans le service : Windows le refuse).

Après la liaison, l'agent confie celle-ci au service (Windows demande une fois l'autorisation administrateur). Le jeton est alors rangé dans `%ProgramData%\MySleep\machine.json`, dossier réservé à SYSTEM et aux administrateurs, et chiffré avec DPAPI « machine ».

## Sécurité

- **Connexions** : uniquement **sortantes et chiffrées** (HTTPS, WSS). Aucun port n'est ouvert sur le PC ni sur la box. L'image et le son passent en WebRTC chiffré de bout en bout (DTLS-SRTP) ; le serveur ne voit pas l'écran.
- **Liste fermée** : l'agent n'accepte que ces messages du site : `welcome`, `ping`, `bye`, `session-start`, `rtc-answer`, `rtc-ice`, `session-end`, `wake-diagnose`, `wake-send`, `wake-schedule`, `wake-test`. Tout autre message est ignoré et noté au journal. **Aucun message ne lance de programme ni de commande Windows.**
- **Sessions** : le serveur n'ouvre une session que pour le compte propriétaire du PC, connecté (session complète, A2F si activée), depuis le site lui-même.
- **Jeton secret** : chiffré avec **DPAPI** (`%APPDATA%\MySleep\agent.json`). Le serveur n'en garde que l'empreinte SHA-256.
- **Retrait** : « Oublier ce PC » sur le site fait refuser le jeton ; l'agent se délie tout seul.

## Compilation

GitHub Actions (`.github/workflows/agent.yml`) compile à chaque modification de `agent/` ou `installer/` :

- `MySleepSetup.exe` : installateur Inno Setup (`installer/MySleepSetup.iss`) ;
- `MySleepAgent.exe` : version sans installation (un seul fichier, .NET inclus) ;

et les publie dans les **Releases** avec leurs empreintes SHA-256. Le site propose alors les liens automatiquement.

À la main, avec le SDK .NET 10 :

```
dotnet publish agent/MySleep.Agent -c Release -r win-x64 --self-contained true -p:PublishSingleFile=true -p:IncludeNativeLibrariesForSelfExtract=true -o publish
```

Commandes de l'exécutable (utilisées par l'installateur et par l'agent) : `--service`, `--install-service`, `--uninstall-service`, `--use-service`, `--leave-service`, `--system-helper`, `--woken`.

## Fichiers

| Fichier | Rôle |
|---|---|
| `MySleep.Core/LiveChannel.cs` | connexion temps réel (WebSocket) avec liste fermée de messages |
| `MySleep.Core/SessionHost.cs` | une session à distance à la fois, demandée par le site |
| `MySleep.Core/RemoteSession.cs` | WebRTC : vidéo VP8, son Opus, canal de données |
| `MySleep.Core/Quality.cs`, `Scaler.cs` | profils de qualité, mise à l'échelle BGRA → I420 |
| `MySleep.Core/FileReceiver.cs` | réception de fichiers (Premium) |
| `MySleep.Agent/Program.cs` | démarrage, modes (agent, service, assistant) |
| `MySleep.Agent/TrayApp.cs` | icône, menu, état, veille et arrêt |
| `MySleep.Agent/Remote/*` | capture DXGI/GDI, SendInput, son WASAPI, bandeau de session |
| `MySleep.Agent/Wake/WakeAgent.cs` | diagnostic, paquet magique, réveil programmé, test |
| `MySleep.Agent/Service/*` | service Windows, assistant SYSTEM, réglages machine |
| `MySleep.Agent/PairForm.cs`, `ServerClient.cs` | liaison et appels HTTPS |
| `MySleep.Agent/SystemInfo.cs` | description du matériel (écrans, processeur, graphique, réseau) |
| `MySleep.Agent/AgentConfig.cs`, `Autostart.cs`, `PixelIcon.cs`, `Log.cs` | réglages, démarrage, icône, journal |
