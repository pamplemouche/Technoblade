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

## Pourquoi hors-ligne plutôt qu'un compte Microsoft

Le protocole « hors-ligne » ne demande ni compte ni jeton : le bot choisit un
pseudo et se connecte. Il faut donc un serveur configuré avec
`online-mode=false` — le vôtre, en réseau local ou hébergé. C'est aussi ce qui
rend l'application autonome : rien à installer ailleurs, rien à synchroniser.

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

## Les trois onglets

1. **Partie** — connexion, tableau de bord (vie, faim, position, action),
   ordres rapides (marcher / miner / attendre) et journal de la session.
2. **Esprit** — questions au cerveau embarqué. Les réponses sourcées citent la
   fiche du wiki ; hors du wiki, c'est le réseau qui brode.
3. **Appareil** — identifiant propre à l'installation, nom de l'instance,
   maintien en vie, limites d'usage.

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
  intervention).

## Structure

```
mobile/
├── App.tsx                    coquille : onglets, instance locale
├── assets/
│   ├── mind.json              poids du réseau + vocabulaire (export Swift)
│   ├── wiki.json              1 000 fiches du wiki Minecraft
│   └── silence.wav            boucle de silence pour le maintien en vie
├── src/
│   ├── brain/                 CharLM, BM25, esprit, répliques (port de Swift)
│   ├── mc/                    protocole, client Java, agent autonome
│   ├── device/                session locale, socket natif, maintien en vie
│   ├── screens/               Partie, Esprit, Appareil
│   ├── components/ui.tsx      cartes, boutons, champs, badges
│   └── theme.ts               couleurs et espacements
└── tests/                     Vitest : esprit, protocole, session de bout en bout
```

Les assets sont régénérés depuis le cœur Swift :

```bash
python3 tools/export_mobile_assets.py      # mind.json + wiki.json
```
