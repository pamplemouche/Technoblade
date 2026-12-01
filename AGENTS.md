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
- Toujours demander `request_chunk_radius` après `player_spawn` : sans lui, la
  plupart des serveurs n'envoient aucun `level_chunk`.
- Sections uniformes compactées (`single`), sinon un rayon de 5 chunks coûte des
  dizaines de mégaoctets sur un téléphone.

## Authentification (`mobile/src/auth`)

- Client public `00000000402b5328` = **Live Connect**. Code d'appareil sur
  `login.live.com/oauth20_connect.srf` (`response_type=device_code`), jeton sur
  `login.live.com/oauth20_token.srf`. Les URL `login.microsoftonline.com/consumers`
  répondent `AADSTS700016`.
- Un `Account` garde le jeton Xbox brut (`xblToken`) : Bedrock demande **deux**
  audiences XSTS (Realms et `multiplayer.minecraft.net`). Ne pas jeter ce champ.
- La chaîne Mojang porte la clé publique du client : générer la paire **avant**
  l'appel à `multiplayer.minecraft.net/authentication` et la passer au client
  (`BedrockClientOptions.keys`), sinon le serveur refuse le jeton de données.
- Les jetons ne quittent pas l'appareil : `expo-secure-store`
  (`tokenStore.native.ts`), jamais AsyncStorage en clair.

## Base de connaissances

- `tools/curated_wiki.jsonl` (relue à la main) gagne toujours sur
  `tools/fetched_wiki.jsonl` (wiki brut). `content/wiki.jsonl` est le **produit**
  des deux : ne pas l'éditer à la main.
- Piège vérifié : `fr.minecraft.wiki/api.php` avec `prop=extracts&explaintext=1`
  ne renvoie **qu'une page par requête** (`exlimit` plafonné à 1). Une requête
  par titre, 0,4 s d'attente, user-agent explicite.
- Après toute modification du contenu : `build_knowledge.py --corpus` puis
  `export_mobile_assets.py` ; la CI échoue si l'asset n'est pas à jour.

## Style

- Commentaires et messages d'erreur en français, code en anglais.
- Une réponse d'erreur dit **ce qui a échoué et quoi faire**, jamais un code seul.
- Mettre à jour le README si une commande ou un réglage change.
