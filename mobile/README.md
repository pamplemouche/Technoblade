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
| **Realm Bedrock** | Microsoft, connecté dans l'app | le pont `technoserver` sur le Wi-Fi |

Onglet **Partie** : serveur Java en `online-mode=false`, le socket part du
téléphone. Onglet **Realms** : connexion Microsoft par code d'appareil, liste des
Realms Bedrock du compte, et « Jouer » qui envoie l'identifiant du Realm au pont.

### Ce que le téléphone fait déjà tout seul

Le transport UDP est embarqué (`react-native-udp` + `src/bedrock/udp.native.ts`) et
le paquet de découverte RakNet est implémenté (`src/bedrock/ping.ts`) : le bouton
**Tester** d'un Realm résout son adresse via Realms, envoie un `Unconnected Ping`
**depuis le téléphone** et affiche l'annonce du serveur (MOTD, version, protocole,
joueurs). C'est la preuve que l'appareil parle bien UDP à un Realm.

**La connexion RakNet est faite** (`src/bedrock/raknet.ts`) : négociation du MTU,
`Connection Request` / `Accepted`, puis datagrammes fiables — numérotation,
accusés ACK/NACK, renvoi sur perte, remise dans l'ordre, découpage des gros
paquets. Le bouton *Tester* va jusqu'au bout : ping, puis connexion, et affiche le
MTU négocié. Neuf tests la valident contre un faux serveur RakNet en UDP réel
(`tests/raknet.test.ts`) : ordre des messages du handshake, magic et guid sur le
fil, paquet dans les deux sens, fragmentation/recomposition, renvoi quand l'accusé
se perd (sans doublon), remise dans l'ordre quand deux paquets arrivent à
l'envers.

Ce qui reste pour jouer sans pont : le login Bedrock (chaîne JWT signée ES384,
échange X25519, AES-256-GCM) et les paquets de jeu. Cette couche demande un vrai
serveur Bedrock pour être validée ; elle n'est pas écrite, et l'app le dit au lieu
de faire semblant.

### Pourquoi Bedrock passe par un pont

Un Realm Bedrock parle **RakNet en UDP**, plus une couche Bedrock chiffrée ; ni
React Native ni Expo ne fournissent de socket UDP, et `bedrock-protocol` (le
module qui sait le faire) est un module Node. Le téléphone garde donc ce qu'il
fait le mieux — le compte Microsoft, la liste et le choix du Realm — et le pont
`swift run technoserver` exécute la connexion RakNet sur l'ordinateur du même
Wi-Fi. Détail du pont : [`../tools/bedrock-bridge.js`](../tools/bedrock-bridge.js).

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

Le flux est identique à celui du serveur Swift (`Auth.swift`) : jeton Microsoft
(scope `service::user.auth.xboxlive.com::MBI_SSL`), puis Xbox Live, puis XSTS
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
│   ├── bedrock/               UDP, RakNet (handshake, ACK, ordre, fragments)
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
