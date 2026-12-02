# TechnoBlade mobile — iPhone et Android

Application Expo / React Native / TypeScript. Elle embarque trois choses qui,
d'habitude, vivent sur un serveur : le **client Bedrock** (RakNet, chiffrement,
login), la **connexion Realms** (Microsoft, Xbox, Mojang) et le **cerveau**
(wiki + répliques). Aucun ordinateur à lancer à côté.

## Les cinq onglets

| Onglet | Contenu |
| --- | --- |
| **Jouer** | session, journal de l'agent, ordres (marcher, miner, attendre), chat |
| **Bedrock** | compte Microsoft, sections **Realm** et **Serveur** séparées |
| **HUD** | dashboard temps réel : vie, faim, coordonnées, joueurs vus, état PvP/MLG/toile |
| **Esprit** | question libre, réponse sourcée ou aveu honnête |
| **Appareil** | état du maintien en vie en arrière-plan |

L'onglet **HUD** n'est pas la page principale : il lit la même session Bedrock
que l'onglet Bedrock, qui reste monté pendant qu'on le consulte. Aucun second
client n'est créé, et la session n'est pas coupée au changement d'onglet. Les
boutons **Strongholds** et **Carte complète** ouvrent le deep link Chunkbase de
la seed dans le navigateur.

## Rejoindre une partie

### Un Realm (compte Microsoft requis)

1. Bouton **Se connecter avec Microsoft** : code d'appareil affiché à l'écran,
   à saisir sur la page Microsoft. Aucun mot de passe ne passe par l'app.
2. Bouton **Charger** : la liste des Realms du compte s'affiche.
3. Bouton **Jouer** : l'app demande à Mojang une chaîne d'identité signée, puis
   ouvre la session RakNet sur l'adresse donnée par `GET /worlds/{id}/join`.
   L'API Realms attend `XBL3.0 x=<user-hash>;<XSTS>`, pas un `Bearer`.

Sur le web, la session Bedrock ne peut pas ouvrir de socket UDP : utilisez
l'app iOS ou Android. Pour un serveur direct, vérifiez que c'est bien un serveur
**Bedrock** (UDP, souvent 19132) et que le téléphone est sur le même réseau.

Détail des jetons : `src/auth/microsoft.ts` (code d'appareil, Xbox Live, XSTS
deux fois — Realms puis `multiplayer.minecraft.net`) et `src/auth/mojang.ts`
(chaîne signée). La clé publique présentée à Mojang est celle qui signe le jeton
de données du login : `src/screens/Bedrock.tsx` génère la paire **avant** l'appel
et la transmet au client.

### Un serveur hors ligne

Section **Serveur** de l'onglet Bedrock : `hôte:port`. Le serveur doit
être en `online-mode=false` ; le client signe alors lui-même son identité.

## Le cerveau

`src/brain` répond dans cet ordre :

1. **intention** (`dialogue.ts`) : salutation, « parle plus français », identité,
   capacités, politesse, insulte, blague — répliques écrites à la main ;
2. **fiche du wiki** (`bm25.ts`) : si la question partage un mot porteur avec une
   fiche et que le score dépasse le seuil, la réponse cite sa source ;
3. **aveu** : sinon, l'app dit qu'elle n'a pas compris et propose de reformuler.

Il n'y a pas de modèle de langage embarqué : le wiki (1 598 fiches, dont les
tutoriels PvP et Combat du wiki français) et les répliques suffisent, et ils ne
produisent jamais de charabia.

## PvP Bedrock et strongholds

- `src/bedrock/combat.ts` : contrôleur de combat à 20 Hz. Il vise le joueur le
  plus proche, s'approche en sprintant, strafe à trois blocs, saute pour un coup
  critique et frappe à la cadence demandée (20 CPS par défaut, 24 maximum). Il
  lève le bouclier au coup reçu, tire à l'arc à distance et boit une potion avant
  de manger. Le même contrôleur défend contre les monstres à 20 CPS, puis rend le
  travail.
- `src/bedrock/client.ts` : réflexes de survie. Il détecte une chute et pose un
  seau d'eau (MLG) sous lui, et casse la toile d'araignée en sautant latéralement.
- `src/bedrock/live.ts` : télémétrie partagée (vie, faim, coordonnées, joueurs).
  Le HUD la lit sans posséder le client RakNet.
- `src/bedrock/movement.ts` : pas de déplacement avec sprint, saut d'un bloc,
  montée/descente des échelles, lianes et échafaudages, chute contrôlée et refus
  des liquides.
- `src/bedrock/structures.ts` : estimation locale des strongholds Bedrock.
- `src/bedrock/chunkbase.ts` : lien Chunkbase exact
  (`#seed=…&platform=…&x=…&z=…&pois=St`). La seed vient de `start_game`.
- Ordres : `duel`, `pvp 20 cps`, `attaque-le`, `monte`/`grimpe`, `stronghold`, `chunkbase`, `carte du monde`.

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
en dehors des réponses des services Microsoft et Mojang. La suite compte
205 tests actifs et 4 ignorés.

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
│                  client.ts, frame.ts, ping.ts, udp*.ts, uuid.ts,
│                  combat.ts, movement.ts, structures.ts, chunkbase.ts, live.ts
├── brain/         dialogue.ts, mind.ts, bm25.ts, voice.ts, random.ts, index.ts
├── components/    ui.tsx
├── device/        session.ts, account.ts, background*.ts, journal.ts
├── mc/            agent Java Edition (TCP), protocole, NBT
├── screens/       Play, Account, Dashboard, Mind, Device
└── theme.ts
assets/            wiki.json, bedrock/*.json (schémas de paquets)
tests/             205 tests actifs
```

## Limites

- **Pas de rendu 3D** : la session joue (position, chat, ordres) mais n'affiche
  pas le monde.
- **Realm de bout en bout** : les quatre étapes sont codées et testées
  séparément ; la validation finale demande un compte réel et un Realm ouvert.
- **Compte enfant** : refusé par Microsoft (`2148916233`), l'app l'explique.
