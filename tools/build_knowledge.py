#!/usr/bin/env python3
"""Construit la base de connaissances de l'application.

    python3 tools/build_knowledge.py --fetch        # wiki Minecraft (réseau)
    python3 tools/build_knowledge.py --selftest     # hors ligne, vérifie le format
    python3 tools/build_knowledge.py --corpus       # régénère wiki.jsonl

Sorties :
    content/wiki.jsonl   une fiche par fragment (titre + texte)
"""

from __future__ import annotations

import argparse
import json
import pathlib
import re
import sys
import time
import urllib.parse
import urllib.request

ROOT = pathlib.Path(__file__).resolve().parent.parent
RESOURCES = ROOT / "content"
WIKI = RESOURCES / "wiki.jsonl"
# Fiches relues à la main (français, vérifiées) et pages récupérées du wiki.
CURATED = ROOT / "tools" / "curated_wiki.jsonl"
FETCHED = ROOT / "tools" / "fetched_wiki.jsonl"
API = "https://fr.minecraft.wiki/api.php"
USER_AGENT = "TechnoBlade/1.0 (projet educatif, contact: depot GitHub)"

# Sujets suivis : blocs, objets, mobs, biomes, mécaniques. Les titres doivent
# exister sur le wiki français ; les absents sont simplement ignorés.
TOPICS = [
    "Diamant", "Netherite", "Ancien débris", "Fer", "Or", "Charbon", "Cuivre",
    "Émeraude", "Lapis-lazuli", "Redstone", "Quartz du Nether", "Améthyste",
    "Table de fabrication", "Four", "Coffre", "Lit", "Torche", "Porte",
    "Pioche", "Épée", "Hache", "Pelle", "Arc", "Arbalète", "Armure",
    "Table d'enchantement", "Enclume", "Table de forge", "Alambic", "Balise",
    "Piston", "Piston collant", "Observateur", "Répéteur", "Comparateur",
    "Entonnoir", "Wagonnet", "Rails", "Distributeur", "Dispenser",
    "Blé", "Carotte", "Pomme de terre", "Betterave", "Canne à sucre", "Citrouille",
    "Pastèque", "Cacao", "Champignon", "Arbre", "Bambou",
    "Vache", "Mouton", "Cochon", "Poulet", "Lapin", "Cheval", "Loup", "Chat",
    "Villageois", "Golem de fer", "Zombie", "Squelette", "Creeper", "Araignée",
    "Enderman", "Sorcière", "Blaze", "Ghast", "Piglin", "Hoglin", "Wither",
    "Ender Dragon", "Shulker", "Guardian", "Axolotl", "Abeille", "Allay",
    "Nether", "End", "Overworld", "Biome", "Village", "Fortress du Nether",
    "Forteresse", "Cité de l'End", "Mine abandonnée", "Monument océanique",
    "Portail du Nether", "Portail de l'End", "Œil de l'End", "Perle de l'End",
    "Élytre", "Boîte de shulker", "Coffre de l'End", "Lit",
    "Faim", "Point de réapparition", "Difficulté", "Mode de jeu", "Enchantement",
    "Potion", "Alchimie", "Commerce", "Réputation", "Raid", "Farm",
    # Fermes et automatisation : le bot doit savoir quoi construire et pourquoi.
    "Ferme", "Fermes", "Élevage", "Ferme à fer", "Ferme à or", "Ferme à villageois",
    "Ferme à blé", "Ferme à canne à sucre", "Ferme à cactus", "Ferme à poulet",
    "Ferme à vache", "Ferme à slimes", "Ferme à XP", "Ferme à miel",
    "Agriculture", "Culture", "Reproduction", "Apprivoisement", "Spawn",
    "Générateur de monstres", "Piston collant", "Eau", "Lave", "Seau",
    "Trappe", "Escalier", "Dalle", "Clôture", "Portillon", "Lit",
    "Coffre-fort", "Fourneau", "Fumoir", "Fonderie", "Table de cartographie",
    "Livre", "Livre enchanté", "Bibliothèque", "Ancre de réapparition",
    "Lit de camp", "Boussole", "Carte", "Horloge", "Fusée de détresse",
    "Netherite", "Débris antiques", "Minerai de diamant", "Pioche en diamant",
    "Épée en netherite", "Armure en netherite", "Totem d'immortalité",
    # PvP Bedrock : le wiki français a deux tutoriels complets, plus les pages
    # de mécaniques utiles au combat et à la recherche de strongholds.
    "Tutoriel:PvP", "Tutoriel:Combat", "Bouclier", "Recul", "Dégâts",
    "Coordonnées", "Graine du monde", "Fort", "Pomme dorée",
    "Perle de l'Ender", "Oeil de l'Ender", "Trident", "Arbalète",
    "Combat", "PvP",
    # Équipement et consommables qui changent un duel Bedrock.
    "Épée en diamant", "Épée en netherite", "Hache en netherite",
    "Armure en diamant", "Armure en netherite", "Pomme dorée enchantée",
    "Totem d'immortalité", "Potion de soin", "Potion de force",
    "Potion de vitesse", "Potion de résistance", "Potion de saut",
    "Potion de régénération", "Table de forge", "Lingot de netherite",
    "Feux d'artifice",
    # Culture générale : le vocabulaire que le joueur emploie sans le définir.
    "Minecraft", "Bedrock Edition", "Java Edition", "Commande", "Bloc",
    "Objet", "Créature", "Structure", "Minerai", "Fabrication", "Recette",
    "Durabilité", "Stronghold", "Donjon", "Ancienne cité",
    "Bastion de piglins", "Portail ruiné", "Manoir", "Poste de pillage",
    "Temple du désert", "Temple de la jungle", "Épave", "Ruine sous-marine",
    "Chunk", "Seed",
]

CHUNK_SIZE = 700


def fetch_page(title: str) -> tuple[str, str] | None:
    """Texte brut d'une page.

    L'extension TextExtracts ne renvoie qu'une seule page par requête en texte
    intégral (`exlimit` est plafonné à 1) : on demande donc les pages une par une.
    """
    query = urllib.parse.urlencode({
        "action": "query",
        "prop": "extracts",
        "explaintext": 1,
        "format": "json",
        "formatversion": 2,
        "redirects": 1,
        "titles": title,
    })
    request = urllib.request.Request(f"{API}?{query}", headers={"user-agent": USER_AGENT})
    with urllib.request.urlopen(request, timeout=30) as response:
        payload = json.load(response)
    for page in payload.get("query", {}).get("pages", []):
        if page.get("missing") or not page.get("extract"):
            return None
        return page["title"], page["extract"]
    return None


# Les extraits du wiki gardent le balisage des titres (« == Outils == ») : on le
# rend lisible, sinon une réponse commence par « === Outils === ».
HEADING = re.compile(r"^\s*=+\s*(.+?)\s*=+\s*$", re.M)


def clean(text: str) -> str:
    text = HEADING.sub(r"\1 :", text)
    text = re.sub(r"\n{2,}", "\n", text)
    text = re.sub(r"[ \t]{2,}", " ", text)
    return text.strip()


def chunk(title: str, text: str) -> list[dict]:
    """Découpe en fragments de ~700 caractères, coupés sur une phrase."""
    sentences = re.split(r"(?<=[.!?])\s+", clean(text))
    chunks, current = [], ""
    for sentence in sentences:
        if len(current) + len(sentence) + 1 > CHUNK_SIZE and current:
            chunks.append({"title": title, "text": current.strip()})
            current = ""
        current += sentence + " "
    if current.strip():
        chunks.append({"title": title, "text": current.strip()})
    return [c for c in chunks if len(c["text"]) > 80]


def write(chunks: list[dict]) -> None:
    RESOURCES.mkdir(parents=True, exist_ok=True)
    with WIKI.open("w", encoding="utf-8") as handle:
        for entry in chunks:
            handle.write(json.dumps(entry, ensure_ascii=False) + "\n")
    print(f"{len(chunks)} fiches → {WIKI.relative_to(ROOT)}")


def load_chunks() -> list[dict]:
    if not WIKI.exists():
        sys.exit("wiki.jsonl absent : lancez --fetch ou --selftest d'abord")
    return [json.loads(line) for line in WIKI.read_text(encoding="utf-8").splitlines() if line.strip()]


def load_jsonl(path: pathlib.Path) -> list[dict]:
    if not path.exists():
        return []
    return [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines() if line.strip()]


def merged(fetched: list[dict]) -> list[dict]:
    """Les fiches vérifiées gagnent : elles sont en français et relues."""
    curated = load_jsonl(CURATED)
    curated_titles = {entry["title"] for entry in curated}
    return curated + [entry for entry in fetched if entry["title"] not in curated_titles]


def do_fetch(limit: int | None = None) -> None:
    chunks: list[dict] = []
    seen: set[str] = set()
    for index, topic in enumerate(TOPICS[: limit or len(TOPICS)], start=1):
        try:
            page = fetch_page(topic)
        except Exception as error:  # réseau instable : on garde le reste
            print(f"  « {topic} » ignoré ({error})", file=sys.stderr)
            time.sleep(1.0)
            continue
        if page is None:
            continue
        title, text = page
        if title in seen:
            continue
        seen.add(title)
        chunks.extend(chunk(title, text))
        if index % 10 == 0:
            print(f"  {index} titres demandés, {len(seen)} pages, {len(chunks)} fiches")
        time.sleep(0.4)  # rester courtois avec le wiki

    if not chunks:
        sys.exit("aucune page récupérée : vérifiez le réseau")

    # On garde les pages récupérées sous forme de fichier versionné : la
    # construction reste reproductible sans réseau.
    with FETCHED.open("w", encoding="utf-8") as handle:
        for entry in chunks:
            handle.write(json.dumps(entry, ensure_ascii=False) + "\n")

    write(merged(chunks))


def do_selftest() -> None:
    """Vérifie le format sans réseau ni écriture : ce que la CI exécute."""
    sample = (
        "Le diamant apparaît entre les couches moins soixante-trois et seize. "
        "On le mine à la pioche en fer au minimum. "
        "Trois diamants et deux bâtons donnent une pioche en diamant. "
    ) * 3
    chunks = chunk("Diamant", sample)
    assert chunks, "aucun fragment produit"
    assert all({"title", "text"} <= set(c) for c in chunks), "champs manquants"
    assert all(len(c["text"]) > 80 for c in chunks), "fragment trop court"
    assert len(chunks[0]["text"]) <= CHUNK_SIZE + 200, "fragment trop long"

    curated = load_jsonl(CURATED)
    assert len(curated) >= 40, "fiches vérifiées manquantes"
    fetched = load_jsonl(FETCHED)
    existing = load_chunks()
    assert len(existing) >= len(curated), "wiki embarqué plus petit que les fiches vérifiées"
    assert all(isinstance(c["title"], str) and isinstance(c["text"], str) for c in existing)
    joined = " ".join(c["title"] for c in existing)
    for required in ("Diamant", "Piston", "Realm"):
        assert required in joined, f"fiche manquante : {required}"
    print(
        f"auto-test OK : {len(curated)} fiches curatées, {len(fetched)} récupérées, "
        f"{len(existing)} après fusion, découpage conforme"
    )


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--fetch", action="store_true", help="télécharge le wiki (réseau)")
    parser.add_argument("--limit", type=int, default=None, help="nombre de titres à demander (défaut : tous)")
    parser.add_argument("--selftest", action="store_true", help="vérifie le format hors ligne")
    parser.add_argument("--corpus", action="store_true", help="régénère wiki.jsonl depuis les fiches versionnées")
    arguments = parser.parse_args()

    if arguments.fetch:
        do_fetch(arguments.limit)
    elif arguments.selftest:
        do_selftest()
    elif arguments.corpus:
        fetched = load_jsonl(FETCHED)
        write(merged([dict(entry, text=clean(entry["text"])) for entry in fetched]))
    else:
        parser.print_help()


if __name__ == "__main__":
    main()
