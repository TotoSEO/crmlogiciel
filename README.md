# crm-logiciel.fr

Guides et classements pour choisir un logiciel CRM. Site statique **Astro**,
déployé sur **Cloudflare Pages**, optimisé pour la performance, le SEO et le GEO
(tout le contenu essentiel dans le HTML source, sans JavaScript).

## Stack

- **Astro** — génération statique, HTML sans JS par défaut.
- **Tailwind v4** — moteur d'utilitaires alimenté par les tokens de la charte
  (`src/styles/tokens.css`, bloc `@theme`).
- **TypeScript** strict, **Prettier** (avec `prettier-plugin-astro`).
- **Polices auto-hébergées** en woff2 (`public/fonts`) : Space Grotesk (titres),
  Archivo (corps/UI), IBM Plex Mono (données). Aucune requête Google Fonts.
- **Contenu** en Markdown versionné (content collections) — pas de CMS, pas de BDD.

## Conventions

- URLs en minuscules, mots séparés par des tirets, **slash final** partout
  (`trailingSlash: 'always'` + `build.format: 'directory'`).
- i18n mono-langue `fr` (architecture prête pour `/en/` ultérieur).
- Styles et animations en **CSS classique** (`src/styles/`), pilotés par les
  variables de la charte. Markup sémantique, JS limité aux îlots interactifs.

## Structure

```
src/
  layouts/      BaseLayout, ArticleLayout…
  components/   Nav, Footer, Head, bibliothèque de blocs
  content/      collections Markdown
  pages/        routes Astro
  styles/       global.css, tokens.css, fonts.css, base.css, animations.css
public/
  fonts/        woff2 auto-hébergés
  images/       médias
  downloads/    lead magnets (Excel, cahier des charges)
```

## Commandes

| Commande          | Action                                  |
| ----------------- | --------------------------------------- |
| `npm run dev`     | Serveur de développement (`localhost`)  |
| `npm run build`   | Build de production dans `dist/`        |
| `npm run preview` | Prévisualise le build local             |
| `npm run check`   | Vérification TypeScript (`astro check`) |
| `npm run format`  | Formatage Prettier                      |

## Statistiques (mesure d'audience et robots IA)

Mesure interne, sans cookie ni service tiers, exemptée de consentement (voir la
politique de confidentialité, qui propose aussi un bouton d'opposition).

- **Navigateur** (`src/components/Analytics.astro`) : page vue, source de la visite
  (référent et `utm_source`), temps d'affichage réel de la page, clics vers d'autres
  sites. Envoi en `POST /api/p` ; aucun identifiant, la visite tient dans le
  `sessionStorage` de l'onglet (30 minutes d'inactivité = nouvelle visite).
- **Worker** (`worker/stats.js`) : reçoit ces événements et note lui-même le passage
  des robots sur les pages, `robots.txt`, `llms.txt` et `sitemap.xml`, classés par
  rôle : lecture en direct pour répondre (ChatGPT-User, Claude-User,
  Perplexity-User…), indexation pour les réponses IA (OAI-SearchBot,
  Claude-SearchBot, PerplexityBot…), entraînement (GPTBot, ClaudeBot, CCBot…) et
  moteurs de recherche classiques.
- **Stockage** : Workers Analytics Engine, jeu de données `crmlogiciel_stats`
  (binding `STATS` dans `wrangler.jsonc`, créé automatiquement à la première
  écriture, données conservées trois mois).
- **Tableau de bord** : `https://crm-logiciel.fr/stats/` (`worker/dashboard.js`),
  onglets Audience, Pages, Clics sortants et IA, sur 7, 30 ou 90 jours.

Mise en service du tableau de bord (une fois), dans Cloudflare > Workers & Pages >
`crmlogiciel` > Paramètres > Variables et secrets, en type **Secret** :

| Secret           | Valeur                                                                     |
| ---------------- | -------------------------------------------------------------------------- |
| `STATS_PASSWORD` | Mot de passe du tableau de bord (long et aléatoire ; identifiant libre)    |
| `CF_ACCOUNT_ID`  | Identifiant du compte Cloudflare                                           |
| `CF_API_TOKEN`   | Jeton d'API personnalisé, permission _Account > Account Analytics > Read_ |

Tant que `STATS_PASSWORD` n'existe pas, `/stats/` renvoie la page 404. Les
statistiques sont collectées dès le déploiement, même sans ces secrets.

## Roadmap

Le développement suit `Roadmap-developpement-crm-logiciel.md`, phase par phase.
**Phase 0 (Fondations) : terminée.**
