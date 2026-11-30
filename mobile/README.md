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
| APK Android | `npx expo run:android` ou le job CI `mobile-android` | SDK Android + JDK 17 |
| App iOS | `npx expo run:ios` ou `eas build -p ios` | Xcode (Mac) ou compte EAS |

La CI (`.github/workflows/build.yml`, job **mobile**) exécute les trois premières
lignes à chaque poussée : les bundles iOS et Android sont réellement compilés par
Metro, ce qui attrape les erreurs de code avant tout téléphone.

Le job **mobile-android** produit un APK debug. Il est désactivé par défaut :
activez-le avec la variable de dépôt `ENABLE_ANDROID_BUILD=true`
(Settings → Secrets and variables → Actions → Variables).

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

## Limite connue : Realms Bedrock

Le serveur **résout** l'adresse d'un Realm, mais jouer en Bedrock demande le
protocole RakNet chiffré (pont gophertunnel). Le serveur répond donc une erreur
explicite, que l'app affiche telle quelle, au lieu de faire croire à une
connexion. Le jeu sur serveur Java, lui, fonctionne.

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
