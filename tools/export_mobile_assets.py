#!/usr/bin/env python3
"""Exporte le cerveau (poids du réseau + wiki) vers les assets de l'app mobile.

L'application iOS/Android n'appelle aucun serveur : elle embarque `mind.json` et
le wiki, et fait tourner le réseau et BM25 sur l'appareil. Ce script recopie les
deux fichiers dans `mobile/assets/`, au format JSON que Metro sait empaqueter.

    python3 tools/export_mobile_assets.py           # écrit les assets
    python3 tools/export_mobile_assets.py --check   # échoue si les assets sont périmés
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
MIND = ROOT / "Sources" / "TechnoMind" / "Resources" / "mind.json"
WIKI = ROOT / "Sources" / "TechnoMind" / "Resources" / "wiki.jsonl"
ASSETS = ROOT / "mobile" / "assets"


def payload() -> dict[Path, str]:
    mind = json.loads(MIND.read_text(encoding="utf-8"))
    chunks = [
        json.loads(line)
        for line in WIKI.read_text(encoding="utf-8").splitlines()
        if line.strip()
    ]
    if not chunks:
        raise SystemExit("wiki.jsonl est vide : lancer build_knowledge.py d'abord")
    return {
        ASSETS / "mind.json": json.dumps(mind, separators=(",", ":"), sort_keys=True),
        ASSETS / "wiki.json": json.dumps(chunks, ensure_ascii=False, separators=(",", ":")),
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="vérifie sans écrire")
    arguments = parser.parse_args()

    stale = []
    for path, content in payload().items():
        if arguments.check:
            if not path.exists() or path.read_text(encoding="utf-8") != content:
                stale.append(path.relative_to(ROOT))
        else:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(content, encoding="utf-8")
            print(f"{path.relative_to(ROOT)} : {len(content) // 1024} Ko")

    if arguments.check:
        if stale:
            print("assets périmés : " + ", ".join(map(str, stale)), file=sys.stderr)
            print("relancer : python3 tools/export_mobile_assets.py", file=sys.stderr)
            return 1
        print("assets mobile à jour")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
