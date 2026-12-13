# Cœur Go Technoblade (plan)

Objectif : tenir la session Bedrock comme un vrai client, au lieu du
pseudo-client TypeScript qui négocie chaque paquet à la main.

## Architecture retenue

- Bibliothèques MIT uniquement : gophertunnel (login, chiffrement,
  resource packs réels), go-nethernet (transport Realms), go-xsapi,
  go-playfab. Aucun code Cinnabar (PolyForm Noncommercial).
- Façade Go minimale exposée à React Native : connecter un Realm ou un
  serveur, événements (état, chat, position, packs), envoi chat,
  déconnexion. Surface de binding gomobile limitée aux types simples.
- Compilation gomobile en xcframework iOS / aar Android dans les
  workflows existants (macos), module natif Expo côté React Native.
- Le pseudo-client TypeScript reste le repli tant que le cœur Go n'a
  pas fait ses preuves sur le Realm.

## Étapes

1. Façade Go + build gomobile en CI (preuve de compilation).
2. Module natif Expo + écran de test (connexion Realm, journal).
3. Parité fonctionnelle : chat, position, packs téléchargés et lus.
4. Bascule par défaut, pseudo-client en repli.

## Risques connus

- Taille IPA : runtime Go + WebRTC, à mesurer (base actuelle 12 Mo).
- Binding gomobile : types simples seulement, façade à concevoir.
- Compte et assets : compte Microsoft de l'utilisateur, aucun asset
  Mojang embarqué.
