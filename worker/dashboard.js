/**
 * /stats/ — tableau de bord privé de la mesure d'audience (Workers Analytics Engine).
 *
 * Accès : authentification HTTP Basic, mot de passe dans le secret STATS_PASSWORD
 * (nom d'utilisateur libre). Sans ce secret, /stats/ n'existe pas (page 404).
 * Lecture des données : API SQL d'Analytics Engine, avec les secrets CF_ACCOUNT_ID
 * et CF_API_TOKEN (jeton « Account Analytics : Read »). Voir README, « Statistiques ».
 *
 * Onglets : Audience, Pages, Clics sortants, IA. Période : 7, 30 ou 90 jours
 * (Analytics Engine conserve les données trois mois).
 */

const DATASET = 'crmlogiciel_stats'; // doit correspondre à wrangler.jsonc
const TZ = 'Europe/Paris';
const PERIODES = [7, 30, 90];
const ONGLETS = [
  ['audience', 'Audience'],
  ['pages', 'Pages'],
  ['sorties', 'Clics sortants'],
  ['ia', 'IA'],
];

/* ---------- Accès ---------- */

async function sha256(text) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
}

async function authorized(request, env) {
  const header = request.headers.get('authorization') || '';
  if (!header.startsWith('Basic ')) return false;
  let pass = '';
  try {
    const decoded = atob(header.slice(6));
    pass = decoded.slice(decoded.indexOf(':') + 1);
  } catch {
    return false;
  }
  const [a, b] = await Promise.all([sha256(pass), sha256(env.STATS_PASSWORD)]);
  return crypto.subtle.timingSafeEqual ? crypto.subtle.timingSafeEqual(a, b) : a.every((v, i) => v === b[i]);
}

/* ---------- Requêtes ---------- */

async function sql(env, query) {
  const res = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${env.CF_ACCOUNT_ID}/analytics_engine/sql`,
    { method: 'POST', headers: { Authorization: `Bearer ${env.CF_API_TOKEN}` }, body: query },
  );
  const text = await res.text();
  if (!res.ok) throw new Error(`API SQL ${res.status} : ${text.slice(0, 300)}`);
  return JSON.parse(text).data || [];
}

const since = (days) => `timestamp > NOW() - INTERVAL '${days}' DAY`;
const before = (days) => `timestamp <= NOW() - INTERVAL '${days}' DAY`;
const n = (v) => Number(v) || 0;

/** Somme pondérée par l'échantillonnage, sur la période courante et la précédente. */
function pair(alias, field, cond, j, withPrev) {
  const cur = `sumIf(_sample_interval * ${field}, ${cond} AND ${since(j)}) AS ${alias}`;
  if (!withPrev) return cur;
  return `${cur}, sumIf(_sample_interval * ${field}, ${cond} AND ${before(j)}) AS ${alias}_prev`;
}

const QUERIES = {
  audience: (j, prev) => ({
    kpi: `SELECT ${[
      pair('pv', 'double1', "blob1 = 'pv'", j, prev),
      pair('visits', 'double2', "blob1 = 'pv'", j, prev),
      pair('secs', 'double4', "blob1 = 'eng'", j, prev),
    ].join(', ')} FROM ${DATASET} WHERE ${since(prev ? 2 * j : j)}`,
    days: `SELECT toStartOfInterval(timestamp, INTERVAL '1' DAY, '${TZ}') AS jour,
      sumIf(_sample_interval * double2, blob1 = 'pv') AS visits,
      sumIf(_sample_interval * double1, blob1 = 'pv') AS pv
      FROM ${DATASET} WHERE ${since(j)} AND blob1 = 'pv' GROUP BY jour ORDER BY jour`,
    sources: `SELECT blob3 AS cat, blob4 AS nom, SUM(_sample_interval * double2) AS visits
      FROM ${DATASET} WHERE ${since(j)} AND blob1 = 'pv' AND double2 > 0
      GROUP BY cat, nom ORDER BY visits DESC LIMIT 40`,
    devices: `SELECT blob7 AS appareil, SUM(_sample_interval * double2) AS visits
      FROM ${DATASET} WHERE ${since(j)} AND blob1 = 'pv' AND double2 > 0
      GROUP BY appareil ORDER BY visits DESC`,
    countries: `SELECT blob6 AS pays, SUM(_sample_interval * double2) AS visits
      FROM ${DATASET} WHERE ${since(j)} AND blob1 = 'pv' AND double2 > 0
      GROUP BY pays ORDER BY visits DESC LIMIT 10`,
  }),
  pages: (j) => ({
    pages: `SELECT blob2 AS page,
      sumIf(_sample_interval * double1, blob1 = 'pv') AS pv,
      sumIf(_sample_interval * double2, blob1 = 'pv') AS entrees,
      sumIf(_sample_interval * double4, blob1 = 'eng') AS secs
      FROM ${DATASET} WHERE ${since(j)} AND (blob1 = 'pv' OR blob1 = 'eng')
      GROUP BY page ORDER BY pv DESC LIMIT 100`,
  }),
  sorties: (j, prev) => ({
    kpi: `SELECT ${[
      pair('clics', 'double5', "blob1 = 'out'", j, prev),
      pair('pv', 'double1', "blob1 = 'pv'", j, prev),
    ].join(', ')} FROM ${DATASET} WHERE ${since(prev ? 2 * j : j)}`,
    cibles: `SELECT blob3 AS cible, SUM(_sample_interval * double5) AS clics
      FROM ${DATASET} WHERE ${since(j)} AND blob1 = 'out'
      GROUP BY cible ORDER BY clics DESC LIMIT 30`,
    liens: `SELECT blob2 AS page, blob4 AS url, blob5 AS texte, SUM(_sample_interval * double5) AS clics
      FROM ${DATASET} WHERE ${since(j)} AND blob1 = 'out'
      GROUP BY page, url, texte ORDER BY clics DESC LIMIT 100`,
  }),
  ia: (j, prev) => ({
    kpi: `SELECT ${[
      pair('ia', 'double2', "blob1 = 'pv' AND blob3 = 'ia'", j, prev),
      pair('visits', 'double2', "blob1 = 'pv'", j, prev),
      pair('live', 'double6', "blob1 = 'bot' AND blob3 = 'reponse'", j, prev),
      pair('idx', 'double6', "blob1 = 'bot' AND blob3 = 'index'", j, prev),
      pair('train', 'double6', "blob1 = 'bot' AND blob3 = 'entrainement'", j, prev),
      pair('se', 'double6', "blob1 = 'bot' AND blob3 = 'moteur'", j, prev),
    ].join(', ')} FROM ${DATASET} WHERE ${since(prev ? 2 * j : j)}`,
    days: `SELECT toStartOfInterval(timestamp, INTERVAL '1' DAY, '${TZ}') AS jour,
      sumIf(_sample_interval * double2, blob1 = 'pv' AND blob3 = 'ia') AS ia,
      sumIf(_sample_interval * double6, blob1 = 'bot' AND blob3 = 'reponse') AS live
      FROM ${DATASET} WHERE ${since(j)} AND (blob1 = 'pv' OR blob1 = 'bot')
      GROUP BY jour ORDER BY jour`,
    assistants: `SELECT blob4 AS ia, SUM(_sample_interval * double2) AS visits
      FROM ${DATASET} WHERE ${since(j)} AND blob1 = 'pv' AND blob3 = 'ia' AND double2 > 0
      GROUP BY ia ORDER BY visits DESC`,
    arrivees: `SELECT blob2 AS page, blob4 AS ia, SUM(_sample_interval * double2) AS visits
      FROM ${DATASET} WHERE ${since(j)} AND blob1 = 'pv' AND blob3 = 'ia' AND double2 > 0
      GROUP BY page, ia ORDER BY visits DESC LIMIT 30`,
    robots: `SELECT blob4 AS robot, blob5 AS operateur, blob3 AS role, SUM(_sample_interval * double6) AS passages
      FROM ${DATASET} WHERE ${since(j)} AND blob1 = 'bot'
      GROUP BY robot, operateur, role ORDER BY passages DESC LIMIT 40`,
    lues: `SELECT blob2 AS page,
      sumIf(_sample_interval * double6, blob3 = 'reponse') AS live,
      sumIf(_sample_interval * double6, blob3 = 'index') AS idx,
      sumIf(_sample_interval * double6, blob3 = 'entrainement') AS train
      FROM ${DATASET} WHERE ${since(j)} AND blob1 = 'bot' AND blob3 != 'moteur'
      GROUP BY page ORDER BY live DESC, idx DESC LIMIT 40`,
  }),
};

async function load(env, onglet, j) {
  const prev = j <= 30; // la période précédente doit tenir dans les trois mois conservés
  const qs = QUERIES[onglet](j, prev);
  const entries = await Promise.all(Object.entries(qs).map(async ([k, q]) => [k, await sql(env, q)]));
  return { prev, ...Object.fromEntries(entries) };
}

/* ---------- Mise en forme ---------- */

const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const fmt = (v) => new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 0 }).format(Math.round(n(v)));
const pct = (a, b) => (n(b) > 0 ? `${new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 1 }).format((100 * n(a)) / n(b))} %` : '–');

function duree(s) {
  const t = Math.round(n(s));
  if (t < 60) return `${t} s`;
  const m = Math.floor(t / 60);
  const r = t % 60;
  return r ? `${m} min ${String(r).padStart(2, '0')} s` : `${m} min`;
}

const ROLES = {
  reponse: 'Lecture en direct pour répondre',
  index: 'Indexation pour les réponses IA',
  entrainement: 'Entraînement des modèles',
  moteur: 'Moteur de recherche',
};
const CATS = {
  recherche: 'Moteurs de recherche',
  ia: 'Assistants IA',
  social: 'Réseaux sociaux',
  direct: 'Accès direct',
  site: 'Autres sites',
  interne: 'Navigation interne',
};
const PAYS = new Intl.DisplayNames(['fr'], { type: 'region' });
const pays = (code) => {
  try {
    return code ? PAYS.of(code) : 'Inconnu';
  } catch {
    return code || 'Inconnu';
  }
};

/** Évolution par rapport à la période précédente (texte + flèche, jamais la couleur seule). */
function delta(cur, prv, j, sens) {
  if (prv === undefined) return '';
  const a = n(cur);
  const b = n(prv);
  if (b === 0) return `<p class="tile__delta">${a > 0 ? 'Nouveau sur la période' : 'Stable'}</p>`;
  const d = Math.round((100 * (a - b)) / b);
  if (d === 0) return `<p class="tile__delta">Stable vs ${j} j précédents</p>`;
  const up = d > 0;
  const cls = sens === 'neutre' ? '' : up === (sens !== 'bas') ? ' is-good' : ' is-bad';
  return `<p class="tile__delta${cls}"><span aria-hidden="true">${up ? '▲' : '▼'}</span> ${up ? '+' : '−'}${Math.abs(d)} % vs ${j} j précédents</p>`;
}

function tile(label, value, deltaHtml, aide) {
  return `<div class="tile"><p class="tile__label">${esc(label)}</p><p class="tile__value">${value}</p>${deltaHtml}${
    aide ? `<p class="tile__help">${esc(aide)}</p>` : ''
  }</div>`;
}

/** Jours de la période (heure de Paris), du plus ancien au plus récent. */
function jours(j) {
  const f = new Intl.DateTimeFormat('fr-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
  const out = [];
  for (let i = j - 1; i >= 0; i--) out.push(f.format(new Date(Date.now() - i * 86400000)));
  return [...new Set(out)];
}
const jourCourt = (key) =>
  new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(`${key}T00:00:00Z`));

/** Histogramme d'une seule série (pas de légende), dessiné par le navigateur + vue tableau. */
function colonnes(id, titre, sousTitre, rows, key, j, unite) {
  const days = jours(j);
  const map = new Map(rows.map((r) => [String(r.jour).slice(0, 10), n(r[key])]));
  const series = days.map((d) => ({ d: jourCourt(d), v: Math.round(map.get(d) || 0) }));
  const table = series
    .map((s) => `<tr><td>${esc(s.d)}</td><td class="num">${fmt(s.v)}</td></tr>`)
    .reverse()
    .join('');
  return `<section class="card" id="${id}">
    <h2 class="card__title">${esc(titre)}</h2><p class="card__sub">${esc(sousTitre)}</p>
    <div class="chart" data-title="${esc(titre)}" data-unit="${esc(unite)}" data-series="${esc(JSON.stringify(series))}"></div>
    <details class="tableview"><summary>Voir les données</summary>
    <table><thead><tr><th>Jour</th><th class="num">${esc(unite)}</th></tr></thead><tbody>${table}</tbody></table></details>
  </section>`;
}

/** Tableau avec barres de magnitude (une seule teinte). */
function tableau(titre, sousTitre, cols, rows, barKey) {
  if (!rows.length) {
    return `<section class="card"><h2 class="card__title">${esc(titre)}</h2>${
      sousTitre ? `<p class="card__sub">${esc(sousTitre)}</p>` : ''
    }<p class="empty">Aucune donnée sur la période.</p></section>`;
  }
  const max = Math.max(...rows.map((r) => n(r[barKey])), 1);
  const cls = (c) => [c.num ? 'num' : '', c.sm === false ? 'hide-sm' : ''].filter(Boolean).join(' ');
  const head = cols.map((c) => `<th${cls(c) ? ` class="${cls(c)}"` : ''}>${esc(c.label)}</th>`).join('');
  const body = rows
    .map((r) => {
      const cells = cols
        .map((c) => {
          const raw = c.value(r);
          if (c.key === barKey) {
            const w = Math.max(1, Math.round((100 * n(r[barKey])) / max));
            return `<td class="num barcell"><span class="barline"><span class="databar" style="width:${w}%"></span></span><span class="barval">${raw}</span></td>`;
          }
          return `<td${cls(c) ? ` class="${cls(c)}"` : ''}>${raw}</td>`;
        })
        .join('');
      return `<tr>${cells}</tr>`;
    })
    .join('');
  return `<section class="card"><h2 class="card__title">${esc(titre)}</h2>${
    sousTitre ? `<p class="card__sub">${esc(sousTitre)}</p>` : ''
  }<div class="tablewrap"><table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div></section>`;
}

const lienPage = (p) => {
  const path = String(p || '');
  return path.startsWith('/') ? `<a href="${esc(path)}" target="_blank" rel="noopener">${esc(path)}</a>` : esc(path);
};
const lienExterne = (u) => {
  const url = String(u || '');
  return /^https?:\/\//.test(url)
    ? `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer nofollow">${esc(url.replace(/^https?:\/\//, ''))}</a>`
    : esc(url);
};

/* ---------- Onglets ---------- */

function vueAudience(d, j) {
  const k = d.kpi[0] || {};
  const visits = n(k.visits);
  const secs = n(k.secs);
  const avg = visits ? secs / visits : 0;
  const avgPrev = d.prev && n(k.visits_prev) ? n(k.secs_prev) / n(k.visits_prev) : undefined;
  const tiles = [
    tile('Visites', fmt(visits), delta(visits, d.prev ? k.visits_prev : undefined, j), 'Une personne qui arrive sur le site ; sans cookie, une même personne revenue plus tard compte une nouvelle visite.'),
    tile('Pages vues', fmt(k.pv), delta(k.pv, d.prev ? k.pv_prev : undefined, j)),
    tile('Durée moyenne d\'une visite', duree(avg), delta(avg, avgPrev, j), 'Temps pendant lequel la page est réellement affichée à l\'écran.'),
    tile('Pages par visite', visits ? new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 1 }).format(n(k.pv) / visits) : '–', ''),
  ].join('');
  const totalVisits = d.sources.reduce((s, r) => s + n(r.visits), 0);
  const parCat = {};
  for (const r of d.sources) parCat[r.cat] = (parCat[r.cat] || 0) + n(r.visits);
  const cats = Object.entries(parCat)
    .sort((a, b) => b[1] - a[1])
    .map(([cat, v]) => ({ cat, visits: v }));
  return `<div class="tiles">${tiles}</div>
    ${colonnes('visites-jour', 'Visites par jour', 'Heure de Paris', d.days, 'visits', j, 'visites')}
    <div class="grid2">
      ${tableau('Sources des visites', 'Par grande famille', [
        { label: 'Source', value: (r) => esc(CATS[r.cat] || r.cat) },
        { label: 'Visites', key: 'visits', num: true, value: (r) => fmt(r.visits) },
        { label: 'Part', num: true, value: (r) => pct(r.visits, totalVisits) },
      ], cats, 'visits')}
      ${tableau('Sites et moteurs d\'origine', 'Les 40 premiers', [
        { label: 'Origine', value: (r) => esc(r.nom) },
        { label: 'Famille', sm: false, value: (r) => esc(CATS[r.cat] || r.cat) },
        { label: 'Visites', key: 'visits', num: true, value: (r) => fmt(r.visits) },
      ], d.sources, 'visits')}
      ${tableau('Appareils', '', [
        { label: 'Appareil', value: (r) => esc(r.appareil || 'Inconnu') },
        { label: 'Visites', key: 'visits', num: true, value: (r) => fmt(r.visits) },
        { label: 'Part', num: true, value: (r) => pct(r.visits, totalVisits) },
      ], d.devices, 'visits')}
      ${tableau('Pays', 'Les 10 premiers', [
        { label: 'Pays', value: (r) => esc(pays(r.pays)) },
        { label: 'Visites', key: 'visits', num: true, value: (r) => fmt(r.visits) },
      ], d.countries, 'visits')}
    </div>`;
}

function vuePages(d) {
  return tableau('Pages les plus vues', 'Les 100 premières. Entrées : visites qui commencent sur la page.', [
    { label: 'Page', value: (r) => lienPage(r.page) },
    { label: 'Pages vues', key: 'pv', num: true, value: (r) => fmt(r.pv) },
    { label: 'Entrées', num: true, sm: false, value: (r) => fmt(r.entrees) },
    { label: 'Temps moyen', num: true, value: (r) => (n(r.pv) ? duree(n(r.secs) / n(r.pv)) : '–') },
  ], d.pages, 'pv');
}

function vueSorties(d, j) {
  const k = d.kpi[0] || {};
  const tiles = [
    tile('Clics vers d\'autres sites', fmt(k.clics), delta(k.clics, d.prev ? k.clics_prev : undefined, j)),
    tile('Clics pour 100 pages vues', n(k.pv) ? new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 1 }).format((100 * n(k.clics)) / n(k.pv)) : '–', ''),
  ].join('');
  return `<div class="tiles">${tiles}</div>
    ${tableau('Sites de destination', '', [
      { label: 'Site', value: (r) => esc(r.cible) },
      { label: 'Clics', key: 'clics', num: true, value: (r) => fmt(r.clics) },
    ], d.cibles, 'clics')}
    ${tableau('Liens cliqués', 'Page de départ, lien et texte du bouton ou du lien', [
      { label: 'Page', value: (r) => lienPage(r.page) },
      { label: 'Lien', value: (r) => lienExterne(r.url) },
      { label: 'Texte', sm: false, value: (r) => esc(r.texte) },
      { label: 'Clics', key: 'clics', num: true, value: (r) => fmt(r.clics) },
    ], d.liens, 'clics')}`;
}

function vueIA(d, j) {
  const k = d.kpi[0] || {};
  const p = (key) => (d.prev ? k[`${key}_prev`] : undefined);
  const tiles = [
    tile('Visites venues d\'une IA', fmt(k.ia), delta(k.ia, p('ia'), j), `${pct(k.ia, k.visits)} des visites`),
    tile('Lectures en direct par une IA', fmt(k.live), delta(k.live, p('live'), j), 'Un assistant lit une page pour répondre à un utilisateur, souvent en la citant.'),
    tile('Passages d\'indexation IA', fmt(k.idx), delta(k.idx, p('idx'), j), 'Robots qui indexent le site pour les réponses de ChatGPT, Claude, Perplexity…'),
    tile('Passages d\'entraînement', fmt(k.train), delta(k.train, p('train'), j, 'neutre'), 'Robots qui collectent des pages pour entraîner des modèles.'),
  ].join('');
  return `<div class="tiles">${tiles}</div>
    <div class="grid2">
      ${colonnes('ia-visites', 'Visites venues d\'une IA, par jour', 'Heure de Paris', d.days, 'ia', j, 'visites')}
      ${colonnes('ia-lectures', 'Lectures en direct par une IA, par jour', 'ChatGPT-User, Claude-User, Perplexity-User…', d.days, 'live', j, 'lectures')}
    </div>
    <div class="grid2">
      ${tableau('Visites par assistant', '', [
        { label: 'Assistant', value: (r) => esc(r.ia) },
        { label: 'Visites', key: 'visits', num: true, value: (r) => fmt(r.visits) },
      ], d.assistants, 'visits')}
      ${tableau('Pages d\'arrivée depuis une IA', 'Les 30 premières', [
        { label: 'Page', value: (r) => lienPage(r.page) },
        { label: 'Assistant', value: (r) => esc(r.ia) },
        { label: 'Visites', key: 'visits', num: true, value: (r) => fmt(r.visits) },
      ], d.arrivees, 'visits')}
    </div>
    ${tableau('Robots venus sur le site', `Passages sur les pages, robots.txt, llms.txt et sitemap.xml. Pour comparaison, moteurs de recherche : ${fmt(k.se)} passages.`, [
      { label: 'Robot', value: (r) => esc(r.robot) },
      { label: 'Opérateur', sm: false, value: (r) => esc(r.operateur) },
      { label: 'Rôle', value: (r) => esc(ROLES[r.role] || r.role) },
      { label: 'Passages', key: 'passages', num: true, value: (r) => fmt(r.passages) },
    ], d.robots, 'passages')}
    ${tableau('Pages les plus lues par les IA', 'Hors moteurs de recherche classiques', [
      { label: 'Page', value: (r) => lienPage(r.page) },
      { label: 'Lectures en direct', key: 'live', num: true, value: (r) => fmt(r.live) },
      { label: 'Indexation', num: true, value: (r) => fmt(r.idx) },
      { label: 'Entraînement', num: true, sm: false, value: (r) => fmt(r.train) },
    ], d.lues, 'live')}
    <p class="note">Les robots sont reconnus à leur signature (user-agent) : un robot peut se faire passer pour un autre. Les clics venus des réponses IA de Google (AI Overviews, AI Mode) arrivent avec google.com comme origine et sont comptés dans les moteurs de recherche. Bing alimente aussi Copilot.</p>`;
}

/* ---------- Page ---------- */

const STYLE = `
:root{color-scheme:light;--plane:#f9f9f9;--surface:#fff;--ink:#191919;--ink2:#666;--grid:#e7e7e7;--axis:#c2c2c2;--series:#257de0;--series-wash:rgba(37,125,224,.18);--good:#006c10;--bad:#dc3c3d;--ring:rgba(11,11,11,.10);--accent:#257de0}
@media (prefers-color-scheme:dark){:root{color-scheme:dark;--plane:#0b0b0b;--surface:#191919;--ink:#efefef;--ink2:#9c9c9c;--grid:#303030;--axis:#474747;--series:#338ced;--series-wash:rgba(51,140,237,.24);--good:#53c556;--bad:#dc3c3d;--ring:rgba(255,255,255,.10);--accent:#338ced}}
*{box-sizing:border-box}body{margin:0;background:var(--plane);color:var(--ink);font:15px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}
.wrap{max-width:1120px;margin:0 auto;padding:24px 16px 48px}
header h1{margin:0 0 4px;font-size:22px}header p{margin:0;color:var(--ink2);font-size:13px}
.controls{display:flex;flex-wrap:wrap;gap:12px 24px;align-items:center;margin:20px 0 16px}
.seg{display:inline-flex;border:1px solid var(--ring);border-radius:8px;overflow:hidden;background:var(--surface)}
.seg a{padding:6px 12px;color:var(--ink2);text-decoration:none;font-size:14px;border-right:1px solid var(--ring)}
.seg a:last-child{border-right:0}.seg a[aria-current="page"]{color:var(--ink);font-weight:600;background:var(--series-wash)}
.tabs{display:flex;gap:4px;border-bottom:1px solid var(--grid);margin-bottom:20px;overflow-x:auto}
.tabs a{padding:10px 14px;color:var(--ink2);text-decoration:none;border-bottom:2px solid transparent;white-space:nowrap;font-weight:500}
.tabs a[aria-current="page"]{color:var(--ink);border-bottom-color:var(--accent)}
.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px;margin-bottom:16px}
.tile,.card{background:var(--surface);border-radius:12px;box-shadow:0 0 0 1px var(--ring)}
.tile{padding:14px 16px}.tile__label{margin:0;color:var(--ink2);font-size:13px}
.tile__value{margin:4px 0 2px;font-size:28px;font-weight:600;line-height:1.2}
.tile__delta{margin:0;font-size:13px;color:var(--ink2)}.tile__delta.is-good{color:var(--good)}.tile__delta.is-bad{color:var(--bad)}
.tile__help{margin:6px 0 0;font-size:12px;color:var(--ink2)}
.card{padding:16px;margin-bottom:16px;min-width:0}.card__title{margin:0;font-size:16px}.card__sub{margin:2px 0 10px;color:var(--ink2);font-size:13px}
.grid2{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,460px),1fr));gap:0 16px}
.chart{position:relative;min-height:200px}.chart svg{display:block}
.grid{stroke:var(--grid);stroke-width:1}.axis{stroke:var(--axis);stroke-width:1}
.tick{fill:var(--ink2);font-size:11px;font-variant-numeric:tabular-nums}
.bar{fill:var(--series)}.hit{fill:transparent;cursor:default;outline:none}.hit:hover,.hit:focus{fill:var(--series-wash)}
.tip{position:absolute;pointer-events:none;background:var(--surface);box-shadow:0 0 0 1px var(--ring),0 4px 12px rgba(0,0,0,.12);border-radius:8px;padding:6px 10px;font-size:13px;white-space:nowrap;transform:translate(-50%,-100%)}
.tip strong{display:block;font-size:15px}.tip span{color:var(--ink2)}
.tableview{margin-top:8px;font-size:13px}.tableview summary{cursor:pointer;color:var(--ink2)}
.tablewrap{overflow-x:auto}table{width:100%;border-collapse:collapse;font-size:14px}
th,td{text-align:left;padding:7px 8px;border-bottom:1px solid var(--grid);vertical-align:top}
th{color:var(--ink2);font-weight:500;font-size:13px}.num{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
td a{color:inherit;text-decoration-color:var(--axis);word-break:break-word}
.barcell{min-width:150px}.barcell>span{vertical-align:middle}
.barline{display:inline-block;width:calc(100% - 64px);max-width:220px;height:8px;margin-right:8px}
.databar{display:block;height:8px;background:var(--series);border-radius:0 4px 4px 0;min-width:2px}
.barval{display:inline-block;min-width:48px;text-align:right}
@media (max-width:600px){.barline{display:none}.barcell{min-width:0}.barval{min-width:0}.card{padding:14px 12px}th,td{padding:7px 6px}.hide-sm{display:none}td:first-child{min-width:7rem}td a{word-break:normal;overflow-wrap:anywhere}}.empty,.note{color:var(--ink2);font-size:13px}.note{margin-top:8px}
.setup{background:var(--surface);border-radius:12px;box-shadow:0 0 0 1px var(--ring);padding:20px}.setup code{font-size:13px}
.error{border-left:3px solid var(--bad);padding:10px 14px;background:var(--surface);border-radius:8px}
`;

const SCRIPT = `
(function(){
var NS='http://www.w3.org/2000/svg',NF=new Intl.NumberFormat('fr-FR',{maximumFractionDigits:0});
function el(n,a){var e=document.createElementNS(NS,n);for(var k in a)e.setAttribute(k,a[k]);return e;}
function scale(v){var raw=Math.max(v,1)/4,p=Math.pow(10,Math.floor(Math.log10(raw))),step=p;[1,2,5,10].some(function(m){step=m*p;return step>=raw;});step=Math.max(1,step);var k=Math.max(2,Math.ceil(v/step));return {step:step,k:k,max:step*k};}
function draw(c){
var data=JSON.parse(c.dataset.series),unit=c.dataset.unit,W=c.clientWidth,H=200,L=44,R=4,T=10,B=26,pw=W-L-R,ph=H-T-B;
if(!data.length||pw<50)return;
var sc=scale(Math.max.apply(null,data.map(function(x){return x.v}).concat([0]))),max=sc.max;
var svg=el('svg',{width:W,height:H,viewBox:'0 0 '+W+' '+H,role:'group','aria-label':c.dataset.title});
for(var i=0;i<=sc.k;i++){var y=T+ph-ph*i/sc.k;svg.appendChild(el('line',{x1:L,x2:W-R,y1:y,y2:y,'class':i===0?'axis':'grid'}));
var tx=el('text',{x:L-8,y:y+4,'class':'tick','text-anchor':'end'});tx.textContent=NF.format(sc.step*i);svg.appendChild(tx);}
var band=pw/data.length,bw=Math.max(2,Math.min(24,band-2));
data.forEach(function(p,i){var x=L+i*band+(band-bw)/2,h=ph*p.v/max,y=T+ph-h;
if(h>0){var r=Math.min(4,bw/2,h);svg.appendChild(el('path',{'class':'bar',d:'M'+x+','+(T+ph)+'V'+(y+r)+'Q'+x+','+y+' '+(x+r)+','+y+'H'+(x+bw-r)+'Q'+(x+bw)+','+y+' '+(x+bw)+','+(y+r)+'V'+(T+ph)+'Z'}));}
var hit=el('rect',{'class':'hit',x:L+i*band,y:T,width:band,height:ph,tabindex:'0',role:'img','aria-label':p.d+' : '+NF.format(p.v)+' '+(p.v<2?unit.replace(/s$/,''):unit)});
hit.setAttribute('data-v',NF.format(p.v));hit.setAttribute('data-n',String(p.v));hit.setAttribute('data-d',p.d);svg.appendChild(hit);});
var idx=[0,Math.floor((data.length-1)/2),data.length-1].filter(function(v,i,a){return a.indexOf(v)===i;});
idx.forEach(function(i){var last=i===data.length-1,first=i===0;
var t=el('text',{x:first?L:last?W-R:L+i*band+band/2,y:H-6,'class':'tick','text-anchor':first?'start':last?'end':'middle'});t.textContent=data[i].d;svg.appendChild(t);});
c.textContent='';c.appendChild(svg);}
document.querySelectorAll('.chart').forEach(function(c){var tip=null,w=0;
function render(){if(c.clientWidth!==w){w=c.clientWidth;draw(c);tip=null;}}
render();if(window.ResizeObserver)new ResizeObserver(function(){requestAnimationFrame(render);}).observe(c);
function show(e){var t=e.target;if(!t.classList||!t.classList.contains('hit'))return;
if(!tip||!tip.isConnected){tip=document.createElement('div');tip.className='tip';c.appendChild(tip);}
tip.textContent='';var s=document.createElement('strong');var u=c.dataset.unit,nv=Number(t.getAttribute('data-n'));s.textContent=t.getAttribute('data-v')+' '+(nv<2?u.replace(/s$/,''):u);
var d=document.createElement('span');d.textContent=t.getAttribute('data-d');tip.appendChild(s);tip.appendChild(d);
var r=t.getBoundingClientRect(),b=c.getBoundingClientRect(),x=Math.max(60,Math.min(b.width-60,r.left-b.left+r.width/2));
tip.style.left=x+'px';tip.style.top='12px';tip.hidden=false;}
function hide(){if(tip)tip.hidden=true;}
c.addEventListener('pointerover',show);c.addEventListener('focusin',show);c.addEventListener('pointerleave',hide);c.addEventListener('focusout',hide);});
})();
`;

function page(body, { onglet, j, nonce }) {
  const tabs = ONGLETS.map(
    ([k, label]) => `<a href="?onglet=${k}&j=${j}"${k === onglet ? ' aria-current="page"' : ''}>${label}</a>`,
  ).join('');
  const periods = PERIODES.map(
    (p) => `<a href="?onglet=${onglet}&j=${p}"${p === j ? ' aria-current="page"' : ''}>${p} jours</a>`,
  ).join('');
  return `<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><title>Statistiques · crm-logiciel.fr</title><style>${STYLE}</style></head>
<body><div class="wrap"><header><h1>Statistiques de crm-logiciel.fr</h1><p>Mesure sans cookie. Données conservées trois mois.</p></header>
<div class="controls"><nav class="seg" aria-label="Période">${periods}</nav></div>
<nav class="tabs" aria-label="Onglets">${tabs}</nav>${body}</div><script nonce="${nonce}">${SCRIPT}</script></body></html>`;
}

const SETUP = `<div class="setup"><h2>Encore une étape</h2>
<p>Les statistiques sont déjà collectées. Pour les afficher ici, ajoutez deux secrets au Worker <code>crmlogiciel</code>
(Cloudflare &gt; Workers &amp; Pages &gt; crmlogiciel &gt; Paramètres &gt; Variables et secrets, type « Secret ») :</p>
<ul><li><code>CF_ACCOUNT_ID</code> : l'identifiant de votre compte Cloudflare ;</li>
<li><code>CF_API_TOKEN</code> : un jeton d'API avec la permission <em>Account &gt; Account Analytics &gt; Read</em>.</li></ul></div>`;

/** Point d'entrée : renvoie une Response, ou null si /stats/ n'est pas activé. */
export async function handleDashboard(request, env) {
  if (!env.STATS_PASSWORD) return null;
  const headers = {
    'Cache-Control': 'no-store',
    'X-Robots-Tag': 'noindex, nofollow',
    'Referrer-Policy': 'no-referrer',
  };
  if (!(await authorized(request, env))) {
    return new Response('Authentification requise.', {
      status: 401,
      headers: { ...headers, 'WWW-Authenticate': 'Basic realm="Statistiques", charset="UTF-8"' },
    });
  }
  const url = new URL(request.url);
  if (url.pathname !== '/stats/') return Response.redirect(`${url.origin}/stats/${url.search}`, 302);
  const onglet = ONGLETS.some(([k]) => k === url.searchParams.get('onglet')) ? url.searchParams.get('onglet') : 'audience';
  const j = PERIODES.includes(Number(url.searchParams.get('j'))) ? Number(url.searchParams.get('j')) : 30;
  const nonce = crypto.randomUUID().replace(/-/g, '');

  let body;
  if (!env.CF_ACCOUNT_ID || !env.CF_API_TOKEN) {
    body = SETUP;
  } else {
    try {
      const d = await load(env, onglet, j);
      body =
        onglet === 'pages' ? vuePages(d) : onglet === 'sorties' ? vueSorties(d, j) : onglet === 'ia' ? vueIA(d, j) : vueAudience(d, j);
    } catch (e) {
      body = `<p class="error">Les données n'ont pas pu être lues. ${esc(e.message)}</p>`;
    }
  }
  return new Response(page(body, { onglet, j, nonce }), {
    headers: {
      ...headers,
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': `default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
    },
  });
}
