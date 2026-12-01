# Console Technoblade (Cloudflare Pages)

Tableau de bord statique qui pilote `technoserver` : compte Microsoft, Realms
Bedrock, serveurs Java, chat et journal en direct. C'est un site séparé de
l'application mobile : la console ne contient aucune logique de jeu.

## Adresse du serveur

La console ne connaît pas le serveur à l'avance. Elle le lit dans cet ordre :

1. paramètre d'URL : `https://technoblade-console.pages.dev/?server=https://bot.exemple.fr`
2. `localStorage` (bouton « Connecter »)
3. défaut : `http://localhost:8787`

Le serveur doit autoriser l'origine de la console (CORS). `technoserver` accepte
`*` par défaut ; si vous restreignez, gardez l'URL Pages.

## Déploiement

```bash
npm install -g wrangler
wrangler pages deploy console --project-name=technoblade-console
```

Ou automatiquement : le workflow `.github/workflows/console.yml` déploie à chaque
poussée sur `main` quand les secrets `CLOUDFLARE_API_TOKEN` et
`CLOUDFLARE_ACCOUNT_ID` existent.

## Sécurité

* la page ne stocke aucun jeton : l'authentification Microsoft se fait par code
  d'appareil et le jeton reste dans `technoserver` ;
* `_headers` applique une CSP stricte (`script-src 'self'`), `X-Frame-Options: DENY`
  et `nosniff` ;
* un serveur exposé sur Internet doit être derrière HTTPS et une authentification
  (Cloudflare Access, par exemple) : la console seule ne protège rien.
