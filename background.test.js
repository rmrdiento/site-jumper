// background.js в vm: настоящие rules.js + background.js, заглушки fetch и chrome.*
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const SRC = fs.readFileSync(__dirname + "/rules.js", "utf8") + "\n" + fs.readFileSync(__dirname + "/background.js", "utf8");
const row = (o) => JSON.stringify({ results: { bindings: [Object.fromEntries(Object.entries(o).map(([k, value]) => [k, { value }]))] } });
const page = (v) => `<script type="application/ld+json">{"aggregateRating":{"bestRating":5,"@type":"AggregateRating","ratingValue":${v}}}</script>`;
const XML = '<rating><kp_rating num_vote="1">9.1</kp_rating><imdb_rating num_vote="2">9.3</imdb_rating></rating>';

function setup(routes, { store = {}, brokenStorage = false, access = true } = {}) {
  const urls = [];
  let listener, granted;
  const ctx = {
    URL, AbortSignal, module: undefined,
    chrome: {
      storage: { local: {
        get: async (k) => { if (brokenStorage) throw new Error("get"); return k === null ? { ...store } : { [k]: store[k] }; },
        remove: async (keys) => { for (const k of keys) delete store[k]; },
        set: async (o) => { if (brokenStorage) throw new Error("QUOTA"); Object.assign(store, o); },
      } },
      runtime: { onMessage: { addListener: (f) => { listener = f; } }, getManifest: () => ({ host_permissions: ["https://x/*"] }) },
      permissions: { contains: async () => access, onAdded: { addListener: (f) => { granted = f; } } },
    },
    fetch: async (url) => {
      urls.push(url);
      const hit = Object.entries(routes).find(([part]) => url.includes(part));
      return hit ? { ok: true, text: async () => hit[1] } : { ok: false, status: 404 };
    },
  };
  vm.runInNewContext(SRC, ctx);
  const send = (msg) => new Promise((resolve) => { if (!listener(msg, {}, resolve)) resolve("ignored"); });
  return { send, urls, store, grant: () => granted() };
}

const ALL = {
  "326.xml": XML,
  "query.wikidata.org": row({ imdb: "tt0111161", letterboxd: "shawshank", rt: "m/shawshank", mc: "movie/shawshank" }),
  "letterboxd.com/film/shawshank": page(4.6),
  "rottentomatoes.com/m/shawshank": page('"89"'),
  "metacritic.com/movie/shawshank": page(82),
};
const plain = (o) => JSON.parse(JSON.stringify(o)); // объекты из vm — с чужими прототипами

test("все четыре оценки, второй раз — из кеша", async () => {
  const t = setup(ALL);
  const first = plain(await t.send({ type: "ratings", id: "326" }));
  assert.deepEqual(first.list.map((r) => [r.name, r.value]), [["IMDb", 9.3], ["Letterboxd", 4.6], ["RT", 89], ["Metacritic", 82]]);
  const calls = t.urls.length;
  assert.deepEqual(plain(await t.send({ type: "ratings", id: "326" })), first);
  assert.equal(t.urls.length, calls);
});

test("Wikidata не ответила — остаётся IMDb, кеш только на 10 минут", async () => {
  const t = setup({ "326.xml": XML });
  const res = plain(await t.send({ type: "ratings", id: "326" }));
  assert.deepEqual(res.list, [{ name: "IMDb", value: 9.3, suffix: "/10", url: null }]);
  assert.deepEqual(res.failed, [{ name: "Wikidata", reason: "HTTP 404" }]);
  assert.equal(res.noAccess, false);
  assert.ok(t.store["ratings:326"].until - Date.now() <= 10 * 60 * 1000);
});

test("подозрительные значения из Wikidata не превращаются в адреса", async () => {
  const t = setup({ "query.wikidata.org": row({ imdb: "tt1/../x", letterboxd: "../../evil", rt: "https://evil.com", mc: "movie/a?x=1" }) });
  assert.deepEqual(plain(await t.send({ type: "ratings", id: "326" })).list, []);
  assert.equal(t.urls.length, 2); // только Кинопоиск и Wikidata
});

test("плееры по-прежнему отдаются, чужие сообщения игнорируются", async () => {
  const t = setup({ "api/players?kinopoisk=326": '{"data":[]}' });
  assert.deepEqual(plain(await t.send({ type: "players", id: "326" })), { json: { data: [] } });
  assert.equal(await t.send({ type: "ratings", id: "1/../2" }), "ignored");
  assert.equal(await t.send({ type: "toString", id: "1" }), "ignored");
});

const ttl = (t) => t.store["ratings:326"].until - Date.now();

test("полный ответ кешируется на сутки, сбой XML или одного сайта — на 10 минут", async () => {
  const full = setup(ALL);
  await full.send({ type: "ratings", id: "326" });
  assert.ok(ttl(full) > 23 * 3600 * 1000);
  for (const part of ["326.xml", "letterboxd.com/film/shawshank"]) {
    const routes = { ...ALL };
    delete routes[part];
    const t = setup(routes);
    await t.send({ type: "ratings", id: "326" });
    assert.ok(ttl(t) <= 10 * 60 * 1000, part);
  }
});

test("просроченный кеш запрашивается заново", async () => {
  const t = setup(ALL, { store: { "ratings:326": { until: Date.now() - 1, list: [] } } });
  assert.equal(plain(await t.send({ type: "ratings", id: "326" })).list.length, 4);
});

test("ошибка storage не теряет оценки; 0% — тоже оценка", async () => {
  const t = setup({ ...ALL, "rottentomatoes.com/m/shawshank": page('"0"') }, { brokenStorage: true });
  const res = plain(await t.send({ type: "ratings", id: "326" }));
  assert.equal(res.list.length, 4);
  assert.equal(res.list[2].value, 0);
});

test("в service worker rules.js подключается через importScripts", () => {
  const loaded = [];
  vm.runInNewContext(fs.readFileSync(__dirname + "/background.js", "utf8"), {
    importScripts: (f) => loaded.push(f),
    chrome: { runtime: { onMessage: { addListener() {} } }, permissions: { onAdded: { addListener() {} } } },
  });
  assert.deepEqual(loaded, ["rules.js"]);
});

test("не ответивший сайт назван вместе с причиной", async () => {
  const routes = { ...ALL };
  delete routes["letterboxd.com/film/shawshank"];
  const res = plain(await setup(routes).send({ type: "ratings", id: "326" }));
  assert.deepEqual(res.failed, [{ name: "Letterboxd", reason: "HTTP 404" }]);
  assert.equal(res.list.length, 3);
});

test("сбой источника IMDb тоже назван", async () => {
  const routes = { ...ALL };
  delete routes["326.xml"];
  const res = plain(await setup(routes).send({ type: "ratings", id: "326" }));
  assert.deepEqual(res.failed, [{ name: "IMDb", reason: "HTTP 404" }]);
});

test("нет прав на сайты — noAccess; после выдачи прав кеш оценок чистится, остальное остаётся", async () => {
  const t = setup({ "326.xml": XML }, { access: false, store: { lastVoice: "Дубляж" } });
  assert.equal(plain(await t.send({ type: "ratings", id: "326" })).noAccess, true);
  assert.ok(t.store["ratings:326"]);
  await t.grant();
  assert.deepEqual(t.store, { lastVoice: "Дубляж" });
});

test("imdb для подборок: только один запрос, ответ в кеше; заглушка не запоминается как «оценки нет»", async () => {
  const t = setup({ "326.xml": XML, "5.xml": "<html>captcha</html>", "6.xml": '<rating><kp_rating num_vote="1">7</kp_rating></rating>' });
  assert.equal((await t.send({ type: "imdb", id: "326" })).value, 9.3);
  assert.equal((await t.send({ type: "imdb", id: "326" })).value, 9.3);
  assert.deepEqual(t.urls, ["https://rating.kinopoisk.ru/326.xml"]);
  assert.ok((await t.send({ type: "imdb", id: "5" })).error);
  assert.equal(t.store["imdb:5"], undefined);
  assert.equal((await t.send({ type: "imdb", id: "6" })).value, null);
  assert.equal(t.store["imdb:6"].value, null);
});
