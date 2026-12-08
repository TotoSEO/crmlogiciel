/**
 * Worker placé DEVANT les assets statiques (pas de SSR).
 *
 * Rôles :
 *  0) Canonicalisation du domaine : http:// → https:// et www. → apex (sans www),
 *     en 301, chemin et query préservés (évite le contenu dupliqué et le www en 404).
 *  1) Rattraper les anciennes URLs WordPress à QUERY STRING
 *     (?p=, ?page_id=, ?cat=, ?m=, ?paged=, ?s=, ?attachment_id=) et les flux
 *     RSS (/feed/, /xxx/feed/) — que public/_redirects ne peut pas matcher car il
 *     ne lit que le CHEMIN — et les renvoyer en 301 vers l'accueil (cohérent avec le
 *     plan : ?p=5 → /). Préserve le « jus » des vieux backlinks indexés en ?p=N.
 *  2) Mesure d'audience sans cookie (worker/stats.js) : réception des événements
 *     du navigateur sur POST /api/p, et journal des passages de robots (IA et
 *     moteurs) sur les pages, que ces robots ne signalent pas eux-mêmes.
 *  3) Tableau de bord privé /stats/ (worker/dashboard.js), protégé par mot de passe.
 *
 * Tout le reste (pages, assets, redirections de chemin de _redirects, en-têtes
 * de _headers) est délégué tel quel à ASSETS. Filet de sécurité : toute erreur
 * retombe sur ASSETS, le site ne peut jamais être cassé par ce Worker.
 *
 * Les paramètres NON WordPress (utm_*, gclid, fbclid, etc.) passent sans
 * redirection : ils ne déclenchent pas la règle.
 */
import { classifyBot, handleCollect, isTrackedPath, logBot } from './stats.js';
import { handleDashboard } from './dashboard.js';

const WP_QUERY_KEYS = ['p', 'page_id', 'cat', 'm', 'paged', 's', 'attachment_id', 'feed'];

export default {
  async fetch(request, env) {
    try {
      const url = new URL(request.url);

      // 0) Canonical : forcer https + domaine apex (sans www). Chemin et query
      //    préservés → un lien http:// ou www. renvoie en 301 vers son équivalent.
      if (url.protocol === 'http:' || url.hostname.startsWith('www.')) {
        url.protocol = 'https:';
        url.hostname = url.hostname.replace(/^www\./, '');
        return Response.redirect(url.toString(), 301);
      }

      // 1) Anciennes URLs WordPress à query string → 301 vers l'accueil.
      if (WP_QUERY_KEYS.some((k) => url.searchParams.has(k))) {
        return Response.redirect(`${url.origin}/`, 301);
      }

      // 2) Flux RSS WordPress (/feed/, /comments/feed/, /slug/feed/) → 301 accueil.
      if (/\/feed\/?$/i.test(url.pathname)) {
        return Response.redirect(`${url.origin}/`, 301);
      }

      // 3) Mesure d'audience : événements envoyés par le navigateur.
      if (url.pathname === '/api/p') return handleCollect(request, env);

      // 4) Tableau de bord privé (404 tant que STATS_PASSWORD n'est pas défini).
      if (url.pathname === '/stats' || url.pathname.startsWith('/stats/')) {
        const dash = await handleDashboard(request, env);
        if (dash) return dash;
      }

      // 5) Tout le reste : assets statiques (qui appliquent _redirects et _headers).
      const response = await env.ASSETS.fetch(request);

      // 6) Passage d'un robot sur une page : noté après coup, sans rien changer à la réponse.
      try {
        if (env.STATS && (request.method === 'GET' || request.method === 'HEAD') && isTrackedPath(url.pathname)) {
          const bot = classifyBot(request);
          if (bot) logBot(env, bot, url.pathname, response.status);
        }
      } catch {
        /* la mesure ne doit jamais gêner le service */
      }
      return response;
    } catch {
      return env.ASSETS.fetch(request);
    }
  },
};
