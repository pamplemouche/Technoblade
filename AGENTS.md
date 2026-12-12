# Instructions pour les agents

## Commandes

```bash
cd mobile
npx tsc --noEmit        # doit rester propre
npm test                # aucun échec toléré
npx expo export --platform web   # vérifie le bundle sans appareil

python3 tools/build_knowledge.py --selftest
python3 tools/export_mobile_assets.py --check
```

Tout le produit vit dans `mobile/`. Il n'y a plus de cible Swift, plus de serveur
local, plus de pont Node : ne pas en réintroduire pour « contourner » un manque
du client natif — le corriger dans `mobile/src/bedrock`.

## Règles d'architecture

- **Aucun appel réseau** pour répondre à une question : le wiki est embarqué
  (`mobile/assets/wiki.json`), la recherche est locale.
- Le réseau ne sert qu'au jeu : Microsoft, Xbox, Mojang, Realms.
- Pas de dépendance ajoutée sans nécessité : l'app embarque déjà tout ce qu'il
  faut (`@noble/*`, `protodef`, `pako`). `prismarine-nbt` casse Metro (zlib) ;
  ne pas le réintroduire, `bedrock/nbt.ts` le remplace.

## L'esprit (`mobile/src/brain`)

- Ordre de réponse **immuable** : intention (`dialogue.ts`) → fiche du wiki →
  aveu. Ne jamais remettre un tirage de fiche « au hasard » quand rien ne
  correspond : c'est le défaut que le projet corrige.
- Une réponse sourcée commence par `D'après le wiki « X » : ` et porte
  `source === "knowledge"` ; une intention porte `source === "dialogue"`.
- Le seuil `KNOWLEDGE_THRESHOLD` (2.2) et `sharesContent()` protègent tous les
  deux : sans le second, « parle plus français » sortait la fiche « Axolotl ».
  Un seul mot partagé n'est accepté que s'il figure dans le titre de la fiche ;
  sans cette règle, la page générale « Minecraft » répond à « politique
  française » parce qu'elle contient « française ».
- Toute nouvelle réplique est écrite **à la main, en français correct**, dans
  `dialogue.ts` ou `voice.ts`. Pas de génération de texte.
- Garde-fous : pas d'insulte gratuite, pas de blague sur des personnes réelles ou
  des tragédies, jamais prétendre être la personne réelle (voir `NOTICE.md`).

## Client Bedrock (`mobile/src/bedrock`)

- Pièges vérifiés, à ne pas « corriger » de mémoire :
  - `splitCount` d'un fragment RakNet = **nombre** de fragments, pas la taille ;
  - complément XOR d'adresse : **IP seule**, version et port en clair ;
  - l'interpréteur protodef n'a pas le type `encapsulated` (le compilateur oui) ;
  - `@noble/curves` rejette par défaut les signatures ECDSA hautes (`S > n/2`) :
    `{ lowS: false }` en vérification, sinon le login échoue une fois sur deux.
- Les schémas (`assets/bedrock/*.json`) viennent de `minecraft-data` ; les mettre
  à jour plutôt que deviner un identifiant de paquet.
- Chunk (`chunk.ts`) : la première section d'une colonne est **y = -64** dans
  l'overworld (`lowestSectionY(0) === -4`), 0 au Nether et dans l'End. L'ordre des
  indices dans une section est `(x << 8) | (z << 4) | y`, les indices sont tassés
  en partant du bit 0 de chaque mot de 32 bits, et une palette dont le compte est
  ≤ 0 contient des identifiants « runtime » et non des noms NBT.
- **Transport** : `BedrockClient.connect` détecte RakNet puis NetherNet
  (`transport: 'auto'`). RakNet = ping UDP ; NetherNet = `GET /v1/join` en TCP,
  en HTTP clair puis en HTTPS (serveurs publics/Aternos). Aternos
  impose le port 19132 (anciens ports aléatoires testés en repli).
  Ne pas supprimer la détection : Bedrock 26.60+ ne répond plus en RakNet.
- iOS : binder le socket UDP sur `0.0.0.0` (`AF_INET`), envoyer à l'IPv4 du pong
  (pas au nom d'hôte), plafonner `OpenConnectionRequest1` à 1400 puis retenter à
  1200. La session affiche la trace `0x05 → 0x06 → 0x07 → 0x08`.
- `0x06` porte `serverHasSecurity` puis éventuellement un cookie de 4 octets :
  le `0x07` ne les écrit que si ce drapeau est vrai, et reprend le MTU exact reçu.
  Le `0x07` fait 34 octets sans cookie, 39 avec (cookie + 1 octet avant l'adresse) ;
  ne jamais le compléter au MTU. Après timeout `0x06`/`0x08` en mode `auto`, repli
  NetherNet avec l'identité Xbox, et dump hexadécimal des deux paquets dans l'erreur.
- **Trame `0xFE`** : avant `network_settings`, lot brut (longueurs VarInt).
  Ensuite, header `0x00` deflate/zlib, `0x01` snappy, `0xFF` none, retiré avant
  les longueurs. `request_network_settings` envoie le protocole du Pong.
- **NetworkSettings 0x8F** : décodage manuel tolérant ; les paquets modernes
  de 6 octets s'arrêtent après l'algorithme (throttle absent = false/0).
- **ConnectionRequestAccepted** : 10 adresses internes chez CubeCraft, pas 20 ;
  déduire le nombre du reste du paquet.
- **Fragments RakNet** : bit `0x10`, buffer par `splitID`, réassemblage par
  `splitIndex`, livraison uniquement complète.
- **Plafond 8 Mo** : `limits.ts` (`MAX_BATCH_BYTES`) borne sous-paquets VarInt,
  sorties zlib/snappy et réassemblage RakNet ; dépasser est une erreur de
  protocole, jamais une allocation.
- **Définitions statiques** : `crafting_data`, `available_entity_identifiers`,
  `biome_definition_list`, `creative_content`, `compressed_biome_definitions`
  et `trim_data` sont ignorés avant `codec.decode`.
- **Login** : `protocol_version` = protocole négocié du Pong (jamais celui du
  schéma) ; `extraData.identity` UUID RFC-4122, `XUID` chaîne ; chaîne Mojang
  validée avec la racine en tête.
- **Resource pack response** : `response_status` + `response_status_name` (le
  schéma 1.26.60 l'exige) et `resourcepackids: []` sont normalisés dans
  `BedrockCodec.encode`.
- **DataView** : toujours `new DataView(u8.buffer, u8.byteOffset, u8.byteLength)`
  (jamais le buffer poolé entier) ; `ByteReader` et les lots ont des bornes
  explicites, et les erreurs de paquet donnent ID, offsets et 16 octets hex.
- **Framing vérifié par la doc** (minecraft.wiki protocole, @jsprismarine
  BatchCodec/auth, gophertunnel login) : après `network_settings`, chaque lot
  porte l'octet d'algorithme (0x00 deflate brut, 0x01 snappy, 0xFF non
  compressé), **y compris sur NetherNet** ; seuls le `0xFE` RakNet et le
  chiffrement applicatif disparaissent sur NetherNet (DTLS). `AuthenticationType`
  0=Full, 1=Guest, 2=auto-signé. `SkinData` = RGBA brut (64×64×4), jamais un
  PNG. `PlayFabId` = claim `mid` du jeton multiplayer. Depuis 1.26.10
  l'identité voyage dans le `Token`, donc `ThirdPartyName` porte le gamertag.
- **NetherNet** (`nethernet.native.ts`, `react-native-webrtc`) : deux data
  channels `ReliableDataChannel` / `UnreliableDataChannel`, en-tête de 1 octet =
  nombre de fragments restants. L'offre porte `a=identity` (JWT multiplayer +
  JWS ES384 des empreintes DTLS) ; la réponse du serveur est vérifiée avant
  `setRemoteDescription`, puis `a=identity` est retiré du SDP.
- **Realms NetherNet** : `RealmsClient.join()` renvoie `NETHERNET_JSONRPC` ou
  `NETHERNET` (legacy) avec `networkId`. JSON-RPC :
  `wss://signal.franchise.minecraft-services.net/ws/v1.0/messaging/connect`
  (`Authorization: mcToken`, TURN, `Signaling_SendClientMessage_v1_0`).
  Legacy : `/ws/v1.0/signaling/{localId}`, messages plats
  `{ Type, From, To, Message, MessageId }`, TURN envoyé par le serveur (Type 2),
  offre avec candidats ICE inclus (pas de trickle). Le jeton des services doit
  porter `mc-signaling-usewebsockets` (`treatmentOverrides`). Ne pas réutiliser
  le signaling HTTP `/v1/join` pour un Realm.
- Le jeton multiplayer vient de `MicrosoftAuth.multiplayerToken` (XSTS PlayFab →
  PlayFab → services Minecraft → `multiplayer/session/start`) et doit être lié à
  la **même** clé P-384 que la chaîne Mojang et le login.
- `nethernet.ts` est le repli web/tests : ne pas y importer
  `react-native-webrtc` (Metro web casserait). Le module natif exige une
  development build, pas Expo Go.
- Toujours demander `request_chunk_radius` après `player_spawn` : sans lui, la
  plupart des serveurs n'envoient aucun `level_chunk`.
- Sections uniformes compactées (`single`), sinon un rayon de 5 chunks coûte des
  dizaines de mégaoctets sur un téléphone.

## PvP et structures (`mobile/src/bedrock`)

- `combat.ts` : le duel tourne dans le tick de 50 ms du client. Il vise, strafe,
  saute pour le critique, choisit l'épée et frappe à `cps` (20 par défaut,
  **24 maximum**). Il lève aussi le bouclier au coup reçu, tire à l'arc à
  distance et boit une potion avant de manger. Le même contrôleur défend contre
  les monstres à 20 CPS, sans perdre l'objectif de travail. Ne pas dépasser 24 :
  les serveurs sérieux plafonnent les clics et l'IA ne doit pas contourner
  l'anti-triche.
- `client.ts` : réflexes avant le combat. Chute > 2,5 blocs et sol proche ⇒ MLG
  au seau d'eau (`click_block` sur le sol, pas dans le vide) ; toile d'araignée
  aux pieds ⇒ `start_break` + saut latéral. Sans seau ou sans bloc connu, ne pas
  bloquer le combat : `updateFall` renvoie `false`.
- `movement.ts` : le pas local ajoute sprint, saut d'un bloc, montée/descente
  des échelles, lianes et échafaudages (`climbableAt`), chute et refus des
  liquides. La position reste une prédiction ; `move_player` du serveur gagne.
- `path.ts` : l'A* accepte `climbableAt` (verticale) et `scaffoldAt` (le dessus
  d'un échafaudage porte le joueur). Ne pas traiter les lianes comme un sol :
  une échelle ou une vigne se grimpe, mais seule la face supérieure d'un
  échafaudage porte le joueur.
- `structures.ts` : **estimation** des strongholds Bedrock (trois à partir de 453 blocs,
  puis des candidats plus loin). Ne pas la présenter comme la coordonnée exacte du jeu.
- `chunkbase.ts` : le lien exact est un fragment
  (`#seed=…&platform=…&x=…&z=…&pois=St`), pas une query. `platform` suit les
  identifiants Chunkbase (`bedrock_1_21_60`, `bedrock_26_60`…). La seed vient de
  `start_game` ; sans elle, l'ordre `stronghold` doit avouer.
- L'agent n'envoie que de vraies entrées (`player_auth_input`, `animate`,
  `inventory_transaction`) : pas de commande serveur, pas de téléportation.

## HUD (`mobile/src/screens/Dashboard.tsx`, `mobile/src/bedrock/live.ts`)

- Le HUD est un **onglet séparé**, pas la page d'accueil. Il lit `bedrockLive`,
  attaché par `BedrockScreen` au client RakNet ; il ne crée jamais de second
  client et ne coupe pas la session au changement d'onglet.
- `BedrockScreen` reste monté en permanence (`App.tsx`, style `hidden`) : sans
  ça, changer d'onglet fermerait la session et le HUD n'aurait rien à afficher.
- Données : `world.health` (`set_health` **et** `client_movement_prediction_sync`),
  `world.food` (même paquet), `world.position`, `world.players()` triés par
  distance. « en vue » = distance ≤ 64 blocs **et** aucun bloc solide connu sur la ligne des yeux.
- Rafraîchissement : `setInterval(250 ms)` + `bedrockLive.subscribe()`. Le store
  ne possède pas le client et ne doit pas le fermer.
- Ne pas afficher la vie/la faim par défaut comme si une session existait :
  `attached: false` doit rester visible dans le badge et le texte.

## Authentification (`mobile/src/auth`)

- Client public `00000000402b5328` = **Live Connect**. Code d'appareil sur
  `login.live.com/oauth20_connect.srf` (`response_type=device_code`), jeton sur
  `login.live.com/oauth20_token.srf`. Les URL `login.microsoftonline.com/consumers`
  répondent `AADSTS700016`.
- Un `Account` garde le jeton Xbox brut (`xblToken`) : Bedrock demande **deux**
  audiences XSTS (Realms et `multiplayer.minecraft.net`). Ne pas jeter ce champ.
- L'audience `multiplayer.minecraft.net` porte `xid`/`gtg` ; si `gtg` manque,
  `profile.xboxlive.com` (XSTS `http://xboxlive.com`) le complète. XUID et
  Gamertag sont persistés dans `Account` et affichés dès la connexion.
- `react-native-get-random-values` est importé en ligne 1 de `index.js` :
  Hermes n'a pas `crypto.getRandomValues`, et `@noble/curves` en a besoin.
- La chaîne Mojang porte la clé publique du client : générer la paire **avant**
  l'appel à `multiplayer.minecraft.net/authentication` et la passer au client
  (`BedrockClientOptions.keys`), sinon le serveur refuse le jeton de données.
- API Realms : l'en-tête est `XBL3.0 x=<userHash>;<xstsToken>`, pas un `Bearer`
  OAuth ; la jointure est `GET /worlds/{id}/join`. Un `Bearer` donne un 401.
- UDP n'existe pas dans le navigateur : la session Bedrock exige iOS/Android.
- Les jetons ne quittent pas l'appareil : `expo-secure-store`
  (`tokenStore.native.ts`), jamais AsyncStorage en clair.

## Base de connaissances

- `tools/curated_wiki.jsonl` (relue à la main) gagne toujours sur
  `tools/fetched_wiki.jsonl` (wiki brut). `content/wiki.jsonl` est le **produit**
  des deux : ne pas l'éditer à la main.
- Les tutoriels `Tutoriel:PvP` et `Tutoriel:Combat` du wiki français sont dans
  `TOPICS` : ils apportent le vocabulaire du combat (strafe, critique, recul,
  bouclier). Les fiches curatées complètent ce que le wiki n'a pas (CPS,
  Chunkbase, réglages, anti-triche).
- Piège vérifié : `fr.minecraft.wiki/api.php` avec `prop=extracts&explaintext=1`
  ne renvoie **qu'une page par requête** (`exlimit` plafonné à 1). Une requête
  par titre, 0,4 s d'attente, user-agent explicite.
- Après toute modification du contenu : `build_knowledge.py --corpus` puis
  `export_mobile_assets.py` ; la CI échoue si l'asset n'est pas à jour.

## Style

- Commentaires et messages d'erreur en français, code en anglais.
- Une réponse d'erreur dit **ce qui a échoué et quoi faire**, jamais un code seul.
- Mettre à jour le README si une commande ou un réglage change.
