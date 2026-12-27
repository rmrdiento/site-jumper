// Плееры берём из того же API Kinobox, что использует зеркало (его kinobox.js ходит на /api/players?kinopoisk=ID).
// Чтобы сменить источник — поправьте PLAYERS_API здесь и хост в "host_permissions" в manifest.json.
const PLAYERS_API = "https://fbphdplay.top/api/players";

// Страницы фильмов и сериалов Кинопоиска: возвращает числовой id или null.
function filmId(href) {
  let url;
  try { url = new URL(href); } catch { return null; }
  const onSite = url.hostname === "kinopoisk.ru" || url.hostname.endsWith(".kinopoisk.ru");
  const m = onSite && /^\/(?:film|series)\/(\d+)/.exec(url.pathname);
  return m ? m[1] : null;
}

// Та же страница на зеркале: kinopoisk.ru/film/ID → kinopoisk.me/film/ID (или null, если это не страница фильма).
function mirrorUrl(href) {
  const id = filmId(href);
  return id && `https://www.kinopoisk.me/${new URL(href).pathname.split("/")[1]}/${id}/`;
}

const NO_NAME = "Не указано"; // подпись озвучки, у которой в API нет названия

// Индекс озвучки с таким названием (для запоминания выбора между фильмами и плеерами) или -1.
const voiceIndex = (translations, name) => (name && name !== NO_NAME ? translations.findIndex((t) => t.name === name) : -1);

const isHttps = (u) => {
  try { return new URL(u).protocol === "https:"; } catch { return false; }
};

// Ответ API → список плееров для выбора. Подпись пункта — как в меню зеркала: «1 :: Дублированный (BDRip)»
// (название и качество берутся у первой озвучки). В iframe попадают только https-адреса.
function normalizePlayers(json) {
  const list = Array.isArray(json?.data) ? json.data : [];
  const players = [];
  for (const p of list) {
    if (!p || !isHttps(p.iframeUrl)) continue;
    const translations = (Array.isArray(p.translations) ? p.translations : [])
      .map((t) => ({ name: t?.name || NO_NAME, quality: t?.quality || "-", url: isHttps(t?.iframeUrl) ? t.iframeUrl : p.iframeUrl }));
    const first = translations[0] ?? { name: NO_NAME, quality: "-" };
    players.push({
      type: String(p.type ?? ""),
      url: p.iframeUrl,
      label: `${players.length + 1} :: ${first.name} (${first.quality})`,
      // Озвучки показываем, только если у них разные адреса; иначе (Veoveo, Collaps) озвучка выбирается внутри самого плеера.
      translations: new Set(translations.map((t) => t.url)).size > 1 ? translations : [],
    });
  }
  return players;
}

// Рейтинги с других сайтов. По ID Кинопоиска Wikidata даёт адреса страниц, IMDb-оценку отдаёт сам Кинопоиск (XML).
const wikidataUrl = (id) => "https://query.wikidata.org/sparql?format=json&query=" + encodeURIComponent(
  `SELECT ?imdb ?letterboxd ?rt ?mc WHERE { ?f wdt:P2603 "${id}". OPTIONAL{?f wdt:P345 ?imdb} OPTIONAL{?f wdt:P6127 ?letterboxd} OPTIONAL{?f wdt:P1258 ?rt} OPTIONAL{?f wdt:P1712 ?mc} } LIMIT 1`);

// Wikidata редактирует кто угодно: берём только значения ожидаемого вида, чтобы из них нельзя было собрать чужой адрес.
const SLUGS = { imdb: /^tt\d+$/, letterboxd: /^[a-z0-9-]+$/, rt: /^(m|tv)\/[\w-]+$/, mc: /^(movie|tv)\/[\w-]+$/ };

function wikidataIds(json) {
  const row = json?.results?.bindings?.[0] ?? {};
  return Object.fromEntries(Object.entries(SLUGS)
    .map(([key, re]) => [key, row[key]?.value])
    .filter(([key, v]) => typeof v === "string" && SLUGS[key].test(v)));
}

// Страницы, с которых читаем оценку (из блока aggregateRating в разметке).
const ratingPages = (ids) => [
  ids.letterboxd && { name: "Letterboxd", url: `https://letterboxd.com/film/${ids.letterboxd}/`, suffix: "/5" },
  ids.rt && { name: "RT", url: `https://www.rottentomatoes.com/${ids.rt}`, suffix: "%" },
  ids.mc && { name: "Metacritic", url: `https://www.metacritic.com/${ids.mc}/`, suffix: "/100" },
].filter(Boolean);

const asRating = (v) => (v !== undefined && Number.isFinite(Number(v)) ? Number(v) : null);
const parseImdbXml = (xml) => asRating(/<imdb_rating[^>]*>([\d.]+)</.exec(xml)?.[1]) || null; // 0 у Кинопоиска — «оценки нет»
const parseAggregate = (html) => asRating(/"aggregateRating"\s*:\s*\{[^{}]*?"ratingValue"\s*:\s*"?([\d.]+)/.exec(html)?.[1]);

const RATING_NAMES = ["IMDb", "Letterboxd", "RT", "Metacritic"];

// Цвета и границы как у самого Кинопоиска: от 7 — зелёный, от 5 — серый, ниже — красный. Шкала — из подписи: "/10", "/5", "/100" или "%".
function ratingColor(value, suffix) {
  const ten = (value * 10) / (suffix === "%" ? 100 : Number(suffix.slice(1)));
  return ten >= 7 ? "#3bb33b" : ten >= 5 ? "#777" : "#f00";
}

const DEFAULT_SIZE = { w: "582px", h: "280px" };
// L шире колонки фильма: в колонке его ограничивает max-width, а у перемещённого плеера это настоящая ширина.
const SIZE_PRESETS = [["S", { w: "440px", h: "220px" }], ["M", DEFAULT_SIZE], ["L", { w: "900px", h: "380px" }]];

// Плеер целиком в окне; не помещается — прижат к левому верхнему углу, чтобы панель с кнопками была доступна.
const clampPos = (pos, size, view) => ({
  x: Math.max(0, Math.min(pos.x, view.w - size.w)),
  y: Math.max(0, Math.min(pos.y, view.h - size.h)),
});

// Недавно открытые: новый — первым, без повторов.
const addRecent = (list, item, max = 10) => [item, ...(list ?? []).filter((r) => r.id !== item.id)].slice(0, max);

if (typeof module !== "undefined") module.exports = { RATING_NAMES, ratingColor, DEFAULT_SIZE, SIZE_PRESETS, clampPos, addRecent, filmId, mirrorUrl, voiceIndex, NO_NAME, normalizePlayers, PLAYERS_API, wikidataUrl, wikidataIds, ratingPages, parseImdbXml, parseAggregate };
