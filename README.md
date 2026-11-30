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
| `.github/workflows/build.yml` | Compilation + tests + `.app` empaquetée sur runner macOS |

## Démarrage rapide

Prérequis : macOS 13+ et Xcode 15+ (ou Swift 5.9+). Sur Linux, tout compile et
tous les tests passent, sauf l'interface graphique.

```bash
swift build            # compile tout
swift test             # 39 tests : protocole, monde, pathfinding, voix, agent
swift run technoblade --demo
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

Pour embarquer le corpus obtenu dans l'application, remplacez
`Sources/TechnoCore/Resources/corpus.json` par le fichier produit, ou chargez-le
depuis l'onglet « Modèle ».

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

`.github/workflows/build.yml` lance trois tâches :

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
- **corpus** : validation des JSON, du `Info.plist` et du script Node.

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
  SwiftUIShim/    sous-ensemble de SwiftUI pour compiler les vues sous Linux
  TechnoHeadless/ exécutable en ligne de commande
Tests/TechnoCoreTests/
tools/            ingest_youtube.py, mineflayer-bridge.js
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
