#!/usr/bin/env python3
"""Exporte le wiki vers les assets de l'application mobile.

L'application n'appelle aucun serveur : elle embarque `wiki.json` et cherche les
fiches sur l'appareil. Ce script recopie le fichier dans `mobile/assets/`, au
format JSON que Metro sait empaqueter.

    python3 tools/export_mobile_assets.py           # écrit l'asset
    python3 tools/export_mobile_assets.py --check   # échoue si l'asset est périmé
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
WIKI = ROOT / "content" / "wiki.jsonl"
ASSET = ROOT / "mobile" / "assets" / "wiki.json"


def payload() -> str:
    chunks = [
        json.loads(line)
        for line in WIKI.read_text(encoding="utf-8").splitlines()
        if line.strip()
    ]
    if not chunks:
        raise SystemExit("wiki.jsonl est vide : lancer build_knowledge.py d'abord")
    return json.dumps(chunks, ensure_ascii=False, separators=(",", ":"))


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="vérifie sans écrire")
    arguments = parser.parse_args()

    content = payload()
    if arguments.check:
        if not ASSET.exists() or ASSET.read_text(encoding="utf-8") != content:
            print("asset périmé : relancer python3 tools/export_mobile_assets.py", file=sys.stderr)
            return 1
        print("assets mobile à jour")
        return 0

    ASSET.parent.mkdir(parents=True, exist_ok=True)
    ASSET.write_text(content, encoding="utf-8")
    print(f"{ASSET.relative_to(ROOT)} : {len(content) // 1024} Ko")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
