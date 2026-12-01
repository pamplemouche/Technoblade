# Technoblade — IA de fan, en français, qui joue à Minecraft

Une application macOS (SwiftUI) qui donne la parole à une IA inspirée de la chaîne
YouTube **Technoblade** : elle parle **français**, avec son rythme, son humour
pince-sans-rire et ses obsessions (patates, anarchie, couronne, « Technoblade ne
meurt jamais »). Elle peut aussi **jouer à Minecraft toute seule** : se connecter,
explorer, couper du bois, miner, récolter, se battre, manger, rentrer à la base et
répondre au chat du serveur.

> **Hommage de fan.** Ce projet est une parodie affectueuse, sans affiliation avec
> la famille de Technoblade, YouTube ou Mojang. L'IA ne se fait jamais passer pour
> la personne réelle. Voir [NOTICE.md](NOTICE.md).

---

## Ce que fait le projet

| Brique | Rôle |
| --- | --- |
| `TechnoCore` | Personnalité, génération de répliques, client LLM, protocole Minecraft, agent autonome |
| `TechnoApp` | Application macOS SwiftUI : discussion, réglages serveur, journal de l'agent |
| `TechnoHeadless` | Exécutable `technoblade` : démonstration, chat et jeu autonome sans interface |
| `tools/ingest_youtube.py` | Apprentissage du style à partir des sous-titres YouTube, avec traduction française |
| `tools/mineflayer-bridge.js` | Pont Node/Mineflayer pour une autonomie complète (inventaire, pathfinding) |
| `TechnoMind` | Réseau de neurones (modèle de langage caractère par caractère) + index wiki BM25 |
| `technomind` | Exécutable : entraînement, questions au wiki, évaluation |
| `TechnoServerKit` / `technoserver` | API HTTP locale pour l'app mobile : compte Microsoft, Realms, instructions |
| `mobile/` | Application iPhone **et** Android (Expo / React Native / TypeScript) |
| `tools/build_knowledge.py` | Collecte du wiki Minecraft français et construction du corpus d'entraînement |
| `.github/workflows/build.yml` | Compilation + tests + `.app`, bundles iOS/Android, APK (optionnel) |

## Démarrage rapide

Prérequis : macOS 13+ et Xcode 15+ (ou Swift 5.9+). Sur Linux, tout compile et
tous les tests passent, sauf l'interface graphique.

```bash
swift build                  # compile tout
swift test                   # 76 tests : protocole, monde, pathfinding, voix, agent, esprit, serveur
swift run technoblade --demo
swift run technomind eval    # l'esprit répond à sept questions du wiki
swift run technoserver       # API locale pour l'app mobile (port 8787)
```

### Lancer l'application

```bash
swift run TechnoBlade
# ou, pour un vrai bundle .app :
bash Scripts/package_app.sh release
open dist/Technoblade.app
```

L'application contient trois onglets :

1. **Discussion** — parle au personnage. Sans modèle de langage, il répond avec
   sa voix locale construite à partir du corpus français.
2. **Minecraft** — adresse du serveur, pseudo, version, connexion, démarrage de
   l'autonomie, journal en direct.
3. **Modèle** — point d'accès compatible OpenAI (Ollama, LM Studio, llama.cpp,
   OpenAI…), clé d'API stockée dans le trousseau macOS.

### Jouer en autonomie, sans interface

```bash
swift run technoblade --connect 127.0.0.1:25565 \
    --username Technoblade --mc-version 1.21.1 --seconds 60 \
    --say "Chat, je suis de retour."
```

Le journal s'affiche à la fin : décisions, actions, réussites et échecs.

---

## Apprendre sa façon de parler (YouTube), en français

Le corpus embarqué (`Sources/TechnoCore/Resources/corpus.json`, 135 lignes) est
écrit à la main en français : il sert de base de style, pas de citation.

`tools/ingest_youtube.py` permet de l'enrichir à partir de vidéos :

```bash
# 1. récupérer les sous-titres (yt-dlp si installé, sinon l'API timedtext)
python3 tools/ingest_youtube.py --out corpus_youtube.json \
    "https://www.youtube.com/watch?v=XXXXXXXXXXX"

# 2. traduire en français avec un modèle local, puis fusionner
OPENAI_BASE_URL=http://127.0.0.1:11434/v1 \
TRANSLATE_MODEL=llama3.1 \
python3 tools/ingest_youtube.py --translate --merge --out corpus_youtube.json \
    "https://youtu.be/XXXXXXXXXXX"

# 3. vérifier la logique hors ligne (utilisé en CI)
python3 tools/ingest_youtube.py --selftest
```

Le script ne conserve que des **phrases courtes** (12 à 180 caractères), dédupliquées,
pour apprendre un **style** : rythme, tics de langage, humour. Aucun sous-titre
complet n'est redistribué. Respectez les conditions d'utilisation de YouTube et les
droits des ayants droit.

### Collecte en masse (recherche + métadonnées)

YouTube refuse la récupération de sous-titres aux IP de robots (« Sign in to
confirm you're not a bot »). Le script sait donc aussi **chercher** des vidéos et
lire leurs **métadonnées publiques** (titre, description, chapitres), qui
contiennent déjà des phrases françaises utiles :

```bash
# 40 recherches, 20 vidéos chacune, phrases ajoutées au corpus YouTube
python3 tools/ingest_youtube.py --search "minecraft bedrock ferme à fer" \
    --limit 20 --search-only --append-corpus \
    Sources/TechnoMind/Resources/youtube.txt --marker youtube

# lots de plusieurs requêtes
python3 tools/ingest_youtube.py --queries tools/youtube_queries.txt --limit 20 \
    --search-only --append-corpus Sources/TechnoMind/Resources/youtube.txt
```

Le fichier produit, `Sources/TechnoMind/Resources/youtube.txt`, contient
aujourd'hui **1 883 phrases** issues de 40 thèmes (survie, fermes, redstone,
enchantements, Nether, élevage…). Il est **filtré en français** (mots-clés FR,
accents) et réinjecté automatiquement dans `corpus.txt` par
`tools/build_knowledge.py` : aucune étape manuelle n'est nécessaire avant de
ré-entraîner l'esprit.

Pour embarquer le corpus obtenu dans l'application, remplacez
`Sources/TechnoCore/Resources/corpus.json` par le fichier produit, ou chargez-le
depuis l'onglet « Modèle ».

## L'esprit : un réseau de neurones nourri au wiki Minecraft

Le bot a deux cerveaux, et ils ne font pas le même travail.

| Brique | Fichier | Rôle |
| --- | --- | --- |
| Réseau de neurones | `Sources/TechnoMind/CharLM.swift` | Modèle de langage **caractère par caractère**, écrit à la main (rétropropagation + Adam, sans dépendance) : il apprend la **forme** des phrases |
| Base de connaissances | `Sources/TechnoMind/BM25.swift` | Index BM25 sur les fiches du wiki : il fournit les **faits** |
| Chef d'orchestre | `Sources/TechnoMind/Mind.swift` | Choisit la fiche, la phrase, et décide de citer le wiki ou de laisser parler le réseau |

Chiffres du modèle embarqué (`Sources/TechnoMind/Resources/mind.json`, 156 Ko) :

- 29 418 paramètres : contexte de 8 caractères, plongement de 24, couche cachée
  tanh de 96, 90 symboles connus ;
- entraîné 6 000 pas sur 431 205 caractères, perte **4,50 → 1,93** en 36 s ;
- 727 fiches wiki (446 Ko) : 46 relues à la main, 681 tirées de 87 pages du wiki
  Minecraft français.

Une réponse sourcée ressemble à ceci :

```
D'après le wiki « Pioche en diamant » : Trois diamants et deux bâtons donnent une pioche en diamant.
```

Le champ `source` vaut `knowledge` (wiki), `model` (réseau seul) ou `fallback`.
L'app mobile affiche cette étiquette, pour qu'on sache toujours d'où vient la phrase.

### Reconstruire l'esprit

```bash
# 1. récupérer le wiki (réseau) — ou vérifier le format hors ligne
python3 tools/build_knowledge.py --fetch
python3 tools/build_knowledge.py --selftest

# 2. ré-entraîner le réseau sur le corpus reconstruit
swift build -c release --product technomind
.build/release/technomind train --steps 6000 --out Sources/TechnoMind/Resources/mind.json

# 3. vérifier
swift run technomind eval
```

`tools/build_knowledge.py` fusionne deux sources : `tools/curated_wiki.jsonl`
(fiches françaises vérifiées) et `tools/fetched_wiki.jsonl` (pages du wiki, texte
brut, découpé en fragments de 700 caractères sur des frontières de phrase). Les
fiches vérifiées gagnent en cas de doublon de titre.

### Ce que cette IA n'est pas

C'est un hommage, pas un grand modèle de langage : 29 000 paramètres ne
comprennent rien. Le réseau donne le rythme et l'orthographe, le wiki donne les
recettes et les couches. Le jeu, lui, reste décidé par `AgentBrain` et le
pathfinding : l'esprit ne rend pas le bot meilleur à Minecraft, il rend ses
réponses plus justes et ses phrases plus crédibles.

## L'app iPhone et Android

`mobile/` est une application **Expo / React Native / TypeScript** unique, qui
tourne sur iPhone, Android et dans un navigateur. Elle **est** le bot : l'esprit
(poids + wiki), le client Minecraft Java et l'agent autonome sont embarqués, et
chaque appareil lance **sa propre instance** (identifiant et journal locaux).

```bash
cd mobile && npm install && npx expo start   # Expo Go, ou npm run android / ios
```

Serveur **Java** : aucun serveur intermédiaire, le socket part du téléphone vers
le vôtre (login hors-ligne, donc `online-mode=false`). Quatre onglets :

1. **Partie** — adresse, port, pseudo, version (1.21.4 / 1.21.1 / 1.20.4), puis
   *Lancer le bot sur cet appareil*. Tableau de bord (vie, faim, position,
   action), ordres rapides, journal de session.
2. **Realms** — compte Microsoft par **code d'appareil** (le code s'affiche dans
   l'app, validation sur `microsoft.com/link`), jetons dans le Keychain/Keystore,
   liste des Realms **Bedrock** avec état et joueurs, puis « Jouer ».
3. **Esprit** — questions au cerveau embarqué, réponses identiques à celles du
   cœur Swift, sans réseau.
4. **Appareil** — identifiant de l'installation, nom de l'instance, maintien en
   vie (écran + audio d'arrière-plan), limites d'usage.

### Realms Bedrock : ce qui tourne sur le téléphone

- connexion Microsoft par code d'appareil, jetons dans le Keychain/Keystore ;
- liste des Realms du compte (`pocket.realms.minecraft.net`) ;
- **découverte RakNet en UDP depuis l'appareil** : le bouton *Tester* envoie un
  `Unconnected Ping` au Realm et affiche son annonce (version, protocole, joueurs).

- **connexion RakNet** (MTU, `Connection Request`, accusés ACK/NACK, renvois,
  remise dans l'ordre, fragments) : faite et testée contre un faux serveur RakNet.

La couche de jeu Bedrock (login JWT/X25519/AES-GCM, paquets de jeu) n'est pas
encore écrite : elle demande un vrai serveur pour être validée.

### Realms Bedrock : le pont pour jouer maintenant

Un Realm Bedrock parle **RakNet en UDP** avec une couche Bedrock chiffrée ; ni
React Native ni Expo n'exposent de socket UDP, et `bedrock-protocol` est un
module Node. Le flux est donc : l'app se connecte au compte Microsoft (même
chaîne que `Auth.swift` — Xbox Live puis XSTS d'audience
`https://pocket.realms.minecraft.net/`), liste les Realms du compte et envoie
`{"realm_id": "…"}` à `technoserver`, qui exécute la connexion RakNet via
`tools/bedrock-bridge.js`. L'adresse du pont se règle dans l'onglet Realms.

Le port TypeScript est fidèle au cœur : `src/brain/` reprend `CharLM`, `BM25` et
`Mind`, `src/mc/` reprend `MinecraftClient` et `AgentBrain`. `npm test` vérifie
les deux (mêmes réponses, mêmes paquets) et joue une session complète contre le
faux serveur du dépôt.

> **Realms Bedrock : pont Node.** Le protocole Bedrock (RakNet chiffré) n'est pas
> réécrit en Swift : `Sources/TechnoServerKit/BedrockBridge.swift` lance un petit
> pont Node (`tools/bedrock-bridge.js`, module `bedrock-protocol`) et lui parle en
> **lignes JSON**. Le serveur résout l'adresse du Realm (`GET /realms`), puis
> transmet `{action: "start"}` au pont, qui se connecte en invité, suit les
> entités, mine et marche sur ordre.
>
> ```bash
> cd ~/.technoblade && npm install bedrock-protocol   # une seule fois
> node tools/bedrock-bridge.js --selftest             # 18 événements vérifiés
> node tools/bedrock-bridge.js --ping play.nethergames.org   # ping RakNet
> ```
>
> Sans le module, `technoserver` reste honnête : `/status` renvoie
> `bedrock_realms: false` avec la raison exacte (« Module bedrock-protocol
> absent : npm install bedrock-protocol »). L'API expose aussi
> `POST /bot/action` (`{"action": "walk", "seconds": 3}`, `dig`, `wait`) pour
> piloter le bot à la main depuis l'app ou la console web.

Détails de compilation (Expo Go, APK, EAS, Xcode) : [mobile/README.md](mobile/README.md).

## Console web (Cloudflare Pages)

En plus de l'app mobile, une **console de pilotage** statique est déployée sur
Cloudflare Pages : **<https://technoblade-console.pages.dev>**.

Elle fait la même chose que l'app, dans un navigateur : connexion Microsoft par
code d'appareil, liste des Realms, démarrage du bot, chat avec l'esprit, boutons
d'action (`marcher`, `miner`, `attendre`) et journal en direct (SSE).

```bash
# en local : serveur + console
swift run technoserver --port 8787
python3 -m http.server 8000 --directory console
# puis http://localhost:8000/?server=http://localhost:8787

# déploiement (workflow .github/workflows/console.yml, ou à la main)
npx wrangler pages deploy console --project-name=technoblade-console
```

L'URL du serveur n'est jamais codée en dur : elle vient de `?server=…`, puis du
`localStorage`. Aucun jeton n'est stocké dans la page — l'authentification reste
côté `technoserver`. `console/_headers` applique une CSP stricte
(`script-src 'self'`, pas de script en ligne) et `tools/verify-console.mjs`
vérifie cette règle avant chaque déploiement.

## Le modèle de langage (facultatif)

Sans modèle, l'application fonctionne hors ligne : gabarits par intention +
n-grammes du corpus. Avec un modèle, la personnalité est injectée via un prompt
système (`persona_fr.md`) et l'historique de conversation.

```bash
# Ollama
ollama pull llama3.1
# puis dans l'onglet « Modèle » : http://127.0.0.1:11434/v1, modèle llama3.1

# OpenAI
# URL : https://api.openai.com/v1 — modèle : gpt-4o-mini — clé dans le trousseau
```

Le planificateur d'actions peut aussi utiliser le modèle (option « Planificateur
par modèle de langage ») : il choisit alors entre `gatherWood`, `mineOre`,
`harvestCrops`, `explore`, `fight`, `eat`, `goHome`, `wait` en répondant en JSON.

---

## Comment le bot joue à Minecraft

Deux moteurs interchangeables, derrière le protocole `MinecraftBackend` :

### 1. Client natif Swift (aucune dépendance)

`MinecraftClient` implémente le protocole Java Edition en mode **hors-ligne** :

- handshake, login, compression zlib, phase de configuration (1.20.2+), play ;
- décodage des chunks palettisés (`ChunkDecoder`) et monde voxel (`WorldStore`) ;
- A\* sur les voxels (`Pathfinder`) : marche, saut d'un bloc, chute jusqu'à 3 blocs ;
- déplacements, minage (`block_dig`), attaque, utilisation d'objet, chat non signé,
  confirmation de téléportation, keep-alive ;
- suivi d'entités (apparition, déplacement relatif, téléportation, destruction).

Versions prises en charge : **1.21.4** (769), **1.21.1** (767), **1.20.4** (765).
Les identifiants de paquets proviennent des données de protocole publiques
(PrismarineJS/minecraft-data) et sont regroupés dans `ProtocolProfile.swift`.

Compétences : `gatherWood`, `mineOre`, `harvestCrops`, `explore`, `fight`, `eat`,
`goHome`. Le cerveau (`AgentBrain`) choisit par règles : manger si la faim descend,
se battre si une entité est proche, couper du bois si un arbre est visible, miner un
minerai, récolter, sinon explorer.

### 2. Pont Mineflayer (autonomie complète)

```bash
npm install mineflayer mineflayer-pathfinder
# (facultatif) npm install mineflayer-collectblock mineflayer-pvp
```

Activez « Utiliser le pont Mineflayer » et indiquez le chemin de
`tools/mineflayer-bridge.js`. Le bot Node gère alors l'inventaire, le minage
complet et le pathfinding avancé ; l'application garde la personnalité, le journal
et les décisions.

### Serveur de test

```bash
# Serveur local en mode hors-ligne (pas d'authentification Microsoft)
java -Xmx2G -jar server.jar nogui
# dans server.properties : online-mode=false
```

Le client natif ne gère pas l'authentification Microsoft : utilisez un serveur
`online-mode=false`, ou le pont Mineflayer pour les serveurs en ligne.

### Serveur factice, sans Java

`tools/fake_minecraft_server.py` implémente le protocole 767 (1.21.1) en Python :
il accepte une connexion hors-ligne, envoie deux chunks avec un arbre et répond au
minage. Idéal pour tester l'autonomie sans installer Minecraft :

```bash
python3 tools/fake_minecraft_server.py --port 25599 --seconds 25 &
swift run technoblade --connect 127.0.0.1:25599 --seconds 10
```

Sortie observée : le bot coupe le tronc, mine les trois blocs, écrit une réplique
en français dans le chat et publie son journal. Ce scénario est exécuté par la CI.

---

## Intégration continue

Cinq workflows :

| Workflow | Rôle | Déclencheur |
| --- | --- | --- |
| `build.yml` | compilation Swift, tests, esprit, serveur, données | push, PR |
| `console.yml` | vérifie puis déploie la console sur Cloudflare Pages | `console/**` |
| `ios.yml` | `expo prebuild` + Xcode → **.ipa non signé** | `mobile/**` (push et PR) |
| `android.yml` | `expo prebuild` + Gradle → **APK debug** | `mobile/**` (push et PR) |

Les artefacts `.ipa` et `.apk` sont téléchargeables depuis l'onglet *Actions*
(rétention 14 jours) : l'IPA doit être re-signé (AltStore, Sideloadly) avant
installation sur un iPhone ; l'APK s'installe directement.

`build.yml` lance cinq tâches :

- **core-linux** (image `swift:6.2`) : `swift build`, `swift test`, **compilation
  de l'application macOS, vues SwiftUI comprises** (voir ci-dessous), démonstration
  de la voix, auto-test de l'outil YouTube, session autonome contre le faux serveur ;
- **app-macos** : ce que Linux ne peut pas faire — vrai SwiftUI, compilation
  `-c release`, assemblage de `Technoblade.app` signé et `Technoblade.zip` en
  artefact. Les runners macOS ne sont pas attribués aux dépôts privés sans minutes
  macOS : le job est **conditionné** à la variable de dépôt
  `ENABLE_MACOS_RUNNER=true` (Settings → Secrets and variables → Actions →
  Variables), à un runner auto-hébergé via `MACOS_RUNNER`, ou à
  `bash Scripts/package_app.sh` sur un Mac ;
- **corpus** : validation des JSON, du `Info.plist`, des scripts Python et Node,
  auto-test de la base de connaissances, présence et taille du modèle et du wiki ;
- **mobile** : `npm ci`, `tsc --noEmit`, `npm test` (esprit, protocole, session
  contre le faux serveur, et connexion Microsoft/Realms contre un serveur HTTP
  local), puis `expo export` — les bundles **iOS et Android** sont réellement
  compilés par Metro, plus une version web ; les bundles sont publiés en
  artefact ;
- **pont Bedrock** : `node tools/bedrock-bridge-test.js` rejoue le protocole du
  pont avec un faux module `bedrock-protocol` (18 événements, aucun réseau) ;
- **console** : `node tools/verify-console.mjs` (fichiers, CSP, syntaxe).

La tâche `core-linux` vérifie en plus que l'esprit répond (`technomind eval`) et
que le serveur mobile répond sur `/health`, `/status`, `/instructions`, et refuse
`/realms` sans compte (401).

### Comment les vues compilent sans Mac

`Sources/SwiftUIShim` est une réimplémentation minimale de l'API SwiftUI utilisée
par l'app (`View`, `ViewBuilder`, `Binding`, `@State`, `@StateObject`, `Form`,
`List`, `NavigationSplitView`, modificateurs…). `Package.swift` ne la donne comme
dépendance à `TechnoApp` que **sous Linux** ; sur macOS, c'est le vrai framework
qui est importé.

Résultat : la CI compile et lie l'exécutable `TechnoBlade` à chaque push, donc une
vue cassée fait échouer la CI. Le shim ne rend rien et ne remplace pas macOS : il
vérifie les types, pas le rendu, et le job `app-macos` reste la référence pour le
vrai SwiftUI. Sur Linux, lancer `swift run TechnoBlade` affiche un message qui
renvoie vers l'exécutable `technoblade`.

## Structure

```
Package.swift
Sources/
  TechnoCore/
    Persona/   persona, corpus, n-grammes, voix locale
    LLM/       client compatible OpenAI
    Chat/      moteur de conversation (modèle + repli local)
    Minecraft/ protocole, chunks, monde, pathfinding, client
    Agent/     cerveau, compétences, boucle autonome, pont Mineflayer
    Resources/ corpus.json, persona_fr.md, blocks.json
  TechnoApp/      application SwiftUI macOS
  TechnoServerKit/ serveur HTTP (API de l'app et de la console) + pont Bedrock
  TechnoMind/     réseau de neurones (CharLM), BM25, corpus wiki/YouTube
  TechnoMindCLI/  exécutable technomind (train, ask, eval)
  SwiftUIShim/    sous-ensemble de SwiftUI pour compiler les vues sous Linux
  TechnoHeadless/ exécutable en ligne de commande
Tests/TechnoCoreTests/
console/          console web statique (Cloudflare Pages)
mobile/           app Expo / React Native (iPhone, Android, web)
tools/            ingest_youtube.py, mineflayer-bridge.js, bedrock-bridge.js,
                  build_knowledge.py, verify-console.mjs
Scripts/          package_app.sh
```

## Limites connues

- Client natif : mode hors-ligne uniquement, pas de TLS ni d'authentification Mojang.
- Pas d'inventaire côté natif (le minage ne ramasse pas automatiquement les objets).
- Les identifiants de paquets changent à chaque version majeure : seules les
  versions listées sont prises en charge.
- Le personnage imite un style, pas une personne : il peut dire des bêtises.

## Licence

Code sous MIT (voir [LICENSE](LICENSE)). Le personnage « Technoblade » appartient à
son auteur et à ses ayants droit ; ce dépôt est un hommage non commercial.
