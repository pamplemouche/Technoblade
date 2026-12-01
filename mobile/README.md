# TechnoBlade mobile — iPhone et Android

L'application **est** le bot. Il n'y a plus de serveur intermédiaire : le
cerveau (réseau de neurones + wiki), le client Minecraft et l'agent autonome
sont embarqués, et chaque téléphone lance **sa propre instance**.

```
téléphone (mobile/)  ──socket TCP──▶  serveur Minecraft Java (le vôtre)
   ├── esprit   : CharLM 29 418 paramètres + 1 000 fiches de wiki (assets/)
   ├── protocole: login hors-ligne, 1.21.4 / 1.21.1 / 1.20.4
   └── agent    : mine, se déplace, parle, réagit à la vie et à la faim
```

## Deux façons de rejoindre une partie

| Type de serveur | Compte | Qui se connecte |
| --- | --- | --- |
| Serveur **Java** (le vôtre) | aucun, login hors-ligne | l'application seule |
| Serveur **Bedrock** hors ligne (`online-mode=false`) | aucun | l'application seule |
| **Realm Bedrock** | Microsoft, connecté dans l'app | le pont `technoserver` sur le Wi-Fi |

Onglet **Partie** : serveur Java en `online-mode=false`, le socket part du
téléphone. Onglet **Realms** : connexion Microsoft par code d'appareil, liste des
Realms Bedrock du compte, et « Jouer » qui envoie l'identifiant du Realm au pont.

### Le client Bedrock natif

Le téléphone parle **Bedrock sans pont** vers un serveur hors ligne. Tout est en
TypeScript, sans module natif : `react-native-udp` pour l'UDP, puis les couches
du protocole, dans l'ordre où le serveur les attend.

| Fichier | Rôle |
| --- | --- |
| `src/bedrock/raknet.ts` | MTU, `Connection Request/Accepted`, datagrammes fiables (ACK/NACK, renvois, ordre, fragments) |
| `src/bedrock/frame.ts` | compression zlib et cadre chiffré AES-CTR (compteur continu, jamais réinitialisé) |
| `src/bedrock/crypto.ts` | paire P-384, signatures ES384, dérivation ECDH de la clé de session |
| `src/bedrock/login.ts` | chaîne JWT (identité + peau), lecture du `server_to_client_handshake` |
| `src/bedrock/codec.ts` | encodage des paquets via les schémas `minecraft-data` et l'interpréteur de `protodef` |
| `src/bedrock/nbt.ts` | NBT Bedrock maison (varint et little-endian) — `prismarine-nbt` dépend de `zlib`, interdit en React Native |
| `src/bedrock/client.ts` | la session : `network_settings` → `login` → chiffrement → `play_status` → `start_game` → chat |

Dans l'onglet **Realms**, un champ `hôte:port` ouvre une session : les statuts
défilent (`connecting`, `login_sent`, `encrypted`, `logged_in`, `playing`), les
messages reçus s'affichent et on peut parler. Les Realms restent sur le pont :
ils exigent la chaîne Xbox (jeton XSTS), que ce client hors ligne ne produit pas
encore.

La validation ne repose pas sur des suppositions : le login complet tourne
contre un **serveur de référence** (`bedrock-protocol`, qui vérifie nos chaînes
JWT, dérive les mêmes clés et déchiffre nos paquets), et le NBT est comparé
octet par octet à `prismarine-nbt`. Ces deux comparaisons sont ignorées si les
paquets de référence ne sont pas installés (`npm i -D bedrock-protocol
prismarine-nbt`) — la CI reste verte sans eux.

### Pourquoi les Realms passent encore par un pont

Un Realm Bedrock exige une **chaîne Xbox** : jeton XSTS de l'utilisateur, signé
et présenté au serveur, qui vérifie ensuite l'identité auprès de Microsoft. Ce
client-ci est hors ligne (`online-mode=false`) et ne peut donc pas entrer dans un
Realm. Le téléphone garde ce qu'il fait le mieux — le compte Microsoft, la liste
et le choix du Realm — et le pont `swift run technoserver` exécute la connexion
authentifiée sur l'ordinateur du même Wi-Fi. Détail du pont :
[`../tools/bedrock-bridge.js`](../tools/bedrock-bridge.js).

## Démarrer

```bash
cd mobile
npm install
npx expo start          # Expo Go pour un essai rapide
# ou, pour un vrai binaire :
npm run android         # APK de debug sur un appareil branché
npm run ios             # simulateur / appareil (macOS)
```

Dans l'onglet **Partie**, saisissez l'adresse de votre serveur
(`192.168.1.10`, port `25565`), le pseudo du bot, la version, puis *Lancer le
bot sur cet appareil*. L'onglet **Esprit** répond aux questions sans réseau,
l'onglet **Appareil** montre l'identifiant de l'instance et le maintien en vie.

## Les quatre onglets

1. **Partie** — serveur Java : connexion, tableau de bord (vie, faim, position,
   action), ordres rapides (marcher / miner / attendre) et journal.
2. **Realms** — compte Microsoft par code d'appareil (le code s'affiche dans
   l'app, la validation se fait sur microsoft.com/link), liste des Realms
   Bedrock avec leur état et leurs joueurs, « Jouer » via le pont, adresse du
   pont et son état.
3. **Esprit** — questions au cerveau embarqué. Les réponses sourcées citent la
   fiche du wiki ; hors du wiki, c'est le réseau qui brode.
4. **Appareil** — identifiant propre à l'installation, nom de l'instance,
   maintien en vie, limites d'usage.

### Compte Microsoft : ce qui est stocké

Le flux est identique à celui du serveur Swift (`Auth.swift`) : code d'appareil
demandé à **Live Connect** (`login.live.com/oauth20_connect.srf` — le client
`00000000402b5328` n'existe pas dans Entra ID, qui répondrait
`AADSTS700016`), jeton Microsoft (scope
`service::user.auth.xboxlive.com::MBI_SSL`), puis Xbox Live, puis XSTS
avec l'audience `https://pocket.realms.minecraft.net/` — c'est cette audience qui
ouvre l'API des Realms Bedrock. Le jeton XSTS et le jeton de rafraîchissement
sont rangés par `expo-secure-store` (Keychain iOS, Keystore Android), jamais en
clair dans AsyncStorage. Ils expirent en ~12 h et sont renouvelés sans redemander
de code.

## Maintien en vie (iOS et Android)

iOS suspend une application dès qu'elle passe en arrière-plan : un socket TCP
meurt à ce moment-là. Deux mécanismes l'évitent :

* `expo-keep-awake` garde l'écran allumé tant que le bot tourne ;
* `expo-audio` joue une boucle de silence (`assets/silence.wav`) avec
  `shouldPlayInBackground`, ce qui maintient le processus actif. Côté iOS cela
  s'appuie sur `UIBackgroundModes: audio` (déclaré dans `app.json`), côté
  Android sur un service de premier plan audio.

Le maintien se coupe dès l'arrêt du bot. À savoir : Apple réserve le mode
audio d'arrière-plan aux applications qui ont une raison sonore ; cette
astuce est acceptable pour un projet personnel, pas pour l'App Store.

## Compiler

| Cible | Commande | Ce qu'il faut |
| --- | --- | --- |
| Types | `npm run typecheck` | Node 20+ |
| Tests | `npm test` | Node 20+ et `python3` (faux serveur) |
| Bundles iOS + Android | `npm run build:native` | Node 20+ |
| Version web | `npm run build:web` | Node 20+ |
| APK Android | workflow **android** (`technoblade-android-apk`) | SDK Android + JDK 17 |
| App iOS (.ipa non signé) | workflow **ios** (`technoblade-ios-unsigned`) | runner macOS + Xcode |

La CI exécute `tsc`, `npm test` et `expo export` à chaque poussée
(`.github/workflows/build.yml`), et les workflows `android.yml` / `ios.yml`
produisent des binaires installables — sans secret, sans compte développeur.

## Tests

`npm test` (Vitest, Node) vérifie ce qui compte :

* **esprit** — les sept questions de référence répondent depuis le wiki, la
  fiche exacte gagne sur la variante (« Piston » et non « Piston collant »), et
  les réponses sont identiques à celles du cœur Swift ;
* **protocole** — VarInt, positions compactées, UUID hors-ligne (MD5), NBT des
  composants de chat, trames compressées livrées octet par octet ;
* **session** — le client TypeScript se connecte au faux serveur Python du
  dépôt, parle, mine trois blocs, et l'agent joue seul (il mine et parle sans
  intervention) ;
- **bedrock** — ping RakNet réellement envoyé à un serveur UDP local (annonce
  MCPE, magic, guid, expiration) ;
- **raknet** — handshake complet, datagrammes fiables, fragmentation, renvois et
  remise dans l'ordre, contre un faux serveur RakNet en UDP réel ;
- **codec** — un `login` complet s'encode et se relit (chaîne JWT, champ
  `encapsulated`), un message de discussion fait l'aller-retour ;
- **nbt** — aller-retour des deux variantes, et octets identiques à
  `prismarine-nbt` quand il est installé ;
- **client Bedrock** — réponses aux packs de ressources, passage en jeu sur
  `start_game`, entité signalée sur `player_spawn`, discussion, refus de login ;
- **login Bedrock** — session réelle contre le serveur de référence :
  `network_settings`, login chiffré, `play_status` puis discussion déchiffrée
  par le serveur ;
- **auth** — le flux Microsoft et les Realms Bedrock tournent contre un vrai
  serveur HTTP local : client public et scope, code d'appareil, attente, échange
  XBL puis XSTS (audience Bedrock vérifiée), code expiré, absence de profil Xbox,
  renouvellement, liste des Realms, adresse de jointure, Realm fermé, 401.

## Structure

```
mobile/
├── App.tsx                    coquille : onglets, instance locale
├── assets/
│   ├── mind.json              poids du réseau + vocabulaire (export Swift)
│   ├── wiki.json              1 000 fiches du wiki Minecraft
│   └── silence.wav            boucle de silence pour le maintien en vie
├── src/
│   ├── auth/                  Microsoft (code d'appareil), Realms Bedrock, jetons
│   ├── bedrock/               UDP, RakNet, chiffrement, login, codec, NBT, client
│   ├── brain/                 CharLM, BM25, esprit, répliques (port de Swift)
│   ├── mc/                    protocole, client Java, agent autonome
│   ├── device/                session locale, compte, socket natif, maintien en vie
│   ├── screens/               Partie, Realms, Esprit, Appareil
│   ├── components/ui.tsx      cartes, boutons, champs, badges
│   └── theme.ts               couleurs et espacements
└── tests/                     Vitest : esprit, protocole, session de bout en bout
```

Les assets sont régénérés depuis le cœur Swift :

```bash
python3 tools/export_mobile_assets.py      # mind.json + wiki.json
```
