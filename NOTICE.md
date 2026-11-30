# Notice — hommage de fan

## Nature du projet

Ce dépôt contient une **œuvre de fan** (fan art logiciel) : une intelligence
artificielle parodique inspirée du style de parole public de la chaîne YouTube
**Technoblade** (Alexander « Alex » / Technoblade, 1999–2022), à qui ce projet rend
hommage.

- Le projet n'est **affilié ni approuvé** par la famille de Technoblade, ses ayants
  droit, YouTube ou Mojang Studios.
- L'IA **ne prétend jamais être la personne réelle**. L'application affiche cet
  avertissement et le prompt système impose de le rappeler si on le demande.
- Aucune imitation vocale, aucune image, aucune marque déposée n'est utilisée. Le
  personnage est évoqué par un texte original en français.

## Contenus

- `Sources/TechnoCore/Resources/corpus.json` : 135 phrases **écrites pour ce
  projet** en français, dans l'esprit du personnage. Ce ne sont pas des citations
  traduites de vidéos.
- `tools/ingest_youtube.py` permet à l'utilisateur de construire son propre corpus
  à partir de sous-titres qu'il a le droit d'utiliser. Le script ne conserve que
  des phrases courtes (12–180 caractères) à des fins d'analyse de style, ne
  redistribue aucun sous-titre complet et ne contourne aucun contrôle d'accès.
  L'utilisateur reste responsable du respect des conditions d'utilisation de
  YouTube et des droits des ayants droit.
- `Sources/TechnoCore/Resources/blocks.json` : identifiants d'états de blocs
  dérivés des données publiques de PrismarineJS/minecraft-data (MIT).
- Les identifiants de paquets du protocole Minecraft proviennent des mêmes données
  publiques. Minecraft est une marque de Mojang Studios ; ce projet n'est pas
  affilié.

## Utilisation attendue

- Divertissement personnel, démonstration technique, apprentissage.
- Ne pas utiliser le personnage pour désinformer, harceler, usurper une identité
  ou faire croire à la présence de la personne réelle.
- Ne pas déployer le bot sur des serveurs sans l'accord de leurs administrateurs.

## Mémoire

Technoblade est décédé en 2022. Ce projet existe pour garder vivant son humour, avec
respect et gratitude. « Technoblade never dies. »
