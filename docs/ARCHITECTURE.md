# MySleep — Architecture technique

Ce document répond à la « première mission » : analyse du cahier des charges, architecture définitive, difficultés techniques, outils nécessaires, structure des dossiers et planning.

---

## 1. Analyse du cahier des charges

Ce que tu veux, résumé en une phrase : **depuis Chrome sur ton Chromebook, n'importe où, voir et piloter ton vrai bureau Windows, et pouvoir allumer le PC à distance quand le matériel le permet.**

Contraintes qui pèsent le plus sur l'architecture :

| Contrainte | Conséquence technique |
|---|---|
| Rien à installer sur le Chromebook | Le client est une page web. Le décodage vidéo se fait avec le WebRTC natif de Chrome (décodage matériel H.264 sur Chromebook). |
| PC et Chromebook sur des réseaux différents | Il faut un serveur public qui met les deux en relation (signalisation) et un relais TURN quand la connexion directe échoue. |
| Ne pas ouvrir de ports chez toi | L'agent Windows se connecte **vers** le serveur (connexion sortante). Aucune redirection de port sur ta box. |
| Réseau du lycée potentiellement restrictif | Le relais TURN doit écouter sur **TCP/TLS 443**, le seul port presque toujours ouvert. |
| Ne jamais afficher un faux état | L'état du PC vient uniquement des messages de l'agent (battement de cœur) et du relais de réveil. Sans information, l'interface affiche « NON DISPONIBLE ». |
| PC en Wi-Fi via une clé USB | Le réveil à distance est la partie la plus fragile du projet (voir section 3). |

---

## 2. Architecture définitive

```
                        INTERNET
  ┌──────────────┐                        ┌──────────────────────────────┐
  │  Chromebook  │   HTTPS + WSS (443)    │   Serveur MySleep (VPS)       │
  │  Chrome      │ ─────────────────────► │  • Node.js : site web, API,   │
  │  (MySleep    │                        │    authentification, sessions,│
  │   Web)       │                        │    signalisation WebRTC       │
  └──────┬───────┘                        │  • coturn : STUN + TURN       │
         │                                │    (UDP 3478 + TLS 443)       │
         │  WebRTC (vidéo, son, entrées)  └──────────────▲───────────────┘
         │  chiffré DTLS-SRTP, direct                    │ WSS sortant
         │  ou via TURN si bloqué                        │ (aucun port ouvert)
         │                                 ┌─────────────┴──────────────┐
         └───────────────────────────────► │  CHEZ TOI                   │
                                           │  ┌───────────────────────┐  │
                                           │  │ PC Windows 10         │  │
                                           │  │ MySleep Agent (C#)    │  │
                                           │  └───────────────────────┘  │
                                           │  ┌───────────────────────┐  │
                                           │  │ Relais de réveil      │  │
                                           │  │ (Raspberry Pi, etc.)  │  │
                                           │  │ optionnel, phase 8    │  │
                                           │  └───────────────────────┘  │
                                           └─────────────────────────────┘
```

### A. MySleep Web (client navigateur)
- HTML5, CSS3, JavaScript moderne (modules ES, sans framework : rien à compiler, facile à comprendre).
- `RTCPeerConnection` pour recevoir la vidéo H.264 et le son Opus.
- Un **DataChannel** WebRTC pour envoyer souris et clavier (canal non ordonné pour les mouvements, ordonné pour les clics et touches).
- `getStats()` pour mesurer **réellement** la latence (RTT), le débit et les FPS affichés.
- API Fullscreen + Keyboard Lock (Chrome) pour capturer Alt+Tab, Échap, touche Windows en plein écran. Pointer Lock pour les jeux.

### B. MySleep Agent (Windows, C#)
- **.NET 10 (LTS)**, application en arrière-plan avec icône dans la zone de notification.
- Capture d'écran : **DXGI Desktop Duplication** (rapide, accès direct à l'image dans la carte graphique).
- Encodage vidéo : **H.264 sur la carte graphique** quand le PC en a un (Media Foundation : NVIDIA NVENC, AMD AMF, Intel Quick Sync), sinon **VP8 logiciel** (libvpx) sur le processeur. Les deux sont proposés au navigateur ; l'agent choisit H.264 si Chrome l'accepte et que l'encodeur démarre, et repasse en VP8 sans couper la session si l'encodeur échoue, se bloque 3 s, ou si le navigateur n'arrive à décoder aucune image (il le signale). « Mesures » affiche l'encodeur réellement utilisé. `MYSLEEP_NO_GPU=1` force VP8.
- WebRTC côté C# : bibliothèque **SIPSorcery** (WebRTC en C# pur, compatible Chrome). Image VP8 + son Opus + canal de données (souris, clavier, presse-papiers, fichiers), le tout chiffré DTLS-SRTP de bout en bout.
- Entrées : API Windows `SendInput` (souris absolue, molette, clavier via scancodes).
- Son : capture **WASAPI loopback** (bibliothèque NAudio) puis encodage Opus.
- Démarrage automatique : tâche planifiée « à l'ouverture de session » (configurable).
- Écran de connexion et UAC : une application normale ne les voit pas (bureau sécurisé). Avec l'option de l'installateur, le **service MySleep** (compte SYSTEM) lance un assistant dans la session affichée ; il suit le bureau actif et peut envoyer Ctrl+Alt+Suppr (SendSAS).
- Mises à jour (depuis 0.7.0) : l'agent regarde la dernière version publiée du dépôt GitHub officiel (au démarrage puis toutes les 6 h). Avec le **service**, il l'installe seul, en silence, jamais pendant une session, puis relance l'agent chez l'utilisateur. **Sans le service**, une notification propose « Installer » : un clic, Windows demande son accord administrateur (UAC, impossible à éviter sans service), puis tout se fait seul. Sécurité : l'adresse est écrite dans l'agent (jamais fournie par le site), seuls les fichiers des « releases » du dépôt sont acceptés, l'installateur doit avoir l'empreinte SHA-256 et la taille annoncées par `latest.json` (produit par la compilation automatique), et il reste verrouillé en lecture jusqu'à son lancement depuis un dossier réservé à SYSTEM et aux administrateurs. L'installateur n'est pas signé (Authenticode) : la confiance repose sur HTTPS et le compte GitHub.

### C. Serveur MySleep (Node.js)
- **Node.js 24 LTS**, bibliothèque `ws` pour WebSocket, API HTTP en Node natif + petites dépendances bien connues.
- Authentification : mot de passe haché avec **scrypt** (paramètres OWASP ; Argon2id possible plus tard, quand il sera stable dans Node.js), cookie de session `HttpOnly; Secure; SameSite=Strict`, expiration courte, deuxième facteur TOTP (application d'authentification) recommandé.
- Appareils autorisés : chaque navigateur doit être approuvé une première fois ; liste révocable ; bouton « déconnecter toutes les sessions ».
- Appairage de l'agent : un code à usage unique affiché sur le site, saisi dans l'agent, échangé contre un jeton d'agent stocké chiffré (DPAPI) sur le PC.
- **Ticket de session signé** : quand tu cliques « Se connecter », le serveur émet un ticket signé (Ed25519, valable 60 s). L'agent vérifie la signature avec la clé publique du serveur avant d'accepter quoi que ce soit. Un serveur compromis ou un message forgé sans signature ne peut pas piloter le PC.
- Le serveur ne relaie **que** la signalisation et l'état. Il n'existe aucune commande Windows exposée (pas de « exécuter », pas de « shell »). Les seules entrées acceptées par l'agent sont souris/clavier, et uniquement à l'intérieur d'une connexion WebRTC authentifiée.
- **coturn** sur le même VPS : STUN, TURN UDP 3478, TURN TLS 443 (identifiants TURN temporaires générés par le serveur).

### D. Module de réveil
Voir la section 3 : il dépend entièrement de ton matériel. Côté logiciel :
- l'agent **mesure** les capacités de réveil et les envoie au serveur ;
- le site affiche « Réveil possible / impossible / non vérifié » et la raison ;
- un **relais de réveil** (petit appareil toujours allumé chez toi) se connecte au serveur en sortant, et envoie le paquet magique sur ton réseau local quand tu le demandes.

### F. Application Android (téléphone contrôlé depuis le PC)
- Dossier `android/` : Kotlin + Jetpack Compose, bibliothèque WebRTC (`io.github.webrtc-sdk:android`). APK direct, hors Play Store.
- Même protocole que l'agent Windows : appairage par code (`/api/agent/pair`), WebSocket sortant `/api/agent/ws`, le téléphone est l'« offreur » WebRTC, canaux de données `mysleep` / `mysleep-fast`. `hello.info.platform = 'android'` : le site masque alors le réveil, le son, Ctrl+Alt+Suppr et les fichiers, et affiche Retour / Accueil / Récentes / Notifications (`{t:'nav'}`).
- Image : `MediaProjection` (accord demandé par Android à chaque démarrage du téléphone ; service de premier plan type `mediaProjection`). Un écran immobile ne produit pas d'image : pendant une session, la dernière image est renvoyée toutes les 500 ms (`forceFrame`, avec une heure neuve sinon l'encodeur la jette).
- Contrôle : service d'accessibilité (`dispatchGesture` pour toucher / glisser / appui long, actions globales Retour / Accueil, texte écrit dans le champ sélectionné). Activé par l'utilisateur lui-même ; Android 13+ exige « Autoriser les paramètres restreints » pour une appli installée hors Play Store.
- Sécurité : notification à chaque connexion avec Terminer / Expulser (blocage 10 min), interrupteur « Accepter les connexions », Délier révoque le jeton sur le serveur. http refusé hors version de test.
- iPhone : impossible à contrôler (aucune API iOS ne le permet) ; on peut seulement utiliser le site dans Safari.
- Publication : `.github/workflows/android.yml` compile un APK signé (clé dans les secrets `ANDROID_KEYSTORE_B64` / `ANDROID_KEYSTORE_PASSWORD`) et crée une release `android-…` **non marquée latest** (latest = agent Windows, utilisé par ses mises à jour automatiques). Le site trouve cette release seul : `/download/android`.

### Pourquoi pas autre chose ?
- *Streaming via WebSocket + WebCodecs* : possible, mais TCP ajoute de la latence quand le réseau perd des paquets. On le garde comme **plan C** si WebRTC est totalement bloqué au lycée.
- *Exposer l'agent directement sur Internet* : refusé, contraire à la règle « ne pas ouvrir de ports ».
- *Hébergement gratuit (Render + Neon + Brevo, voir HEBERGEMENT-GRATUIT.md)* : fonctionne pour le site, les comptes, les e-mails et la mise en relation du bureau à distance. Il n'accepte pas de serveur TURN : pour les réseaux très fermés, un petit VPS (~4 à 6 €/mois) reste la solution fiable.

---

## 3. Difficultés techniques

### 3.1 Le réveil à distance avec une clé Wi-Fi USB (difficulté majeure)

Il faut être clair dès maintenant, sans promettre l'impossible :

| Situation du PC | Wi-Fi par clé USB | Câble Ethernet |
|---|---|---|
| **Veille (S3)** | *Peut-être.* Nécessite : pilote supportant WoWLAN, « autoriser ce périphérique à sortir l'ordinateur du mode veille », port USB alimenté en veille. Beaucoup de clés ne le font pas. | Oui, en général. |
| **Veille moderne (S0ix)** | Rare sur un PC fixe. | Oui si supporté. |
| **Hibernation (S4)** | Presque jamais. | Souvent, si le BIOS l'autorise. |
| **Arrêt complet (S5)** | **Non, en pratique.** La clé n'est plus associée à ta box et le port USB n'est généralement plus alimenté. | Oui sur la plupart des cartes mères (option « Wake on LAN » / « Power On by PCI-E » dans le BIOS, et « Démarrage rapide » de Windows désactivé). |

Deuxième obstacle : un paquet magique Wake-on-LAN est un message **local**. Il ne traverse pas Internet tout seul. Il faut donc quelqu'un **sur ton réseau domestique** pour l'envoyer.

**Solutions proposées, de la plus fiable à la moins fiable :**

1. **Câble Ethernet (ou adaptateur CPL) + relais de réveil.** Le PC est branché en filaire à la box (ou via deux boîtiers CPL, ~40 €, si la box est loin). Un Raspberry Pi Zero 2 W (ou un vieux téléphone Android) reste allumé, se connecte au serveur MySleep et envoie le paquet magique. Fonctionne depuis l'arrêt complet. Le PC peut continuer à utiliser la clé Wi-Fi pour Internet.
2. **Prise connectée + option BIOS « Restore on AC Power Loss = Power On ».** On coupe puis rallume la prise à distance : le PC démarre tout seul. Très fiable, ne dépend pas de la carte réseau, aucun câble. À utiliser uniquement quand le PC est vraiment éteint (couper le courant d'un PC allumé peut corrompre des fichiers).
3. **Fonction réveil intégrée à ta box.** Certaines box françaises (Freebox par exemple) peuvent envoyer un paquet magique depuis leur application. Elle ne fonctionne qu'avec un PC en Ethernet.
4. **Montage sur le bouton d'alimentation.** Un ESP32 + optocoupleur branché sur les broches « Power SW » de la carte mère simule un appui. Fiable mais demande du bricolage électronique.
5. **Ne jamais éteindre : veille avec la clé Wi-Fi.** Seulement si les tests de la phase 8 montrent que ta clé le supporte.

L'agent vérifiera automatiquement, en phase 8 :
- `powercfg /a` : états de veille disponibles (S3, S4, veille moderne) ;
- `powercfg /devicequery wake_armed` : périphériques autorisés à réveiller le PC ;
- propriétés de la carte réseau (`Get-NetAdapterPowerManagement`) : WakeOnMagicPacket, WakeOnPattern ;
- type de la carte (USB / PCIe / Ethernet) et état du « Démarrage rapide ».

Le site n'affichera « Réveil possible » que si ces vérifications **et** un test réel de réveil ont réussi.

### 3.2 Réseau du lycée
- Si UDP est bloqué, WebRTC passe par TURN sur TCP/TLS 443 (latence un peu plus élevée, mais ça marche).
- Si l'inspection TLS du lycée casse aussi TURN-TLS, plan C : streaming par WebSocket sécurisé.
- Un filtrage par nom de domaine peut bloquer ton site : utiliser un nom de domaine neutre.
- **Respecte le règlement du lycée** : utiliser MySleep sur leur réseau peut être interdit.

### 3.3 Latence et qualité
- Chaque maillon ajoute du délai : capture (~2 ms), encodage (3 à 10 ms en matériel), réseau (10 à 60 ms), décodage et affichage (~10 ms).
- 1080p60 demande environ 10 à 20 Mbit/s en sortie de ta connexion. Le débit montant de ta box et du Wi-Fi du lycée seront les vraies limites ; l'interface affichera les chiffres mesurés.
- Le PC en Wi-Fi ajoute de la gigue. Le câble Ethernet aide aussi pour le streaming.

**Ce que fait l'agent (0.4.0) pour la latence, mesuré sur banc (1080p animé, liaison simulée 70 ms aller-retour, montée 4 Mb/s) :**
- Encodeur VP8 réglé à la main sur libvpx (`Vp8Encoder`) : débit constant avec une réserve de 0,3 à 0,6 s, aucune image retenue, plusieurs cœurs, vitesse ajustée selon le temps d'encodage mesuré, débit changé à chaud. L'encodeur de SIPSorcery restait bloqué vers 256 kb/s et au réglage le plus lent.
- Paquets perdus renvoyés tels quels à la demande du navigateur (`RtpVideoSender`, NACK), image complète seulement si c'est trop tard (PLI). Avant, une perte figeait l'image jusqu'à la prochaine image complète.
- Extension RTP « playout-delay » à 0 : Chrome affiche chaque image dès qu'elle est décodée (tampon de lecture 0 à 20 ms au lieu de 50 à 110 ms).
- Débit réglé sur le délai mesuré (ping toutes les 250 ms sur un canal sans renvoi) : départ à 2 Mb/s, baisse dès que la file d'attente de la box se remplit, mémoire du débit de saturation. Sous 1,5 Mb/s l'image passe en 720p plutôt que de sauter des images.
- Souris sur un canal de données sans renvoi ni ordre : une perte ne retient jamais les mouvements suivants.
- Résultats clic → image : en local 103 → 54 ms ; liaison 70 ms 184 → 163 ms avec un débit 8 fois plus élevé (image nette) ; avec 2 % de pertes 197 → 177 ms.
- Encodage matériel H.264 (agent 0.6) : `MfH264Encoder` (MFT asynchrone matériel, CBR, faible latence, sans images B, image complète à la demande). Le découpage RTP (RFC 6184, FU-A), la négociation H.264/VP8 et les quatre replis vers VP8 sont testés de bout en bout dans Chromium avec un encodeur H.264 de test ; **l'encodeur Media Foundation lui-même n'a pas pu être exécuté ici** (pas de Windows ni de carte graphique) : seule sa compilation est vérifiée. Le journal de l'agent indique l'encodeur trouvé et tout repli.
- Limite honnête : même avec l'encodage matériel, Parsec garde de l'avance (protocole UDP maison, capture directement en mémoire graphique sans copie vers le processeur). Ici l'image passe encore par le processeur (capture → conversion → encodeur).

### 3.4 Clavier
- Certaines combinaisons (Ctrl+Alt+Suppr, touche Rechercher du Chromebook) ne peuvent pas être capturées par une page web. On ajoute des boutons dédiés dans la barre d'outils.

---

## 4. Logiciels nécessaires sur ton PC Windows

| Outil | Quand | Pourquoi |
|---|---|---|
| **Google Chrome** | Phase 1 | Tester l'interface. |
| **Node.js 24 LTS** (nodejs.org, version « LTS ») | Phase 1 | Lancer le petit serveur de test, puis le serveur MySleep. |
| **Visual Studio Code** | Phase 1 | Lire et modifier les fichiers. |
| **Git for Windows** | Phase 2 | Sauvegarder les versions du projet. |
| **.NET 10 SDK** | Phase 3 | Compiler l'agent C#. |
| **Visual Studio 2022/2026 Community** (charge « Développement .NET Desktop ») *ou* l'extension C# Dev Kit de VS Code | Phase 3 | Écrire et déboguer l'agent. |
| **FFmpeg** (build « shared ») | Phase 5 | Encodage vidéo matériel. |
| **Pilote graphique à jour** (NVIDIA/AMD/Intel) | Phase 5 | Encodeur matériel. |
| **Inno Setup** | Phase 10 | Créer l'installateur. |

Côté Internet : un **VPS Linux** (Ubuntu 24.04) et un **nom de domaine** (~10 €/an), à partir de la phase 4. Jusque-là tout tourne sur ton PC.

---

## 5. Structure des dossiers

La structure à jour est décrite dans le `README.md` à la racine du projet.

---

## 6. Planning réaliste

Estimation pour un projet personnel, à raison de quelques soirées par semaine. Chaque phase se termine par quelque chose que tu peux tester.

| Phase | Contenu | Durée estimée | Test de fin de phase |
|---|---|---|---|
| 1 ✅ | Interface web complète (présentation, connexion, inscription, profil, installation) | 1 semaine | Toutes les pages s'affichent sur Chromebook et sur mobile. La page « bureau à distance » arrivera avec le streaming (phase 5). |
| 2 ✅ | Serveur Node.js + authentification (e-mail, Google, A2F, sessions) | 1 à 2 semaines | Connexion par mot de passe, sessions, déconnexion globale. |
| 3 ✅ | Agent Windows C# (squelette) | 1 semaine | L'agent démarre, s'affiche dans la zone de notification, s'appaire. |
| 4 ✅ | Communication agent ↔ serveur | 1 semaine | Le tableau de bord affiche le **vrai** état du PC. |
| 5 ✅* | Capture + streaming vidéo | 2 à 3 semaines | Tu vois ton bureau dans Chrome. |
| 6 ✅* | Souris et clavier | 1 semaine | Tu pilotes ton PC. |
| 7 ✅* | Son + profils de qualité | 1 à 2 semaines | Tu entends le PC, tu changes de profil. |
| 8 ✅* | Réveil à distance | 1 à 2 semaines (+ matériel) | Diagnostic du matériel, réveil réel testé. |
| 9 ✅* | Optimisation latence, service SYSTEM | 2 semaines | Latence mesurée, accès à l'écran de connexion. |
| 10 (installateur ✅*, hébergement à faire) | Installateur + déploiement | 1 semaine | Installation propre sur le PC, site en HTTPS public. |

Total : environ **3 à 4 mois** de travail régulier. La phase 5 est la plus longue et la plus technique.

\* Vérifié de bout en bout dans Chrome avec un « PC de test » Linux qui utilise le vrai cœur de l'agent (`MySleep.Core` : WebRTC, VP8, Opus, canal de données) : image décodée, souris, clavier, son, presse-papiers, fichiers, limites des offres, réveil (avec de faux agents). Les parties propres à Windows (capture DXGI/GDI, SendInput, son WASAPI, service SYSTEM, diagnostic d'alimentation, installateur) **compilent mais n'ont pas encore été essayées sur un vrai PC Windows**.
