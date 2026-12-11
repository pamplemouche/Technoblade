# Technoblade — IA de fan, en français, qui joue à Minecraft

Une application **iPhone et Android** qui donne la parole à une IA inspirée de la
chaîne YouTube **Technoblade** : elle parle **français**, avec son rythme et son
humour pince-sans-rire, elle répond sur Minecraft à partir d'un wiki embarqué, et
elle **joue** : elle se connecte à un serveur Bedrock ou à un **Realm**, puis
explore, mine, farme et répond au chat.

Tout tourne **dans le téléphone**. Aucun serveur à lancer, aucun pont, aucune
clé d'API : le wiki, le client Bedrock (RakNet + NetherNet, chiffrement, login) et les
répliques sont dans le binaire de l'application.

> **Hommage de fan.** Projet parodique, sans affiliation avec la famille de
> Technoblade, YouTube ou Mojang. L'IA ne se fait jamais passer pour la personne
> réelle. Voir [NOTICE.md](NOTICE.md).

---

## Ce que fait l'application

| Écran | Rôle |
| --- | --- |
| **Jouer** | session Minecraft, journal de l'agent, ordres (marcher, miner, attendre), chat |
| **Bedrock** | compte Microsoft, deux sections séparées **Realm** et **Serveur**, bouton **Jouer** ou adresse directe ; l'agent prend la main dès le spawn |
| **HUD** | dashboard temps réel de la session Bedrock : vie, faim, coordonnées, joueurs vus et distance, état PvP/MLG/toile |
| **Esprit** | pose une question : réponse sourcée par le wiki, ou aveu honnête |
| **Appareil** | maintien en vie en arrière-plan, état de la session |

| Module | Rôle |
| --- | --- |
| `mobile/src/brain` | intentions écrites à la main + recherche BM25 dans le wiki |
| `mobile/src/bedrock` | client Bedrock natif : RakNet/NetherNet, NBT, protodef, AES-256-CTR, login |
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
npm test                # 205 tests actifs (4 ignorés)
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
   des Realms, audience `https://multiplayer.minecraft.net/` pour le jeu et les
   claims `xid`/`gtg`. Si `gtg` manque, repli sur `profile.xboxlive.com`.
3. **Chaîne signée par Mojang** : `POST multiplayer.minecraft.net/authentication`
   avec l'en-tête `XBL3.0 x=<uhs>;<xsts>` et notre clé publique P-384.
4. **RakNet ou NetherNet + login** selon `networkProtocol` de
   `GET /worlds/{id}/join` : la chaîne remplace le jeton auto-signé, le jeton de
   données reste signé par la clé présentée à l'étape 3. Un Realm
   `NETHERNET_JSONRPC` utilise le WebSocket de signaling Xbox et TURN ;
   `NETHERNET` (legacy) utilise `/ws/v1.0/signaling/{id}` et des messages JSON
   plats. Les deux demandent un compte Microsoft et le traitement
   `mc-signaling-usewebsockets` pour le legacy.

Un serveur **direct** est détecté automatiquement : RakNet (UDP) d'abord, puis
NetherNet (WebRTC, Bedrock 26.60+) via `GET /v1/join` en HTTPS ou HTTP. Aternos
utilise le port 19132. NetherNet exige le jeton
multiplayer des services Minecraft et une assertion SDP `a=identity` ; la
réponse du serveur est vérifiée avant la connexion WebRTC. Un serveur
**hors ligne** (`online-mode=false`) reste joignable en RakNet sans compte.
**Java Edition** : versions 1.20.4 à 26.3 (protocoles 765 à 777), dernière
version par défaut. Le mode **en ligne** (onglet Partie) rejoint les serveurs
`online-mode=true` avec le compte Microsoft connecté et son profil Java
officiel : XSTS audience `api.minecraftservices.com`, `login_with_xbox`,
annonce de session à `sessionserver.mojang.com`, puis flux AES-128 CFB8.
Le mode hors ligne reste pour les serveurs `online-mode=false`. La 26.4
(protocole 778) n'est pas encore incluse : son login remplace RSA par X25519
et demande une implémentation dédiée plutôt qu'un simple nouveau profil.

Sur iOS, le socket est lié en IPv4 et le handshake RakNet retente à MTU 1200 si
le premier datagramme à 1400 est perdu ; la session affiche les IDs `0x05` à `0x08`.
Le `0x07` reprend le MTU du `0x06`, n'envoie le cookie de sécurité que si le
serveur l'annonce et fait exactement 34 ou 39 octets ; après timeout `0x06`/`0x08`,
le mode auto bascule sur NetherNet et l'erreur contient le dump hexadécimal.
Les trames `0xFE` sont brutes avant `network_settings`, puis décompressées
(deflate/zlib, snappy ou none) avant la lecture des longueurs VarInt. Le
`0x8F` de 6 octets et les `ConnectionRequestAccepted` à 10 adresses internes
sont acceptés ; les fragments RakNet sont réassemblés avant décodage. Les lots
et les sorties de décompression sont plafonnés à 8 Mo, et les définitions
statiques volumineuses ne sont pas parsées. Le login utilise le protocole
négocié du Pong et une chaîne Mojang validée (racine en tête, UUID/XUID).

L'API Realms n'utilise pas un `Bearer` OAuth : l'en-tête est
`XBL3.0 x=<user-hash>;<XSTS>`, et la jointure est un `GET`. Sur le **web**,
UDP et WebRTC natif n'existent pas : la session Bedrock demande l'app iOS ou Android.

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
| 3 | faim basse (Bedrock, lue en direct) / nourriture (Java) | mange |
| 4 | — | exécute l'objectif en cours (`mine du fer`, `coupe du bois`…), sinon mine et explore |

Le bouton **Reprendre la main** coupe l'agent sans fermer la session. Le journal
de l'écran Bedrock montre ses dernières décisions.

### HUD en direct

L'onglet **HUD** ne possède pas le client : `BedrockScreen` le publie dans
`bedrockLive` et le HUD le relit toutes les 250 ms. La carte **Session Bedrock**
et le HUD reçoivent aussi chaque `player_auth_input` (20 Hz) par `onMove` : les
coordonnées et l'orientation avancent au tick près pendant un déplacement, sans
attendre le prochain rafraîchissement du HUD. Il affiche la vie et la faim
réelles, les coordonnées, l'orientation, la seed, les joueurs connus (du plus
proche au plus loin, avec leurs coordonnées et la distance), et un badge
« joueur en vue » dès qu'un joueur est à moins de 64 blocs et sans mur connu sur la ligne des yeux. Les badges `PvP`,
`bouclier`, `arc`, `chute`, `MLG eau` et `toile` viennent de l'état du contrôleur
et des réflexes, pas d'une estimation de l'écran. Sans session, les jauges
affichent `—` au lieu de valeurs inventées. Deux boutons **Strongholds** et
**Carte complète** ouvrent le lien Chunkbase calculé depuis la seed, sans appel
réseau de l'application.

- **Java Edition** (`src/mc/agent.ts`) : déplacement, minage, frappe.
- **Bedrock** (`src/bedrock/agent.ts`) : mêmes décisions, traduites en paquets
  Bedrock modernes — entrées joueur à 20 Hz, `start_break`/`stop_break`,
  `inventory_transaction` (attaque, repas), `player_hotbar`, `respawn`.
- **Déplacement Bedrock** : la boucle `player_auth_input` (`0x90`) tourne toutes
  les 50 ms avec un `tick` incrémental, y compris sur une carte encore vide
  (`Carte : 0 zone(s)`). Un ordre `va au nord` ne dépend donc pas des chunks :
  le pas local marche à ~0,22 bloc/tick et le serveur corrige avec
  `move_player`/`correct_player_move_prediction`.
- Bedrock transmet la faim dans `client_movement_prediction_sync` ; le client la
  range dans `world.food`, l'agent mange quand elle baisse et le HUD l'affiche.
  Si un serveur ne l'envoie pas, la valeur reste à 20 et l'agent garde son
  ancien garde-fou périodique.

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
- **il contourne et il grimpe** : le déplacement passe par un A* sur les blocs
  connus (montée d'un bloc, échelle, liane, échafaudage, chute de trois, détour
  plutôt que mur) au lieu d'une ligne droite ;
- **il cherche ce qu'on lui demande** : minerai repéré par son nom dans 48 blocs
  autour, puis approche, puis casse, jusqu'à en avoir assez.

### Ordres en français

Dans le chat du jeu, ou depuis le champ **Donner un ordre** de l'écran Bedrock :

| Ordre | Effet |
| --- | --- |
| `coupe du bois`, `abats un arbre` | trois troncs, le plus proche d'abord |
| `mine du fer`, `mine du diamant`, `cherche du charbon`… | quatre blocs du minerai demandé |
| `va au nord sur 12 blocs` (nord/sud/est/ouest) | marche jusqu'au point, chemin compris |
| `monte`, `grimpe`, `échelle`, `échafaudage`, `liane` | cherche le bloc grimpable le plus proche et monte jusqu'en haut |
| `viens`, `suis-moi` | rejoint le joueur le plus proche |
| `explore` | quatre bonds de 10 à 18 blocs |
| `duel`, `pvp 20 cps`, `attaque-le` | duel contre le joueur le plus proche, cadence réglable (1–24 CPS) |
| `stronghold`, `chunkbase` | direction approximative du stronghold et lien Chunkbase exact |
| `carte du monde`, `carte complète` | carte complète de la seed (villages, forteresses, temples…) |
| `stop`, `arrête-toi` | coupe l'objectif et le duel en cours |

Un ordre non reconnu n'est pas deviné : l'agent répond qu'il n'a pas compris
plutôt que de partir au hasard.

### PvP Bedrock

Bedrock n'a pas le délai d'attaque de Java 1.9 : une frappe par tick est permise.
Le contrôleur (`bedrock/combat.ts`) tourne à 20 Hz et fait ce qu'un joueur fait :

- il vise la cible (yaw/pitch) et garde le joueur le plus proche comme cible ;
- il s'approche en sprintant, puis strafe à portée (trois blocs) ;
- il saute pour un coup critique, et ne sprinte pas pendant la chute ;
- il frappe à la cadence demandée, **20 CPS par défaut, 24 maximum** ;
- il choisit la meilleure épée de la barre rapide ;
- il lève le **bouclier** quand un coup vient de passer (barre rapide ou main
  secondaire), puis le baisse pour reprendre l'épée ;
- il prend l'**arc** ou l'arbalète quand la cible est à plus de quatre blocs,
  vise au-dessus pour compenser la chute de la flèche et relâche au bon moment ;
- il boit une **potion de soin** (ou lance une potion jetable à ses pieds) avant
  de manger quand sa vie descend à quatre cœurs ;
- il recule et mange une pomme dorée si aucune potion n'est disponible.

L'agent envoie de vraies entrées (`player_auth_input`, `animate`,
`inventory_transaction`, `item_release`), pas des commandes de triche. Un serveur
qui plafonne les clics ou vérifie la portée reste maître : l'IA ne contourne pas
l'anti-triche.

Le même contrôleur sert à la survie : un monstre hostile à six blocs lance un
combat à 20 CPS, et l'objectif de travail reprend dès qu'il n'y a plus de cible.

Deux réflexes passent **avant** le combat, à chaque tick de 50 ms :

- **MLG au seau d'eau** : dès qu'une chute dépasse 2,5 blocs et que le sol est à
  moins de 5,5 blocs, le client pose un seau d'eau sur la face supérieure du bloc
  de sol, puis reprend le combat après l'atterrissage ;
- **toile d'araignée** : s'il est dans une toile, il sélectionne l'épée, envoie
  `start_break` sur la toile et saute latéralement jusqu'à en sortir.

Le HUD de l'onglet **HUD** lit ces états (`MLG`, `toile`, `chute`, `bouclier`,
`arc`) et la vie/la faim sans jamais prendre la main sur le client.

### Strongholds et Chunkbase

`start_game` contient la seed du monde ; le client la garde (`world.seed`). Bedrock
ne place pas ses strongholds comme Java : `bedrock/structures.ts` donne une
**estimation** locale (trois strongholds garantis à partir de 453 blocs, puis des
candidats plus loin), et `bedrock/chunkbase.ts` fabrique le lien exact :

```
https://www.chunkbase.com/apps/stronghold-finder#seed=…&platform=bedrock_1_21_60&x=…&z=…&pois=St
```

Le bouton **Strongholds Chunkbase** de l'écran Bedrock ouvre ce lien dans le
navigateur ; **Carte complète** ouvre `seed-map`, qui montre aussi les villages,
forteresses et temples. L'ordre `stronghold` annonce une direction approximative
et le lien. Sans seed (serveur qui la cache), l'agent le dit au lieu d'inventer
une coordonnée.

## Limites, dites franchement

- **Realm de bout en bout** : le code de bout en bout existe (étapes 1 à 4) et les
  briques sont testées séparément, mais la validation finale demande un compte
  Microsoft réel et un Realm ouvert. Le message d'erreur de l'app dit précisément
  où ça s'arrête.
- **Pas de rendu 3D** : le client joue (session, spawn, chat, ordres) mais
  n'affiche pas le monde.
- **Chemin imparfait** : l'A* monte d'un bloc et emprunte les échelles, lianes
  et échafaudages déjà posés, mais il ne pose rien — pas de pilier, pas de saut
  de deux blocs, pas de nage. Un obstacle sans bloc grimpable fait renoncer
  l'agent, qui le dit dans le journal. Le pas local ajoute sprint, saut, chute et
  refus des liquides, mais la position reste une prédiction : le serveur corrige
  avec `move_player`.
- **PvP dépend de l'équipement** : le bouclier, l'arc et les potions doivent être
  dans la barre rapide (ou le bouclier en main secondaire). Sans flèche, le tir
  est refusé par le serveur ; sans potion de soin, l'agent mange. Une hache
  adverse peut désactiver le bouclier. Le CPS demandé peut être plafonné par le
  serveur ; l'IA ne cherche pas à le contourner.
- **MLG et toile dépendent de la carte** : le seau d'eau doit être dans la barre
  rapide et le bloc de sol connu par les chunks reçus. Une toile non encore
  décodée ne peut pas être cassée, même si l'agent la voit à l'écran.
- **Stronghold estimé** : `structures.ts` donne une direction plausible, pas la
  coordonnée du générateur. Chunkbase reste la référence ; sans seed accessible,
  l'app ne peut rien calculer.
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
