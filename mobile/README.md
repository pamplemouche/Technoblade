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
   lit `GET /worlds/{id}/join`. Un Realm `DEFAULT` s'ouvre en RakNet ; un Realm
   `NETHERNET_JSONRPC` passe par le WebSocket de signaling Xbox (jeton des
   services Minecraft + TURN). `NETHERNET` (legacy) utilise
   `/ws/v1.0/signaling/{id}`, des messages JSON plats et une offre sans trickle ;
   son jeton doit porter `mc-signaling-usewebsockets`. L'API Realms attend
   `XBL3.0 x=<user-hash>;<XSTS>`, pas un `Bearer`. Si le Realm dort (`CLOSED`),
   `/join` répond `503` (ou un corps vide) pendant que l'instance démarre :
   l'app réessaie jusqu'à 12 fois, avec `Retry-After` (5 s par défaut), et
   journalise en direct dans **Session Bedrock**
   `Réveil du Realm (503), nouvelle tentative dans Xs...` au lieu d'échouer
   immédiatement.

Sur le web, la session Bedrock ne peut pas ouvrir de socket UDP ni le module
WebRTC natif : utilisez l'app iOS ou Android.

Détail des jetons : `src/auth/microsoft.ts` (code d'appareil, Xbox Live, XSTS
deux fois — Realms et `multiplayer.minecraft.net`) et `src/auth/mojang.ts`
(chaîne signée). Le XSTS multiplayer porte `xid` (XUID) et `gtg` (Gamertag) ;
s'ils manquent, l'app interroge `profile.xboxlive.com` puis persiste les deux
dans le compte. La clé publique présentée à Mojang est celle qui signe le jeton
de données du login : `src/screens/Bedrock.tsx` génère la paire **avant** l'appel
et la transmet au client.

### Un serveur direct (RakNet ou NetherNet)

Section **Serveur** de l'onglet Bedrock : `hôte:port`. Le transport est détecté
automatiquement :

1. **RakNet** (UDP, souvent 19132) : ping `Unconnected Ping`, puis session
   habituelle. Un serveur `online-mode=false` accepte l'identité auto-signée.
2. **NetherNet** (Bedrock 26.60+, WebRTC) : si RakNet ne répond pas, le client
   sonde `GET /v1/join` en HTTP puis en HTTPS. Une réponse 2xx confirme NetherNet ;
   sur Aternos, le port est 19132. Il faut alors un
   compte Microsoft, car l'offre SDP porte une assertion `a=identity` signée par
   le jeton multiplayer des services Minecraft. La réponse du serveur est
   vérifiée (JWT ES384 + empreintes DTLS) avant d'être donnée à WebRTC.
   En HTTP simple, l'app demande une confirmation de l'empreinte (TOFU).

NetherNet utilise `react-native-webrtc` : il faut une **development build**
(`npx expo run:ios` / `npx expo run:android`), pas Expo Go. Le plugin
`@config-plugins/react-native-webrtc` est déclaré dans `app.json`.

Le transport retenu est affiché dans la session (`RakNet` ou `NetherNet`).

Sur iOS, le socket UDP est lié explicitement à `0.0.0.0` (`AF_INET`) et le
handshake RakNet démarre avec un MTU de 1400, puis retente à 1200 si le premier
datagramme ne reçoit pas de `0x06`. Le détail de session affiche les paquets
`0x05`/`0x06`/`0x07`/`0x08` reçus et envoyés, ce qui rend un timeout ou un
`0x15`/`0x19` du serveur visible dans l'UI. Le `0x07` reprend le MTU exact du
`0x06` (plafonné à 1400) et n'ajoute le cookie de sécurité + `clientSupportsSecurity`
que si le serveur l'a annoncé. Le `0x07` fait exactement 34 octets sans sécurité
et 39 avec ; il n'est jamais complété au MTU. Si aucun `0x06` ou `0x08` n'arrive,
le mode `auto` bascule sur NetherNet avec l'identité Xbox signée au lieu
d'abandonner sur une erreur RakNet `0x8`. Le timeout inclut le dump hexadécimal
du `0x06` reçu et du `0x07` envoyé.

### Trame `0xFE` et compression

Avant `network_settings` (`0x8F`), le lot `0xFE` est lu brut : chaque
sous-paquet est préfixé par sa longueur VarInt. `request_network_settings`
(`0xC1`) utilise le protocole exact du `UnconnectedPong` (`0x1C`), pas la
version du schéma embarqué. Après `0x8F`, le client lit le seuil (`uint16LE`) et
l'algorithme (`0x00` deflate/zlib, `0x01` snappy, `0xFF` none), puis retire
l'octet d'algorithme du lot avant de lire les VarInt. Le `0x8F` moderne peut
s'arrêter après 6 octets : les champs de throttle absents valent `false`/`0`.
Toutes les vues binaires sont bornées (`byteOffset`/`byteLength`) et une erreur
de décodage indique l'identifiant du paquet, les offsets et les 16 premiers octets.
Un plafond de 8 Mo s'applique aux sous-paquets VarInt, aux sorties de
décompression et aux réassemblages RakNet ; les définitions statiques
(`BiomeDefinitionList`, `CreativeContent`, `CraftingData`, `TrimData`,
`AvailableActorIdentifiers`) sont ignorées avant tout décodage JS.

NetherNet utilise le même lot de sous-paquets, mais **sans l'en-tête `0xFE`**
de RakNet : le DTLS du canal WebRTC protège déjà la session. `0xC1` part dès
l'ouverture du `ReliableDataChannel`, avant même que `connect()` ne rende ; la
compression annoncée par `0x8F` ne s'applique qu'après sa réception. Une
fermeture du canal journalise l'état `ice`, `pc`, `sctp` et le motif fourni par
le pair.

Le journal de session trace désormais les étapes NetherNet (ouverture du
WebSocket, TURN, `CONNECTREQUEST`/`CONNECTRESPONSE`, candidats ICE, état WebRTC)
et les identifiants Bedrock utiles (`0xC1`, `0x8F`, login, `start_game`,
`player_auth_input` une fois, corrections). Une panne cesse donc d'être un
« canal fermé » sans contexte.

Un `ConnectedPing` RakNet (`0x00`, 9 octets) peut arriver encapsulé dans la
couche fiable, notamment sur CubeCraft. Il est filtré avant le décodeur `0xFE`
et reçoit un `ConnectedPong` (`0x03`) avec le `pingTime` renvoyé tel quel ; il
n'est jamais traité comme une trame de jeu illisible.

`ConnectionRequestAccepted` peut annoncer moins de 20 adresses internes
(CubeCraft en envoie 10) : le nombre est déduit du reste du paquet. Les trames
RakNet fragmentées (`0x10`) sont stockées par `splitID`, réassemblées dans
l'ordre `splitIndex`, et livrées seulement une fois complètes.

Le login utilise le protocole exact annoncé par `UnconnectedPong`, pas celui du
schéma embarqué. L'UUID de `extraData.identity` est normalisé en RFC-4122 v4 et
`XUID` est toujours une chaîne. La chaîne Mojang est validée (`extraData`
présent, UUID valide, racine en tête) avant d'être envoyée.

Pour les Realms et NetherNet, la cible est le protocole **2259** (`0x000008d3`,
Bedrock **1.26.70**) : `request_network_settings` (`0xC1`), le login (`0x01`),
l'en-tête `Client-Version` des requêtes Realms et le `GameVersion` du jeton
`ClientData` l'annoncent. Un `PlayStatus` (`0x02`) est journalisé en clair dans
**Session Bedrock** (`PlayStatus 1 = LOGIN_FAILED_CLIENT (version client
obsolète)`) au lieu d'un code hexadécimal seul.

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
- `src/bedrock/client.ts` : la boucle `player_auth_input` (`0x90`) envoie un
  paquet toutes les 50 ms, avec un `tick` incrémental, même sans chunk connu.
  La marche d'ordre est à ~0,22 bloc/tick ; le combat garde le sprint. Chaque
  tick publie `onMove` pour la carte Session et le HUD.
- `src/bedrock/structures.ts` : estimation locale des strongholds Bedrock.
- `src/bedrock/chunkbase.ts` : lien Chunkbase exact
  (`#seed=…&platform=…&x=…&z=…&pois=St`). La seed vient de `start_game`.
- Ordres : `duel`, `pvp 20 cps`, `attaque-le`, `monte`/`grimpe`, `stronghold`, `chunkbase`, `carte du monde`.

## Compiler

```bash
npm install
# Hermes : react-native-get-random-values est importé en ligne 1 de index.js
# (polyfill crypto.getRandomValues pour @noble/curves). Reconstruire l'app native
# après l'ajout du module.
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
279 tests actifs et 4 ignorés (283 avec le serveur de référence `bedrock-protocol`).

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
tests/             279 tests actifs
```

## Limites

- **Pas de rendu 3D** : la session joue (position, chat, ordres) mais n'affiche
  pas le monde.
- **Realm de bout en bout** : les quatre étapes sont codées et testées
  séparément ; la validation finale demande un compte réel et un Realm ouvert.
- **Compte enfant** : refusé par Microsoft (`2148916233`), l'app l'explique.
