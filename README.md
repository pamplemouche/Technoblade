# Technoblade — IA de fan, en français, qui joue à Minecraft

Une application **iPhone et Android** qui donne la parole à une IA inspirée de la
chaîne YouTube **Technoblade** : elle parle **français**, avec son rythme et son
humour pince-sans-rire, elle répond sur Minecraft à partir d'un wiki embarqué, et
elle **joue** : elle se connecte à un serveur Bedrock ou à un **Realm**, puis
explore, mine, farme et répond au chat.

Tout tourne **dans le téléphone**. Aucun serveur à lancer, aucun pont, aucune
clé d'API : le wiki, le client Bedrock (RakNet, chiffrement, login) et les
répliques sont dans le binaire de l'application.

> **Hommage de fan.** Projet parodique, sans affiliation avec la famille de
> Technoblade, YouTube ou Mojang. L'IA ne se fait jamais passer pour la personne
> réelle. Voir [NOTICE.md](NOTICE.md).

---

## Ce que fait l'application

| Écran | Rôle |
| --- | --- |
| **Jouer** | session Minecraft, journal de l'agent, ordres (marcher, miner, attendre), chat |
| **Realms** | compte Microsoft par code d'appareil, liste des Realms, bouton **Jouer**, serveur hors ligne ; l'agent prend la main dès le spawn |
| **Esprit** | pose une question : réponse sourcée par le wiki, ou aveu honnête |
| **Appareil** | maintien en vie en arrière-plan, état de la session |

| Module | Rôle |
| --- | --- |
| `mobile/src/brain` | intentions écrites à la main + recherche BM25 dans le wiki |
| `mobile/src/bedrock` | client Bedrock natif : RakNet fiable, NBT, protodef, AES-256-CTR, login |
| `mobile/src/auth` | Microsoft (code d'appareil), XSTS, chaîne Mojang, API Realms |
| `mobile/src/agent` | **cerveau autonome** : politique de jeu commune, boucle de décision, journal |
| `mobile/src/mc` | agent Java Edition (TCP) et son protocole |
| `mobile/src/device` | session locale, journal, maintien en vie |
| `content/wiki.jsonl` | base de connaissances (une fiche par ligne) |
| `tools/` | construction et export de cette base |

## Démarrage

```bash
cd mobile
npm install
npx expo start          # QR code pour Expo Go, ou simulateur
npm test                # 65 tests
npx tsc --noEmit
```

Compiler l'APK (debug, installable sans Play Store) ou l'IPA non signé :

```bash
npx expo prebuild --platform android && (cd android && ./gradlew assembleDebug)
npx expo prebuild --platform ios     && xcodebuild -workspace ios/*.xcworkspace \
    -scheme Technoblade -configuration Release CODE_SIGNING_ALLOWED=NO
```

Les deux tournent aussi en CI (`.github/workflows/android.yml`, `ios.yml`).

## L'esprit : des faits, pas du charabia

Deux couches, dans cet ordre :

1. **Intentions** (`brain/dialogue.ts`) — salutation, demande de langue, identité,
   capacités, politesse, insulte, blague. Réponses écrites à la main, en français
   correct. C'est ce qui répond à « parle plus français » par une phrase, et non
   par une fiche tirée au hasard.
2. **Faits** (`brain/bm25.ts`) — une fiche du wiki, choisie au score, et seulement
   si la question partage un mot *porteur* avec elle. La réponse cite sa source :
   « D'après le wiki « Piston » : … ».

Si rien ne correspond, l'application **le dit** (« je n'ai pas compris, précise le
sujet ») au lieu d'inventer. Il n'y a volontairement plus de modèle de langage
caractère par caractère : il produisait du texte illisible.

Posez par exemple : « comment fabriquer une pioche en pierre », « où trouver du
diamant », « combien de blocs pousse un piston ».

## Rejoindre un vrai Realm

Quatre étapes, toutes dans le téléphone :

1. **Code d'appareil** sur `login.live.com/oauth20_connect.srf` — le client public
   `00000000402b5328` est un client Live Connect ; le point d'entrée Entra ID ne
   le connaît pas (`AADSTS700016`).
2. **XSTS deux fois** : audience `https://pocket.realms.minecraft.net/` pour l'API
   des Realms, audience `https://multiplayer.minecraft.net/` pour le jeu.
3. **Chaîne signée par Mojang** : `POST multiplayer.minecraft.net/authentication`
   avec l'en-tête `XBL3.0 x=<uhs>;<xsts>` et notre clé publique P-384.
4. **RakNet + login** vers l'adresse donnée par `POST /worlds/{id}/join` : la
   chaîne remplace le jeton auto-signé, le jeton de données reste signé par la
   clé présentée à l'étape 3.

Un serveur **hors ligne** (`online-mode=false`) ne demande rien de tout ça : le
champ « serveur hors ligne » de l'écran Realms suffit.

## La base de connaissances

```bash
python3 tools/build_knowledge.py --fetch     # récupère le wiki français (réseau)
python3 tools/build_knowledge.py --selftest  # vérifie le format, hors ligne
python3 tools/build_knowledge.py --corpus    # régénère content/wiki.jsonl
python3 tools/export_mobile_assets.py        # recopie vers mobile/assets/wiki.json
python3 tools/export_mobile_assets.py --check
```

`content/wiki.jsonl` est le **produit** de `tools/curated_wiki.jsonl` (fiches
relues à la main) et `tools/fetched_wiki.jsonl` (wiki brut). Ne pas l'éditer à la
main : relancer la construction. La CI vérifie que l'asset embarqué est à jour.

## Autonomie en jeu

L'agent joue seul dès qu'une session est ouverte : il décide toutes les 1,5 s et
agit sur le monde par paquets de jeu (`player_auth_input`), pas par triche.

| Priorité | Déclencheur | Action |
| --- | --- | --- |
| 1 | monstre hostile à moins de 6 blocs | frappe |
| 2 | vie < 5 | repli, le dit dans le chat |
| 3 | nourriture (Java) / toutes les 2 min (Bedrock) | mange |
| 4 | — | exécute l'objectif en cours (`mine du fer`, `coupe du bois`…), sinon mine et explore |

Le bouton **Reprendre la main** coupe l'agent sans fermer la session. Le journal
de l'écran Realms montre ses dernières décisions.

- **Java Edition** (`src/mc/agent.ts`) : déplacement, minage, frappe.
- **Bedrock** (`src/bedrock/agent.ts`) : mêmes décisions, traduites en paquets
  Bedrock modernes — entrées joueur à 20 Hz, `start_break`/`stop_break`,
  `inventory_transaction` (attaque, repas), `player_hotbar`, `respawn`.
- Bedrock ne transmet **pas** la satiété : l'agent mange périodiquement au lieu
  d'attendre d'avoir faim.

### Voir la carte

Le client Bedrock décode le terrain (`src/bedrock/chunk.ts`) : chaque
`level_chunk` est lu en sous-chunks de 16×16×16, palettes NBT ou « runtime »,
indices tassés en mots de 32 bits. Les identifiants sont traduits en noms par
`item_registry`, donc l'agent connaît `minecraft:iron_ore` et pas seulement
« bloc 4021 ».

```
level_chunk ──► chunk.ts ──► BedrockWorld (blocs indexés, sections compactées)
item_registry ─────┘              │
                                  ├─ blockNameAt / solidAt   (voir)
                                  ├─ nearestBlock            (chercher)
                                  └─ findPath (A*)           (aller)
```

Ce que ça change en jeu :

- **il vise vraiment** : `dig` choisit la face du bloc tournée vers lui, l'oriente
  (yaw/pitch), envoie `start_break`, signale la casse à chaque tick, puis
  `stop_break` — et constate la disparition par `update_block` ;
- **il contourne** : le déplacement passe par un A* sur les blocs connus (montée
  d'un bloc, chute de trois, détour plutôt que mur) au lieu d'une ligne droite ;
- **il cherche ce qu'on lui demande** : minerai repéré par son nom dans 48 blocs
  autour, puis approche, puis casse, jusqu'à en avoir assez.

### Ordres en français

Dans le chat du jeu, ou depuis le champ **Donner un ordre** de l'écran Realms :

| Ordre | Effet |
| --- | --- |
| `coupe du bois`, `abats un arbre` | trois troncs, le plus proche d'abord |
| `mine du fer`, `mine du diamant`, `cherche du charbon`… | quatre blocs du minerai demandé |
| `va au nord sur 12 blocs` (nord/sud/est/ouest) | marche jusqu'au point, chemin compris |
| `viens`, `suis-moi` | rejoint le joueur le plus proche |
| `explore` | quatre bonds de 10 à 18 blocs |
| `stop`, `arrête-toi` | coupe l'objectif en cours |

Un ordre non reconnu n'est pas deviné : l'agent répond qu'il n'a pas compris
plutôt que de partir au hasard.

## Limites, dites franchement

- **Realm de bout en bout** : le code de bout en bout existe (étapes 1 à 4) et les
  briques sont testées séparément, mais la validation finale demande un compte
  Microsoft réel et un Realm ouvert. Le message d'erreur de l'app dit précisément
  où ça s'arrête.
- **Pas de rendu 3D** : le client joue (session, spawn, chat, ordres) mais
  n'affiche pas le monde.
- **Chemin imparfait** : l'A* ne grimpe qu'un bloc et ne pose rien — pas
  d'échelle, pas de pilier, pas de saut de deux blocs, pas de nage. Un obstacle
  de plus d'un bloc fait renoncer l'agent, qui le dit dans le journal.
- **Casse approximative** : il envoie une casse de 320 ms, réémise à chaque tick.
  Un bloc plus dur qu'une pierre à la pioche demandée peut résister ; l'agent
  réessaie six fois puis abandonne.
- **Mémoire** : seules les colonnes reçues depuis le spawn sont gardées (rayon 5
  chunks), et les sections uniformes sont compactées. Pas de carte persistante
  d'une session à l'autre.
- **Pas de cache de sous-chunks** : le client ne demande pas le mode « cache »
  du protocole, donc il s'attend à des `level_chunk` complets. Un serveur qui
  n'enverrait que des deltas `subchunk` ne serait pas compris (les blocs
  resteraient inconnus, et l'agent le dit au lieu de creuser au hasard).
- **Pas de compte enfant** : un compte sans profil Xbox est refusé par Microsoft
  (`2148916233`), l'app l'explique.

## Intégration continue

| Workflow | Contenu |
| --- | --- |
| `ci.yml` | types, tests, protocole et carte contre un serveur de référence, bundle JS Android + iOS |
| `android.yml` | types, tests, autonomie et lecture de chunk contre un serveur de référence, APK installable |
| `ios.yml` | bundle et IPA non signé |

Les jobs installent `bedrock-protocol` (version figée) comme **oracle** : il
vérifie nos JWT, dérive les mêmes clés, déchiffre nos paquets et **relit ceux que
l'agent envoie** (marche, minage, attaque, repas, chat).

## Licence

Voir [LICENSE](LICENSE) et [NOTICE.md](NOTICE.md).
