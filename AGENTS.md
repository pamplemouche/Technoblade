# Instructions pour les agents

## Commandes

```bash
swift build                      # tout doit compiler, y compris sur Linux
swift test                       # 39 tests, aucun échec toléré
swift run technoblade --demo     # vérifie la voix locale
python3 tools/ingest_youtube.py --selftest
node --check tools/mineflayer-bridge.js
```

Sans toolchain Swift, seul l'auto-test Python est exécutable.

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
