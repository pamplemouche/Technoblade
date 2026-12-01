# TechnoBlade mobile — iPhone et Android

Application Expo / React Native / TypeScript. Elle embarque trois choses qui,
d'habitude, vivent sur un serveur : le **client Bedrock** (RakNet, chiffrement,
login), la **connexion Realms** (Microsoft, Xbox, Mojang) et le **cerveau**
(wiki + répliques). Aucun ordinateur à lancer à côté.

## Les quatre onglets

| Onglet | Contenu |
| --- | --- |
| **Jouer** | session, journal de l'agent, ordres (marcher, miner, attendre), chat |
| **Realms** | compte Microsoft, liste des Realms, bouton **Jouer**, serveur hors ligne |
| **Esprit** | question libre, réponse sourcée ou aveu honnête |
| **Appareil** | état du maintien en vie en arrière-plan |

## Rejoindre une partie

### Un Realm (compte Microsoft requis)

1. Bouton **Se connecter avec Microsoft** : code d'appareil affiché à l'écran,
   à saisir sur la page Microsoft. Aucun mot de passe ne passe par l'app.
2. Bouton **Charger** : la liste des Realms du compte s'affiche.
3. Bouton **Jouer** : l'app demande à Mojang une chaîne d'identité signée, puis
   ouvre la session RakNet sur l'adresse donnée par l'API Realms.

Détail des jetons : `src/auth/microsoft.ts` (code d'appareil, Xbox Live, XSTS
deux fois — Realms puis `multiplayer.minecraft.net`) et `src/auth/mojang.ts`
(chaîne signée). La clé publique présentée à Mojang est celle qui signe le jeton
de données du login : `src/screens/Account.tsx` génère la paire **avant** l'appel
et la transmet au client.

### Un serveur hors ligne

Champ « serveur hors ligne » de l'onglet Realms : `hôte:port`. Le serveur doit
être en `online-mode=false` ; le client signe alors lui-même son identité.

## Le cerveau

`src/brain` répond dans cet ordre :

1. **intention** (`dialogue.ts`) : salutation, « parle plus français », identité,
   capacités, politesse, insulte, blague — répliques écrites à la main ;
2. **fiche du wiki** (`bm25.ts`) : si la question partage un mot porteur avec une
   fiche et que le score dépasse le seuil, la réponse cite sa source ;
3. **aveu** : sinon, l'app dit qu'elle n'a pas compris et propose de reformuler.

Il n'y a pas de modèle de langage embarqué : le wiki (1 055 fiches) et les
répliques suffisent, et ils ne produisent jamais de charabia.

## Compiler

```bash
npm install
npx expo start                                   # Expo Go ou simulateur
npx expo prebuild --platform android --no-install
(cd android && ./gradlew assembleDebug)          # APK debug
```

iOS : `npx expo prebuild --platform ios --no-install` puis `xcodebuild` avec
`CODE_SIGNING_ALLOWED=NO` (IPA non signé, à re-signer soi-même). Les deux sont
couverts par la CI.

## Tests

```bash
npx tsc --noEmit
npm test
```

Les tests d'authentification parlent à un **vrai serveur HTTP local** ; les tests
Bedrock vérifient les JWT, les clés et le déchiffrement contre
`bedrock-protocol` (installé seulement en CI, version figée). Rien n'est simulé
en dehors des réponses des services Microsoft et Mojang.

## Compte Microsoft : ce qui est stocké

`src/auth/tokenStore.native.ts` garde le jeton de rafraîchissement et le jeton
XSTS dans `expo-secure-store` (trousseau iOS, Keystore Android). Le jeton Xbox
brut (`xblToken`) est conservé avec le compte : le jeu a besoin d'une seconde
audience XSTS, et le redemander à chaque partie forcerait une reconnexion.

## Maintien en vie

`src/device/background.native.ts` : session audio silencieuse sur iOS, service
avant-plan sur Android. Sans lui, l'OS suspend le processus et la session meurt
au bout d'une minute.

## Structure

```
src/
├── App.tsx
├── auth/          microsoft.ts, mojang.ts, realms.ts, tokenStore*.ts
├── bedrock/       raknet.ts, codec.ts, crypto.ts, ctr.ts, nbt.ts, login.ts,
│                  client.ts, frame.ts, ping.ts, udp*.ts, uuid.ts
├── brain/         dialogue.ts, mind.ts, bm25.ts, voice.ts, random.ts, index.ts
├── components/    ui.tsx
├── device/        session.ts, account.ts, background*.ts, journal.ts
├── mc/            agent Java Edition (TCP), protocole, NBT
├── screens/       Play, Account, Mind, Device
└── theme.ts
assets/            wiki.json, bedrock/*.json (schémas de paquets)
tests/             65 tests
```

## Limites

- **Pas de rendu 3D** : la session joue (position, chat, ordres) mais n'affiche
  pas le monde.
- **Realm de bout en bout** : les quatre étapes sont codées et testées
  séparément ; la validation finale demande un compte réel et un Realm ouvert.
- **Compte enfant** : refusé par Microsoft (`2148916233`), l'app l'explique.
