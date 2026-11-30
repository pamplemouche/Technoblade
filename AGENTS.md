# Instructions pour les agents

## Commandes

```bash
swift build                      # tout doit compiler, y compris sur Linux
swift test                       # 76 tests, aucun échec toléré
swift run technoblade --demo     # vérifie la voix locale
swift run technomind eval        # l'esprit doit répondre en citant le wiki
swift run technoserver           # API locale pour l'app mobile (port 8787)
python3 tools/ingest_youtube.py --selftest
python3 tools/build_knowledge.py --selftest
node --check tools/mineflayer-bridge.js
cd mobile && npx tsc --noEmit    # app iPhone/Android
```

Sans toolchain Swift, seuls les auto-tests Python sont exécutables.

Réentraîner l'esprit (le réseau, pas le wiki) :

```bash
swift build -c release --product technomind
.build/release/technomind train --steps 6000 --out Sources/TechnoMind/Resources/mind.json
```

En debug, 6 000 pas prennent ~5 minutes ; en release, 36 secondes. Toujours
réentraîner après un changement de `corpus.txt`.

## Règles d'architecture

- `TechnoCore` doit rester **multi-plateforme** : aucune API Apple-only
  (SwiftUI, Security, Network.framework) hors de `TechnoApp`. Utiliser
  `#if canImport(SwiftUI) && os(macOS)` dans `TechnoApp` pour que
  `swift build` fonctionne sur Linux.
- Réseau : sockets POSIX (`Glibc`/`Darwin`), pas de `NWConnection`.
  HTTP : `URLSession` avec `#if canImport(FoundationNetworking)`.
- Compression : `CZlib` (systemLibrary) ; ne pas ajouter de dépendance externe.
- Le personnage parle **toujours français**. Toute nouvelle réplique passe par
  `TechnoVoice` (gabarits + `TechnoVoice.polish`).
- Garde-fous : pas d'insulte, pas de blague sur des personnes réelles ou des
  tragédies, jamais prétendre être la personne réelle (voir `NOTICE.md`).

## L'esprit (`TechnoMind`)

- `CharLM` n'a **aucune dépendance** (pas d'accelerate, pas de PyTorch) :
  rétropropagation et Adam écrits à la main. Garder ce fichier lisible et testé
  (`CharLMTests`) plutôt que rapide.
- Le réseau apprend la **forme** des phrases, jamais les faits. Un fait ne peut
  venir que de `BM25Index` ; une réponse sourcée commence par
  « D'après le wiki « X » : » et porte `source == .knowledge`.
- Ne jamais répondre avec une affirmation factuelle quand le score BM25 est sous
  le seuil : `Mind` bascule alors sur `model` ou `fallback`.
- Le choix de phrase se fait par **densité** (idf des termes rares / longueur),
  avec comparaison de préfixes de 6 caractères (« reproduisent » ≈ « reproduire »).
  Un simple compte de mots-clés favorise les paragraphes longs : ne pas y revenir.
- Base de connaissances : `tools/curated_wiki.jsonl` (relue à la main) gagne
  toujours sur `tools/fetched_wiki.jsonl` (wiki brut). `wiki.jsonl` est le
  **produit** des deux : ne pas l'éditer à la main, relancer
  `python3 tools/build_knowledge.py --corpus`.

### Piège vérifié : l'API du wiki

`fr.minecraft.wiki/api.php` avec `prop=extracts&explaintext=1` ne renvoie **qu'une
page par requête** (`exlimit` est plafonné à 1 en texte intégral, `max` n'y change
rien). Demander plusieurs titres donne donc un seul extrait et des pages vides :
il faut une requête par page (0,4 s d'attente, user-agent explicite).

## Serveur mobile (`TechnoServerKit`)

- Les jetons Microsoft ne quittent **jamais** le serveur :
  `~/.technoblade/account.json`, permissions `0600`, écrit par `TokenStore`.
  L'app ne reçoit que l'état (`connected`, gamertag).
- Connexion par **code d'appareil** (`/auth/device` puis sondage) : aucun mot de
  passe ne transite, ni par l'app ni par le serveur.
- `HTTPTransport` est un protocole : les tests injectent `FakeTransport` et ne
  touchent jamais le réseau. Ne pas appeler `URLSession` directement dans les
  clients d'authentification.
- Bedrock/Realms : `GET /realms` résout l'adresse, mais jouer en Bedrock exige
  RakNet chiffré (pont gophertunnel). Répondre une erreur explicite
  (`bedrock_realms: false` + raison) au lieu de simuler une connexion.
- CORS `*` est volontaire : la même app tourne dans un navigateur (`expo export
  --platform web`). Ne pas y exposer d'endpoint qui lise un fichier arbitraire.

## Protocole Minecraft

- Les identifiants de paquets sont **vérifiés** contre PrismarineJS/minecraft-data
  et regroupés dans `Sources/TechnoCore/Minecraft/ProtocolProfile.swift`.
  Ne jamais les « corriger » de mémoire : re-télécharger
  `data/pc/<version>/protocol.json` et lire `play.toClient.types.packet`.
- Versions prises en charge : 1.21.4 (769), 1.21.1 (767), 1.20.4 (765).
- Pièges vérifiés : `player_position` (clientbound) envoie `teleportId` **en
  dernier** ; `system_chat` transporte du NBT « anonymous » (pas du JSON) ;
  `chat_message` (serverbound) exige `offset` + 3 octets d'accusés ;
  l'index de section vaut `(y + 64) / 16` et l'index interne `(ly*16 + lz)*16 + lx`.
- Toute modification du protocole doit être couverte par
  `Tests/TechnoCoreTests/LoginFlowTests.swift` (faux serveur TCP) et
  `WorldTests.swift` (chunks palettisés).

## Style

- Commentaires et messages d'erreur en français, code en anglais.
- Pas de dépendance externe sans nécessité absolue.
- Mettre à jour le README si une commande ou un réglage change.

## Application macOS et compilation sous Linux

- `TechnoApp` compile **des deux côtés** : vrai `SwiftUI` sur macOS, et
  `Sources/SwiftUIShim` sous Linux (dépendance conditionnelle dans
  `Package.swift`, `#if canImport(SwiftUI) / #elseif canImport(SwiftUIShim)`).
- Toute nouvelle vue doit donc rester dans le sous-ensemble supporté par le shim.
  Si une API manque, **ajoutez-la au shim** avec la même signature que SwiftUI
  (c'est le contrat) plutôt que de contourner avec `#if os(macOS)`.
- Le shim ne rend rien : il vérifie les types. Le rendu et le bundle `.app`
  relèvent du job `app-macos` (ou d'un Mac).
- Sous Linux, `swift run TechnoBlade` doit afficher « nécessite macOS » et sortir
  avec le code 0 (la CI le vérifie).
