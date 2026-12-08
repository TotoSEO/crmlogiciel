/**
 * Mesure d'audience sans cookie et journal des robots IA — Workers Analytics Engine.
 *
 * Deux sources d'événements, écrits dans le jeu de données lié à env.STATS :
 *  - le navigateur des visiteurs (script de src/components/Analytics.astro) envoie
 *    en POST /api/p : pages vues, temps actif sur la page, clics vers d'autres sites ;
 *  - le Worker note lui-même le passage des robots (IA et moteurs de recherche) sur
 *    les pages HTML, puisque ces robots n'exécutent pas de JavaScript.
 *
 * Aucune donnée personnelle n'est écrite : ni adresse IP, ni identifiant, ni
 * user-agent complet. Seulement le chemin de la page, la source de la visite
 * (catégorie et domaine), le pays (déduit par Cloudflare) et le type d'appareil.
 *
 * Schéma d'un point (mêmes positions pour tous les types) :
 *   index1  : type ('pv' page vue | 'eng' temps actif | 'out' clic sortant | 'bot' robot)
 *   blob1   : type
 *   blob2   : chemin de la page
 *   blob3   : pv : catégorie de source | out : domaine cible | bot : rôle du robot
 *   blob4   : pv : nom de la source    | out : URL cible     | bot : nom du robot
 *   blob5   : pv : domaine référent    | out : texte du lien | bot : opérateur
 *   blob6   : pv : pays                | bot : assistant
 *   blob7   : pv : appareil            | bot : statut HTTP
 *   double1 : page vue (1)             double4 : secondes actives
 *   double2 : début de visite (1)      double5 : clic sortant (1)
 *   double3 : (réservé)                double6 : passage de robot (1)
 */

/* ---------- Robots ---------- */

/**
 * Rôles :
 *  - 'reponse'      : l'assistant lit la page en direct pour répondre à un utilisateur
 *  - 'index'        : indexation pour les réponses des moteurs IA (citations)
 *  - 'entrainement' : collecte pour l'entraînement des modèles
 *  - 'moteur'       : moteur de recherche classique (pour comparaison)
 * L'ordre compte : les motifs les plus précis d'abord.
 */
export const BOTS = [
  { re: /ChatGPT-User/i, name: 'ChatGPT-User', operator: 'OpenAI', assistant: 'ChatGPT', role: 'reponse' },
  { re: /Claude-User/i, name: 'Claude-User', operator: 'Anthropic', assistant: 'Claude', role: 'reponse' },
  { re: /Perplexity-User/i, name: 'Perplexity-User', operator: 'Perplexity', assistant: 'Perplexity', role: 'reponse' },
  { re: /MistralAI-User/i, name: 'MistralAI-User', operator: 'Mistral AI', assistant: 'Le Chat', role: 'reponse' },
  { re: /DuckAssistBot/i, name: 'DuckAssistBot', operator: 'DuckDuckGo', assistant: 'DuckAssist', role: 'reponse' },
  { re: /Meta-ExternalFetcher/i, name: 'Meta-ExternalFetcher', operator: 'Meta', assistant: 'Meta AI', role: 'reponse' },
  { re: /Google-NotebookLM/i, name: 'Google-NotebookLM', operator: 'Google', assistant: 'NotebookLM', role: 'reponse' },

  { re: /OAI-SearchBot/i, name: 'OAI-SearchBot', operator: 'OpenAI', assistant: 'ChatGPT', role: 'index' },
  { re: /Claude-SearchBot/i, name: 'Claude-SearchBot', operator: 'Anthropic', assistant: 'Claude', role: 'index' },
  { re: /PerplexityBot/i, name: 'PerplexityBot', operator: 'Perplexity', assistant: 'Perplexity', role: 'index' },
  { re: /YouBot/i, name: 'YouBot', operator: 'You.com', assistant: 'You.com', role: 'index' },
  { re: /Amazonbot/i, name: 'Amazonbot', operator: 'Amazon', assistant: 'Alexa', role: 'index' },

  { re: /GPTBot/i, name: 'GPTBot', operator: 'OpenAI', assistant: '', role: 'entrainement' },
  { re: /ClaudeBot/i, name: 'ClaudeBot', operator: 'Anthropic', assistant: '', role: 'entrainement' },
  { re: /CCBot/i, name: 'CCBot', operator: 'Common Crawl', assistant: '', role: 'entrainement' },
  { re: /Meta-ExternalAgent/i, name: 'Meta-ExternalAgent', operator: 'Meta', assistant: '', role: 'entrainement' },
  { re: /Bytespider/i, name: 'Bytespider', operator: 'ByteDance', assistant: '', role: 'entrainement' },
  { re: /cohere-ai|cohere-training-data-crawler/i, name: 'Cohere', operator: 'Cohere', assistant: '', role: 'entrainement' },
  { re: /AI2Bot/i, name: 'AI2Bot', operator: 'Allen Institute for AI', assistant: '', role: 'entrainement' },

  { re: /Googlebot/i, name: 'Googlebot', operator: 'Google', assistant: '', role: 'moteur' },
  { re: /bingbot/i, name: 'Bingbot', operator: 'Microsoft', assistant: '', role: 'moteur' },
  { re: /Applebot/i, name: 'Applebot', operator: 'Apple', assistant: '', role: 'moteur' },
  { re: /Qwantbot/i, name: 'Qwantbot', operator: 'Qwant', assistant: '', role: 'moteur' },
  { re: /DuckDuckBot/i, name: 'DuckDuckBot', operator: 'DuckDuckGo', assistant: '', role: 'moteur' },
  { re: /YandexBot/i, name: 'YandexBot', operator: 'Yandex', assistant: '', role: 'moteur' },
];

/** Robot identifié par son user-agent (ou l'en-tête Signature-Agent de l'agent ChatGPT). */
export function classifyBot(request) {
  const ua = request.headers.get('user-agent') || '';
  for (const b of BOTS) if (b.re.test(ua)) return b;
  const sig = request.headers.get('signature-agent') || '';
  if (/chatgpt\.com/i.test(sig)) {
    return { name: 'ChatGPT Agent', operator: 'OpenAI', assistant: 'ChatGPT', role: 'reponse' };
  }
  return null;
}

/** Tout ce qui ressemble à un automate (pour ne pas compter de fausses visites). */
const AUTOMATE = /bot|crawl|spider|slurp|headless|lighthouse|pagespeed|preview|fetcher|python|curl|wget|axios|node-fetch|go-http/i;

export function isAutomate(request) {
  const ua = request.headers.get('user-agent') || '';
  return !ua || AUTOMATE.test(ua) || !!classifyBot(request);
}

/** Pages dont on note le passage des robots : HTML et fichiers lus par les IA. */
export function isTrackedPath(pathname) {
  if (pathname === '/robots.txt' || pathname === '/llms.txt' || pathname === '/sitemap.xml') return true;
  if (pathname.startsWith('/_astro/') || pathname.startsWith('/images/') || pathname.startsWith('/fonts/')) {
    return false;
  }
  if (pathname.startsWith('/api/') || pathname.startsWith('/stats')) return false;
  const last = pathname.split('/').pop() || '';
  return pathname.endsWith('/') || !last.includes('.');
}

/* ---------- Sources des visites ---------- */

const IA = [
  [/(^|\.)chatgpt\.com$|(^|\.)chat\.openai\.com$/, 'ChatGPT'],
  [/(^|\.)perplexity\.ai$/, 'Perplexity'],
  [/(^|\.)claude\.ai$/, 'Claude'],
  [/^gemini\.google\.com$|^bard\.google\.com$/, 'Gemini'],
  [/^notebooklm\.google\.com$/, 'NotebookLM'],
  [/(^|\.)copilot\.microsoft\.com$|^copilot\.cloud\.microsoft$|^edgeservices\.bing\.com$/, 'Copilot'],
  [/^chat\.mistral\.ai$/, 'Le Chat (Mistral)'],
  [/^chat\.deepseek\.com$/, 'DeepSeek'],
  [/(^|\.)meta\.ai$/, 'Meta AI'],
  [/(^|\.)grok\.com$/, 'Grok'],
  [/(^|\.)you\.com$/, 'You.com'],
  [/(^|\.)poe\.com$/, 'Poe'],
  [/(^|\.)phind\.com$/, 'Phind'],
];

/** utm_source ajouté par certains assistants à leurs liens (ex. utm_source=chatgpt.com). */
const IA_UTM = [
  [/chatgpt|openai/i, 'ChatGPT'],
  [/perplexity/i, 'Perplexity'],
  [/claude|anthropic/i, 'Claude'],
  [/gemini/i, 'Gemini'],
  [/copilot/i, 'Copilot'],
  [/mistral/i, 'Le Chat (Mistral)'],
  [/deepseek/i, 'DeepSeek'],
];

const RECHERCHE = [
  [/(^|\.)google\.[a-z.]+$/, 'Google'],
  [/(^|\.)bing\.com$/, 'Bing'],
  [/(^|\.)duckduckgo\.com$/, 'DuckDuckGo'],
  [/(^|\.)qwant\.com$/, 'Qwant'],
  [/(^|\.)ecosia\.org$/, 'Ecosia'],
  [/(^|\.)yahoo\.[a-z.]+$/, 'Yahoo'],
  [/^search\.brave\.com$/, 'Brave'],
  [/(^|\.)yandex\.[a-z.]+$/, 'Yandex'],
  [/(^|\.)startpage\.com$/, 'Startpage'],
  [/(^|\.)lilo\.org$/, 'Lilo'],
];

const SOCIAUX = [
  [/(^|\.)linkedin\.com$|^lnkd\.in$/, 'LinkedIn'],
  [/(^|\.)facebook\.com$|^fb\.me$/, 'Facebook'],
  [/^t\.co$|(^|\.)x\.com$|(^|\.)twitter\.com$/, 'X'],
  [/(^|\.)instagram\.com$/, 'Instagram'],
  [/(^|\.)youtube\.com$|^youtu\.be$/, 'YouTube'],
  [/(^|\.)reddit\.com$/, 'Reddit'],
  [/(^|\.)pinterest\.[a-z.]+$/, 'Pinterest'],
  [/(^|\.)tiktok\.com$/, 'TikTok'],
];

function match(list, value) {
  for (const [re, name] of list) if (re.test(value)) return name;
  return '';
}

/**
 * Catégorie de la source d'une visite : 'ia', 'recherche', 'social', 'direct',
 * 'interne' ou 'site'. Les clics depuis AI Overviews / AI Mode de Google arrivent
 * avec google.com en référent : ils sont comptés en recherche, faute de signal.
 */
export function classifySource(referrer, utmSource, siteHost) {
  let host = '';
  try {
    if (referrer) host = new URL(referrer).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    host = '';
  }
  const utm = (utmSource || '').slice(0, 60);
  const iaUtm = utm ? match(IA_UTM, utm) : '';
  if (iaUtm) return { category: 'ia', name: iaUtm, host };
  if (!host) return { category: 'direct', name: 'Accès direct', host: '' };
  if (host === siteHost.replace(/^www\./, '')) return { category: 'interne', name: 'Navigation interne', host };
  const ia = match(IA, host);
  if (ia) return { category: 'ia', name: ia, host };
  const se = match(RECHERCHE, host);
  if (se) return { category: 'recherche', name: se, host };
  const so = match(SOCIAUX, host);
  if (so) return { category: 'social', name: so, host };
  return { category: 'site', name: host, host };
}

export function deviceType(ua) {
  if (/iPad|Tablet|PlayBook|Silk|Kindle/i.test(ua) || (/Android/i.test(ua) && !/Mobile/i.test(ua))) {
    return 'tablette';
  }
  if (/Mobi|iPhone|Android|IEMobile|Opera Mini/i.test(ua)) return 'mobile';
  return 'ordinateur';
}

/* ---------- Écriture ---------- */

const clip = (s, n) => String(s ?? '').slice(0, n);

function cleanPath(p) {
  const s = clip(p, 300);
  if (!s.startsWith('/')) return '';
  return s.split('?')[0].split('#')[0].slice(0, 200);
}

function write(env, type, blobs, doubles) {
  if (!env.STATS) return;
  const d = [0, 0, 0, 0, 0, 0];
  for (const [i, v] of Object.entries(doubles)) d[Number(i)] = v;
  env.STATS.writeDataPoint({ indexes: [type], blobs: [type, ...blobs].map((b) => clip(b, 300)), doubles: d });
}

/** Passage d'un robot sur une page (appelé par le Worker, après la réponse). */
export function logBot(env, bot, pathname, status) {
  write(env, 'bot', [pathname, bot.role, bot.name, bot.operator, bot.assistant || '', String(status)], { 5: 1 });
}

/** POST /api/p : événement envoyé par le navigateur. Répond toujours 204. */
export async function handleCollect(request, env) {
  const done = new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });
  try {
    if (request.method !== 'POST' || isAutomate(request)) return done;
    const raw = await request.text();
    if (raw.length > 4000) return done;
    const e = JSON.parse(raw);
    const path = cleanPath(e.p);
    if (!path || path.startsWith('/stats')) return done;
    const siteHost = new URL(request.url).hostname;

    if (e.t === 'pv') {
      const src = classifySource(clip(e.r, 500), clip(e.u, 60), siteHost);
      const country = clip(request.cf?.country || '', 2);
      const device = deviceType(request.headers.get('user-agent') || '');
      const newVisit = e.ns === 1 ? 1 : 0;
      write(env, 'pv', [path, src.category, src.name, src.host, country, device], { 0: 1, 1: newVisit });
    } else if (e.t === 'eng') {
      const s = Math.max(0, Math.min(1800, Math.round(Number(e.s) || 0)));
      if (s > 0) write(env, 'eng', [path], { 3: s });
    } else if (e.t === 'out') {
      let target;
      try {
        target = new URL(clip(e.h, 500));
      } catch {
        return done;
      }
      if (!/^https?:$/.test(target.protocol) || target.hostname === siteHost) return done;
      const host = target.hostname.replace(/^www\./, '');
      const url = `${target.origin}${target.pathname}`;
      write(env, 'out', [path, host, url, clip(e.x, 80).replace(/\s+/g, ' ').trim()], { 4: 1 });
    }
  } catch {
    /* événement invalide : ignoré */
  }
  return done;
}
