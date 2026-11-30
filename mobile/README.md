# TechnoBlade mobile — iPhone et Android

Une seule application Expo / React Native / TypeScript pour les deux plateformes
(et pour le navigateur). Elle **pilote** le bot : le compte Microsoft, les jetons
et la session Minecraft restent sur l'ordinateur, dans `technoserver`.

```
téléphone (mobile/)  ──HTTP──▶  technoserver (ordinateur)  ──▶  Minecraft Java
                                        │
                                        └── Microsoft / Realms
```

## Démarrer

```bash
# 1. le serveur, sur l'ordinateur
swift run technoserver --port 8787

# 2. l'application
cd mobile
npm install
npx expo start          # puis scanner le QR code avec Expo Go
```

Le téléphone et l'ordinateur doivent être sur le **même réseau Wi-Fi**. Dans
l'app, l'adresse du serveur se règle dans le bandeau rouge quand il est
injoignable, ou au build :

```bash
EXPO_PUBLIC_SERVER_URL=http://192.168.1.10:8787 npx expo start
```

Si le téléphone ne joint rien : autorisez le port 8787 dans le pare-feu, et
vérifiez avec `curl http://<ip-de-l-ordinateur>:8787/health` depuis un autre
appareil.

## Compiler

| Cible | Commande | Ce qu'il faut |
| --- | --- | --- |
| Vérification des types | `npx tsc --noEmit` | Node 20+ |
| Bundles iOS + Android | `npx expo export --platform ios --platform android` | Node 20+ |
| Version web | `npx expo export --platform web` | Node 20+ |
| APK Android | workflow **android** (artefact `technoblade-android-apk`) | SDK Android + JDK 17 |
| App iOS (.ipa non signé) | workflow **ios** (artefact `technoblade-ios-unsigned`) | runner macOS + Xcode |
| APK Android (local) | `npx expo run:android` | SDK Android + JDK 17 |
| App iOS (local) | `npx expo run:ios` ou `eas build -p ios` | Xcode (Mac) ou compte EAS |

La CI (`.github/workflows/build.yml`, job **mobile**) exécute les trois premières
lignes à chaque poussée : les bundles iOS et Android sont réellement compilés par
Metro, ce qui attrape les erreurs de code avant tout téléphone.

Deux workflows produisent des binaires installables, sans secret ni compte
développeur :

* **android.yml** — `expo prebuild` puis `./gradlew assembleDebug` sur
  `ubuntu-24.04` ; l'APK debug est publié en artefact (14 jours). Il s'installe
  directement sur un téléphone Android.
* **ios.yml** — `expo prebuild`, `pod install`, `xcodebuild` avec
  `CODE_SIGNING_ALLOWED=NO` sur `macos-15`, puis empaquetage `Payload/…app`
  en `.ipa`. Le fichier n'est **pas signé** : AltStore, Sideloadly ou Xcode le
  re-signent avec votre certificat avant installation.

Les deux se déclenchent sur `mobile/**` et par `workflow_dispatch` (bouton
*Run workflow*).

## Les quatre onglets

1. **Instructions** — discussion avec l'esprit (`POST /instructions`). Le badge de
   chaque réponse dit d'où vient la phrase : `wiki`, `réseau` ou `repli`.
2. **Compte** — connexion Microsoft par code d'appareil. L'app affiche un code,
   vous le saisissez sur le site officiel, le serveur interroge Microsoft et
   enregistre le jeton dans `~/.technoblade/account.json` (permissions `0600`).
   Aucun mot de passe ni jeton ne vit dans l'application.
3. **Realm** — liste des Realms (`GET /realms`), choix du royaume, démarrage du
   bot (`POST /bot/start`). Un serveur Java se donne en `adresse:port`.
4. **Statut** — état du bot, du compte, de l'esprit, journal en direct
   (`GET /logs?after=`).

## Realms Bedrock

Le serveur résout l'adresse du Realm, puis délègue la connexion au pont Node
(`tools/bedrock-bridge.js`, module `bedrock-protocol`) qui parle RakNet chiffré.
Côté app, rien ne change : `POST /bot/start {realm_id}` démarre le bot, et
`POST /bot/action` permet de le piloter (`walk`, `dig`, `wait`).

Le pont demande une installation unique sur la machine du serveur :

```bash
cd ~/.technoblade && npm install bedrock-protocol
```

Sans elle, `/status` renvoie `bedrock_realms: false` avec la raison exacte et
l'app l'affiche telle quelle : le serveur ne simule jamais une connexion.

## Structure

```
mobile/
├── App.tsx                 coquille : onglets, adresse du serveur, état global
└── src/
    ├── api.ts              client typé de l'API technoserver
    ├── storage.ts          mémorisation de l'adresse du serveur
    ├── theme.ts            couleurs et espacements
    ├── components/ui.tsx   cartes, boutons, champs, badges
    └── screens/            Instructions, Account, Realms, Status
```
