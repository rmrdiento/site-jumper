const test = require("node:test");
const assert = require("node:assert/strict");
const { filmId, mirrorUrl, normalizePlayers } = require("./rules.js");

test("адрес на зеркале", () => {
  assert.equal(mirrorUrl("https://www.kinopoisk.ru/series/123/?x=1#y"), "https://www.kinopoisk.me/series/123/");
  assert.equal(mirrorUrl("https://hd.kinopoisk.ru/film/5"), "https://www.kinopoisk.me/film/5/");
  assert.equal(mirrorUrl("https://www.kinopoisk.ru/"), null);
});

test("id фильма и сериала", () => {
  assert.equal(filmId("https://www.kinopoisk.ru/film/705356/?socialAlias=x#cast"), "705356");
  assert.equal(filmId("https://kinopoisk.ru/series/123/"), "123");
  assert.equal(filmId("https://hd.kinopoisk.ru/film/1/"), "1");
});

test("не страницы фильма и чужие домены", () => {
  for (const u of ["https://www.kinopoisk.ru/", "https://www.kinopoisk.ru/film/", "https://www.kinopoisk.ru/user/1/",
    "https://example.com/film/1/", "https://notkinopoisk.ru/film/1/", "https://kinopoisk.ru.evil.com/film/1/",
    "https://www.kinopoisk.me/film/1/", "not a url", ""]) assert.equal(filmId(u), null, u);
});

const sample = {
  data: [
    { type: "Alloha", iframeUrl: "https://a.example/?m=1", translations: [
      { name: "Дублированный", quality: "BDRip", iframeUrl: "https://a.example/?m=1&t=66" },
      { name: "ОРТ", quality: "BDRip", iframeUrl: "https://a.example/?m=1&t=211" }] },
    { type: "Dead", iframeUrl: null, translations: [] },
    { type: "Turbo", iframeUrl: "https://t.example/e", translations: [{ name: null, quality: null, iframeUrl: "https://t.example/e" }] },
    { type: "Evil", iframeUrl: "javascript:alert(1)", translations: [] },
  ],
};

test("подписи как в меню зеркала, без плееров без ссылки и не-https", () => {
  const p = normalizePlayers(sample);
  assert.deepEqual(p.map((x) => x.label), ["1 :: Дублированный (BDRip)", "2 :: Не указано (-)"]);
  assert.deepEqual(p.map((x) => x.type), ["Alloha", "Turbo"]);
});

test("озвучки: только если их больше одной, у каждой своя ссылка", () => {
  const [a, t] = normalizePlayers(sample);
  assert.equal(a.translations.length, 2);
  assert.equal(a.translations[1].url, "https://a.example/?m=1&t=211");
  assert.equal(t.translations.length, 0);
});

test("озвучки с одинаковым адресом не показываем", () => {
  const same = { data: [{ type: "V", iframeUrl: "https://v.example/", translations: [
    { name: "a", quality: null, iframeUrl: "https://v.example/" }, { name: "b", quality: null, iframeUrl: "https://v.example/" }] }] };
  assert.deepEqual(normalizePlayers(same)[0].translations, []);
});

test("мусор вместо ответа API", () => {
  for (const j of [null, {}, { data: null }, { error: { title: "x" } }]) assert.deepEqual(normalizePlayers(j), []);
});

test("правило снятия CSP совпадает с filmId на обычных адресах", () => {
  const re = new RegExp(require("./rules.json")[0].condition.regexFilter);
  for (const u of ["https://www.kinopoisk.ru/film/326/?x=1", "https://kinopoisk.ru/series/5", "https://hd.kinopoisk.ru/film/1/",
    "https://www.kinopoisk.ru/", "https://www.kinopoisk.ru/user/1/", "https://www.kinopoisk.ru/film/", "https://kinopoisk.ru.evil.com/film/1/"])
    assert.equal(re.test(u), filmId(u) !== null, u);
});

test("индекс озвучки по названию", () => {
  const { voiceIndex } = require("./rules.js");
  const ts = [{ name: "Оригинал" }, { name: "Дубляж" }];
  assert.equal(voiceIndex(ts, "Дубляж"), 1);
  assert.equal(voiceIndex(ts, "Нет такой"), -1);
  assert.equal(voiceIndex(ts, undefined), -1);
  assert.equal(voiceIndex([], "Дубляж"), -1);
});

test("«Не указано» не ищется как озвучка", () => {
  const { voiceIndex, NO_NAME } = require("./rules.js");
  assert.equal(voiceIndex([{ name: NO_NAME }], NO_NAME), -1);
});

test("цвет оценки одинаков для всех шкал", () => {
  const { ratingColor } = require("./rules.js");
  const [good, mid, bad] = ["#3bb33b", "#777", "#f00"];
  assert.deepEqual([[7, "/10"], [3.5, "/5"], [70, "/100"], [70, "%"]].map((a) => ratingColor(...a)), [good, good, good, good]);
  assert.deepEqual([[6.9, "/10"], [2.5, "/5"], [50, "%"]].map((a) => ratingColor(...a)), [mid, mid, mid]);
  assert.deepEqual([[4.9, "/10"], [2.4, "/5"], [0, "%"]].map((a) => ratingColor(...a)), [bad, bad, bad]);
});

test("плеер не уходит за край окна", () => {
  const { clampPos } = require("./rules.js");
  const size = { w: 500, h: 300 }, view = { w: 1000, h: 800 };
  assert.deepEqual(clampPos({ x: 100, y: 50 }, size, view), { x: 100, y: 50 });
  assert.deepEqual(clampPos({ x: 900, y: 700 }, size, view), { x: 500, y: 500 });
  assert.deepEqual(clampPos({ x: -5, y: -5 }, size, view), { x: 0, y: 0 });
  assert.deepEqual(clampPos({ x: 50, y: 50 }, { w: 2000, h: 900 }, view), { x: 0, y: 0 });
});

test("недавние: новый первым, без повторов, не больше десяти", () => {
  const { addRecent } = require("./rules.js");
  let list;
  for (let i = 0; i < 12; i++) list = addRecent(list, { id: String(i) });
  assert.equal(list.length, 10);
  list = addRecent(list, { id: "5" });
  assert.equal(list[0].id, "5");
  assert.equal(list.filter((r) => r.id === "5").length, 1);
});
