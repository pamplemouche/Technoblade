#!/usr/bin/env python3
"""Construit un corpus de style « Technoblade » en français à partir de YouTube.

Le script récupère les sous-titres (manuels ou automatiques) de vidéos YouTube,
les découpe en phrases courtes, puis — si demandé — les traduit en français avec
un modèle compatible OpenAI. Le résultat est un fichier corpus.json que
l'application peut charger (menu « Modèle » puis import du corpus).

Usage :
    python3 tools/ingest_youtube.py --out corpus_youtube.json \
        "https://www.youtube.com/watch?v=XXXX" "YYYY"

    # traduction en français via un serveur local (Ollama, LM Studio…)
    OPENAI_BASE_URL=http://127.0.0.1:11434/v1 \
    TRANSLATE_MODEL=llama3.1 \
    python3 tools/ingest_youtube.py --translate --out corpus_youtube.json "https://youtu.be/XXXX"

    # vérification hors ligne de la logique de découpage/fusion
    python3 tools/ingest_youtube.py --selftest

Notes d'usage raisonnable : le corpus ne conserve que des phrases courtes, dans
le but d'apprendre un style de parole (rythme, tics de langage, humour). Aucun
sous-titre complet n'est redistribué. Respectez les conditions d'utilisation de
YouTube et les droits des ayants droit.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any, Iterable

USER_AGENT = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/124.0 Safari/537.36"
)
CACHE_DIR = Path(".corpus-cache")
MAX_LINES_PER_VIDEO = 250
MAX_LINE_LENGTH = 180
NOISE = re.compile(r"\[(music|musique|applause|applaudissements|laughter|rires)\]", re.I)


# --------------------------------------------------------------------------
# Extraction des identifiants et récupération des sous-titres
# --------------------------------------------------------------------------

def video_id(value: str) -> str | None:
    value = value.strip()
    if re.fullmatch(r"[A-Za-z0-9_-]{11}", value):
        return value
    patterns = [
        r"(?:v=|/v/|youtu\.be/|/embed/|/shorts/)([A-Za-z0-9_-]{11})",
    ]
    for pattern in patterns:
        match = re.search(pattern, value)
        if match:
            return match.group(1)
    return None


def http_get(url: str, timeout: int = 30) -> bytes:
    request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(request, timeout=timeout) as response:
        return response.read()


def captions_via_ytdlp(identifier: str, workdir: Path) -> list[str]:
    """Récupère les sous-titres avec yt-dlp s'il est installé."""
    if shutil.which("yt-dlp") is None:
        return []
    target = workdir / f"{identifier}.%(ext)s"
    command = [
        "yt-dlp",
        "--skip-download",
        "--write-subs",
        "--write-auto-subs",
        "--sub-langs", "fr.*,fr,en.*,en",
        "--sub-format", "json3/vtt/best",
        "--no-warnings",
        "--no-playlist",
        "-o", str(target),
        f"https://www.youtube.com/watch?v={identifier}",
    ]
    try:
        subprocess.run(command, check=False, capture_output=True, timeout=180)
    except (subprocess.TimeoutExpired, OSError):
        return []

    lines: list[str] = []
    for path in sorted(workdir.glob(f"{identifier}*")):
        if path.suffix in {".json3", ".json"}:
            lines.extend(parse_json3(path.read_text(encoding="utf-8", errors="ignore")))
        elif path.suffix == ".vtt":
            lines.extend(parse_vtt(path.read_text(encoding="utf-8", errors="ignore")))
    return lines


def extract_player_response(html: str) -> dict | None:
    marker = "ytInitialPlayerResponse"
    index = html.find(marker)
    if index < 0:
        return None
    brace = html.find("{", index)
    if brace < 0:
        return None
    depth = 0
    in_string = False
    escaped = False
    for position in range(brace, len(html)):
        char = html[position]
        if in_string:
            if escaped:
                escaped = False
            elif char == "\\":
                escaped = True
            elif char == '"':
                in_string = False
            continue
        if char == '"':
            in_string = True
        elif char == "{":
            depth += 1
        elif char == "}":
            depth -= 1
            if depth == 0:
                try:
                    return json.loads(html[brace:position + 1])
                except json.JSONDecodeError:
                    return None
    return None


def captions_via_timedtext(identifier: str) -> list[str]:
    """Repli sans dépendance : lit les pistes de sous-titres de la page vidéo."""
    try:
        html = http_get(f"https://www.youtube.com/watch?v={identifier}").decode("utf-8", "ignore")
    except (urllib.error.URLError, OSError):
        return []
    player = extract_player_response(html) or {}
    tracks = (
        player.get("captions", {})
        .get("playerCaptionsTracklistRenderer", {})
        .get("captionTracks", [])
    )
    if not tracks:
        return []

    def rank(track: dict) -> tuple[int, int]:
        code = track.get("languageCode", "")
        if code.startswith("fr"):
            return (0, 0)
        if code.startswith("en"):
            return (1, 0)
        return (2, 0)

    best = sorted(tracks, key=rank)[0]
    base = best.get("baseUrl", "")
    if not base:
        return []
    separator = "&" if "?" in base else "?"
    lines: list[str] = []
    for suffix in ("&fmt=json3", ""):
        try:
            payload = http_get(base + separator + suffix.lstrip("&") if suffix else base)
        except (urllib.error.URLError, OSError):
            continue
        text = payload.decode("utf-8", "ignore")
        if suffix:
            lines = parse_json3(text)
        else:
            lines = parse_xml_transcript(text)
        if lines:
            break
    return lines


def parse_json3(payload: str) -> list[str]:
    try:
        data = json.loads(payload)
    except json.JSONDecodeError:
        return []
    lines: list[str] = []
    for event in data.get("events", []):
        segments = event.get("segs") or []
        text = "".join(segment.get("utf8", "") for segment in segments)
        text = text.replace("\n", " ").strip()
        if text:
            lines.append(text)
    return lines


def parse_vtt(payload: str) -> list[str]:
    lines: list[str] = []
    for raw in payload.splitlines():
        line = raw.strip()
        if not line or line.startswith(("WEBVTT", "NOTE", "Kind:", "Language:")):
            continue
        if "-->" in line or re.fullmatch(r"\d+", line):
            continue
        line = re.sub(r"<[^>]+>", "", line)
        if line:
            lines.append(line)
    return lines


def parse_xml_transcript(payload: str) -> list[str]:
    return [re.sub(r"<[^>]+>", "", chunk) for chunk in re.findall(r"<text[^>]*>(.*?)</text>", payload, re.S)]


# --------------------------------------------------------------------------
# Nettoyage et découpage
# --------------------------------------------------------------------------

def clean_lines(raw_lines: Iterable[str]) -> list[str]:
    seen: set[str] = set()
    result: list[str] = []
    for raw in raw_lines:
        line = NOISE.sub(" ", raw)
        line = re.sub(r"\s+", " ", line).strip()
        if not line:
            continue
        for sentence in split_sentences(line):
            sentence = sentence.strip(" -–—")
            if len(sentence) < 12 or len(sentence) > MAX_LINE_LENGTH:
                continue
            if sentence.lower() in {"sous-titres", "subtitles", "merci d'avoir regardé"}:
                continue
            key = sentence.lower()
            if key in seen:
                continue
            seen.add(key)
            result.append(sentence)
    return result


def split_sentences(text: str) -> list[str]:
    parts = re.split(r"(?<=[.!?…])\s+", text)
    return [part for part in (p.strip() for p in parts) if part]


# --------------------------------------------------------------------------
# Découverte : recherche et métadonnées publiques
# --------------------------------------------------------------------------

SEARCH_URL = "https://www.youtube.com/results?search_query={query}&hl=fr&gl=FR"
BROWSER_HEADERS = {
    "user-agent": (
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
        "(KHTML, like Gecko) Chrome/124.0 Safari/537.36"
    ),
    "accept-language": "fr-FR,fr;q=0.9",
}


def _walk_video_renderers(node: Any, found: list[dict]) -> None:
    """Parcourt l'arbre `ytInitialData` et collecte les vidéos de la page."""
    if isinstance(node, dict):
        renderer = node.get("videoRenderer")
        if isinstance(renderer, dict):
            title = "".join(run.get("text", "") for run in renderer.get("title", {}).get("runs", []))
            snippet = ""
            for block in renderer.get("detailedMetadataSnippets", []) or []:
                snippet += "".join(
                    run.get("text", "") for run in block.get("snippetText", {}).get("runs", [])
                )
            found.append({"id": renderer.get("videoId", ""), "title": title, "snippet": snippet})
        for value in node.values():
            _walk_video_renderers(value, found)
    elif isinstance(node, list):
        for value in node:
            _walk_video_renderers(value, found)


def search_videos(query: str, limit: int = 20) -> list[dict]:
    """Résultats de recherche publics : identifiant, titre, extrait de description.

    On ne lit que les métadonnées de la page de résultats — pas les vidéos, pas
    les sous-titres. C'est ce que la page affiche à tout visiteur.
    """
    url = SEARCH_URL.format(query=urllib.parse.quote_plus(query))
    request = urllib.request.Request(url, headers=BROWSER_HEADERS)
    try:
        html = urllib.request.urlopen(request, timeout=30).read().decode("utf-8", "ignore")
    except (urllib.error.URLError, OSError) as error:
        print(f"recherche « {query} » impossible : {error}", file=sys.stderr)
        return []

    marker = "var ytInitialData = "
    start = html.find(marker)
    if start < 0:
        return []
    start += len(marker)
    end = html.find(";</script>", start)
    if end < 0:
        return []
    try:
        data = json.loads(html[start:end])
    except json.JSONDecodeError:
        return []

    found: list[dict] = []
    _walk_video_renderers(data, found)
    unique: dict[str, dict] = {}
    for video in found:
        if video["id"] and video["id"] not in unique:
            unique[video["id"]] = video
    return list(unique.values())[:limit]


def search_lines(queries: Iterable[str], limit: int = 20) -> tuple[list[str], list[str]]:
    """Phrases tirées des titres et extraits, plus la liste des vidéos vues."""
    raw: list[str] = []
    identifiers: list[str] = []
    for query in queries:
        videos = search_videos(query, limit)
        print(f"« {query} » : {len(videos)} vidéos")
        for video in videos:
            identifiers.append(video["id"])
            raw.append(video["title"])
            raw.append(video["snippet"])
    return clean_lines(raw), identifiers


def append_to_corpus(lines: Iterable[str], path: Path, marker: str) -> int:
    """Ajoute des phrases au corpus d'entraînement, sans doublon.

    Le fichier `corpus.txt` alimente `technomind train` ; on y ajoute une section
    datée pour pouvoir la retirer ou la remplacer facilement.
    """
    existing = path.read_text(encoding="utf-8") if path.exists() else ""
    known = {line.strip().lower() for line in existing.splitlines() if line.strip()}
    added: list[str] = []
    for line in lines:
        key = line.strip().lower()
        if not key or key in known:
            continue
        known.add(key)
        added.append(line.strip())
    if not added:
        return 0
    separator = "" if existing.endswith("\n") or not existing else "\n"
    block = f"{separator}\n## {marker}\n" + "\n".join(added) + "\n"
    path.write_text(existing + block, encoding="utf-8")
    return len(added)


# --------------------------------------------------------------------------
# Traduction facultative
# --------------------------------------------------------------------------

def translate_lines(lines: list[str], batch_size: int = 20) -> list[str]:
    base_url = os.environ.get("OPENAI_BASE_URL", "").rstrip("/")
    model = os.environ.get("TRANSLATE_MODEL", "")
    api_key = os.environ.get("OPENAI_API_KEY", "")
    if not base_url or not model:
        print("Traduction ignorée : définissez OPENAI_BASE_URL et TRANSLATE_MODEL.", file=sys.stderr)
        return lines

    translated: list[str] = []
    for start in range(0, len(lines), batch_size):
        batch = lines[start:start + batch_size]
        prompt = (
            "Traduis chaque phrase en français, avec le ton d'un youtubeur de jeu vidéo : "
            "familier, direct, drôle. Garde une phrase par ligne, sans numérotation. "
            "Réponds uniquement avec les lignes traduites.\n\n" + "\n".join(batch)
        )
        body = json.dumps({
            "model": model,
            "messages": [
                {"role": "system", "content": "Tu es un traducteur de sous-titres. Réponds ligne par ligne."},
                {"role": "user", "content": prompt},
            ],
            "temperature": 0.4,
        }).encode("utf-8")
        request = urllib.request.Request(
            base_url + "/chat/completions",
            data=body,
            headers={"Content-Type": "application/json", **({"Authorization": f"Bearer {api_key}"} if api_key else {})},
        )
        try:
            with urllib.request.urlopen(request, timeout=120) as response:
                payload = json.loads(response.read().decode("utf-8"))
            content = payload["choices"][0]["message"]["content"]
            produced = [line.strip(" -–—\t") for line in content.splitlines() if line.strip()]
            translated.extend(produced[:len(batch)] if produced else batch)
        except (urllib.error.URLError, OSError, KeyError, json.JSONDecodeError) as error:
            print(f"Traduction impossible ({error}), lignes d'origine conservées.", file=sys.stderr)
            translated.extend(batch)
        time.sleep(0.2)
    return translated


# --------------------------------------------------------------------------
# Corpus
# --------------------------------------------------------------------------

def build_corpus(identifiers: list[str], translate: bool) -> dict:
    CACHE_DIR.mkdir(exist_ok=True)
    all_lines: list[str] = []
    for identifier in identifiers:
        cache = CACHE_DIR / f"{identifier}.json"
        if cache.exists():
            cached = json.loads(cache.read_text(encoding="utf-8"))
            print(f"{identifier} : {len(cached)} lignes (cache)")
            all_lines.extend(cached)
            continue

        with tempfile.TemporaryDirectory() as temporary:
            raw = captions_via_ytdlp(identifier, Path(temporary))
        if not raw:
            raw = captions_via_timedtext(identifier)
        cleaned = clean_lines(raw)[:MAX_LINES_PER_VIDEO]
        cache.write_text(json.dumps(cleaned, ensure_ascii=False), encoding="utf-8")
        print(f"{identifier} : {len(cleaned)} lignes")
        all_lines.extend(cleaned)

    lines = clean_lines(all_lines)
    if translate:
        lines = translate_lines(lines)
        lines = clean_lines(lines)

    return {
        "version": 1,
        "locale": "fr",
        "source": "youtube:" + ",".join(identifiers),
        "lines": lines,
    }


def merge_with_existing(corpus: dict, output: Path) -> dict:
    if not output.exists():
        return corpus
    try:
        existing = json.loads(output.read_text(encoding="utf-8"))
    except (json.JSONDecodeError, OSError):
        return corpus
    seen = {line.strip().lower() for line in existing.get("lines", [])}
    merged = list(existing.get("lines", []))
    for line in corpus["lines"]:
        key = line.strip().lower()
        if key and key not in seen:
            seen.add(key)
            merged.append(line)
    existing["lines"] = merged
    existing["source"] = existing.get("source", "personnalisé") + " + " + corpus["source"]
    return existing


# --------------------------------------------------------------------------
# Auto-test (aucun réseau)
# --------------------------------------------------------------------------

def selftest() -> int:
    failures = 0

    def check(condition: bool, label: str) -> None:
        nonlocal failures
        if not condition:
            failures += 1
            print(f"ÉCHEC : {label}")
        else:
            print(f"ok : {label}")

    check(video_id("https://www.youtube.com/watch?v=dQw4w9WgXcQ") == "dQw4w9WgXcQ", "identifiant depuis une URL")
    check(video_id("dQw4w9WgXcQ") == "dQw4w9WgXcQ", "identifiant brut")
    check(video_id("https://youtu.be/dQw4w9WgXcQ?t=10") == "dQw4w9WgXcQ", "identifiant youtu.be")
    check(video_id("pas une vidéo") is None, "URL invalide")

    sentences = split_sentences("Bonjour chat. On y va ! Tu es prêt ?")
    check(sentences == ["Bonjour chat.", "On y va !", "Tu es prêt ?"], "découpage en phrases")

    cleaned = clean_lines([
        "[Music] la la la",
        "Technoblade ne meurt jamais.",
        "Technoblade ne meurt jamais.",
        "trop court",
        "x" * 400,
    ])
    check(cleaned == ["Technoblade ne meurt jamais."], "nettoyage et déduplication")

    json3 = json.dumps({"events": [{"segs": [{"utf8": "Bonjour "}, {"utf8": "chat."}]}]})
    check(parse_json3(json3) == ["Bonjour chat."], "analyse json3")

    vtt = "WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nBonjour <c>chat</c>\n"
    check(parse_vtt(vtt) == ["Bonjour chat"], "analyse vtt")

    xml = '<transcript><text start="0">Salut chat</text></transcript>'
    check(parse_xml_transcript(xml) == ["Salut chat"], "analyse XML")

    with tempfile.TemporaryDirectory() as temporary:
        output = Path(temporary) / "corpus.json"
        output.write_text(json.dumps({"version": 1, "locale": "fr", "source": "base",
                                      "lines": ["un", "deux"]}), encoding="utf-8")
        merged = merge_with_existing({"version": 1, "locale": "fr", "source": "youtube:x",
                                      "lines": ["deux", "trois"]}, output)
        check(merged["lines"] == ["un", "deux", "trois"], "fusion sans doublon")
        check("youtube:x" in merged["source"], "source fusionnée")

    print("")
    if failures:
        print(f"{failures} vérification(s) en échec")
        return 1
    print("Auto-test réussi")
    return 0


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description="Corpus de style Technoblade depuis YouTube")
    parser.add_argument("videos", nargs="*", help="URL ou identifiants de vidéos YouTube")
    parser.add_argument("--out", default="corpus_youtube.json", help="fichier corpus de sortie")
    parser.add_argument("--translate", action="store_true",
                        help="traduire en français via OPENAI_BASE_URL / TRANSLATE_MODEL")
    parser.add_argument("--merge", action="store_true", help="fusionner avec le corpus existant")
    parser.add_argument("--selftest", action="store_true", help="vérifications hors ligne")
    parser.add_argument("--queries", metavar="FICHIER",
                        help="fichier de requêtes, une par ligne (commentaires # ignorés)")
    parser.add_argument("--search", action="append", default=[], metavar="REQUÊTE",
                        help="chercher des vidéos (répétable) : « tutoriel ferme à fer bedrock »")
    parser.add_argument("--limit", type=int, default=20, help="vidéos par recherche (défaut 20)")
    parser.add_argument("--search-only", action="store_true",
                        help="ne garder que titres et extraits (aucun sous-titre téléchargé)")
    parser.add_argument("--append-corpus", metavar="FICHIER",
                        help="ajouter les phrases au corpus d'entraînement (corpus.txt)")
    parser.add_argument("--marker", default="", help="titre de la section ajoutée au corpus")
    arguments = parser.parse_args(argv)

    if arguments.selftest:
        return selftest()

    lines: list[str] = []
    identifiers = [identifier for identifier in (video_id(v) for v in arguments.videos) if identifier]

    queries = list(arguments.search)
    if arguments.queries:
        path = Path(arguments.queries)
        queries += [
            line.strip() for line in path.read_text(encoding="utf-8").splitlines()
            if line.strip() and not line.lstrip().startswith("#")
        ]
    if queries:
        found_lines, found_ids = search_lines(queries, arguments.limit)
        lines.extend(found_lines)
        identifiers.extend(identifier for identifier in found_ids if identifier not in identifiers)
        print(f"métadonnées : {len(found_lines)} phrases, {len(identifiers)} vidéos au total")

    if queries and arguments.search_only:
        if not lines:
            parser.error("aucune phrase trouvée : YouTube a peut-être renvoyé une page vide")
        target = Path(arguments.append_corpus) if arguments.append_corpus else None
        if target:
            marker = arguments.marker or time.strftime("youtube %Y-%m-%d %H:%M")
            added = append_to_corpus(lines, target, marker)
            print(f"{added} phrases ajoutées à {target}")
        else:
            for line in lines:
                print(line)
        return 0

    if not identifiers:
        parser.error("aucune vidéo valide fournie (essayez --selftest ou --search)")

    corpus = build_corpus(identifiers, arguments.translate)
    corpus["lines"] = clean_lines(list(lines) + list(corpus["lines"]))
    output = Path(arguments.out)
    if arguments.merge:
        corpus = merge_with_existing(corpus, output)

    output.write_text(json.dumps(corpus, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"\n{len(corpus['lines'])} lignes écrites dans {output}")

    if arguments.append_corpus:
        marker = arguments.marker or time.strftime("youtube %Y-%m-%d %H:%M")
        added = append_to_corpus(corpus["lines"], Path(arguments.append_corpus), marker)
        print(f"{added} phrases ajoutées à {arguments.append_corpus}")

    print("Chargez ce fichier dans l'application (onglet « Modèle ») ou copiez-le dans "
          "Sources/TechnoCore/Resources/corpus.json pour l'embarquer.")
    return 0




if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
