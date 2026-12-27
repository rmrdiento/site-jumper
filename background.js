// Запросы на другие сайты идут отсюда: у content script на странице Кинопоиска действует CORS, а у фонового скрипта — права из host_permissions.
// В Chrome это service worker и rules.js подключается здесь; в Firefox оба файла перечислены в "background.scripts".
if (typeof importScripts === "function") importScripts("rules.js");
const api = globalThis.browser ?? chrome;
const FULL_TTL = 24 * 60 * 60 * 1000;
const PARTIAL_TTL = 10 * 60 * 1000; // чего-то не хватило (сбой, заглушка, лимит) — скоро спросим снова, но не на каждом открытии

async function getText(url, headers) {
  const r = await fetch(url, { headers, credentials: "omit", signal: AbortSignal.timeout(10000) });
  if (!r.ok) throw new Error("HTTP " + r.status);
  return r.text();
}

const players = async (id) => ({ json: JSON.parse(await getText(`${PLAYERS_API}?kinopoisk=${id}`)) });

// Каждый источник необязателен: не ответил — его просто нет в списке.
async function ratings(id) {
  const key = "ratings:" + id;
  const { [key]: cached } = await api.storage.local.get(key).catch(() => ({}));
  if (cached && Date.now() < cached.until) return { list: cached.list, problem: cached.problem };

  const [xml, wikidata] = await Promise.allSettled([
    getText(`https://rating.kinopoisk.ru/${id}.xml`),
    // Api-User-Agent — так Wikimedia просит представляться клиентов из браузера.
    getText(wikidataUrl(id), { Accept: "application/sparql-results+json", "Api-User-Agent": "SiteJumper browser extension" }).then(JSON.parse),
  ]);
  const ids = wikidata.status === "fulfilled" ? wikidataIds(wikidata.value) : {};
  const pages = ratingPages(ids);
  const answers = await Promise.allSettled(pages.map((p) => getText(p.url)));

  const list = [];
  const imdb = xml.status === "fulfilled" ? parseImdbXml(xml.value) : null;
  if (imdb) list.push({ name: "IMDb", value: imdb, suffix: "/10", url: ids.imdb ? `https://www.imdb.com/title/${ids.imdb}/` : null });
  pages.forEach((p, i) => {
    const value = answers[i].status === "fulfilled" ? parseAggregate(answers[i].value) : null;
    if (value !== null) list.push({ ...p, value }); // 0% — настоящая оценка
  });

  // Не ответивший сайт называем вместе с причиной, а не молчим (без Wikidata нет и адресов остальных).
  const failed = [["IMDb", xml], ["Wikidata", wikidata], ...pages.map((p, i) => [p.name, answers[i]])]
    .filter(([, r]) => r.status === "rejected").map(([name, r]) => `${name} — ${r.reason?.message ?? r.reason}`);
  const problem = failed.join("; ") || undefined;

  // shortcut: старые записи не удаляются (по паре сотен байт на фильм), чистить, если упрёмся в квоту storage.
  const full = imdb && wikidata.status === "fulfilled" && list.length === pages.length + 1;
  await api.storage.local.set({ [key]: { until: Date.now() + (full ? FULL_TTL : PARTIAL_TTL), list, problem } }).catch(() => {});
  return { list, problem };
}

const HANDLERS = { players, ratings };

api.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const handler = Object.hasOwn(HANDLERS, msg?.type ?? "") && HANDLERS[msg.type];
  if (!handler || !/^\d+$/.test(String(msg.id))) return;
  handler(msg.id).then(sendResponse, (err) => sendResponse({ error: String(err.message ?? err) }));
  return true; // ответ асинхронный
});
