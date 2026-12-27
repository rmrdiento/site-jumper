// content.js в jsdom: настоящий DOM, заглушки chrome.storage / runtime и ResizeObserver.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { JSDOM } = require("jsdom");

const SRC = fs.readFileSync(__dirname + "/rules.js", "utf8") + "\n" + fs.readFileSync(__dirname + "/content.js", "utf8");
const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));

const PLAYERS = { data: [{
  type: "alloha", iframeUrl: "https://a.example/",
  translations: [
    { name: "Оригинал", quality: "HD", iframeUrl: "https://a.example/?t=1" },
    { name: "Дубляж", quality: "HD", iframeUrl: "https://a.example/?t=2" },
  ],
}, { type: "veoveo", iframeUrl: "https://b.example/", translations: [] }] };

function setup({ url = "https://www.kinopoisk.ru/film/326/", store = {}, brokenStorage = false, ratings = [], problem } = {}) {
  const dom = new JSDOM('<body><div id="col"><div id="title"><h1 itemprop="name">Тест</h1></div></div></body>',
    { url, runScripts: "outside-only", pretendToBeVisual: true });
  const w = dom.window;
  const opened = [];
  w.open = (...a) => opened.push(a);
  w.ResizeObserver = class { observe() {} };
  w.chrome = {
    storage: { local: {
      get: async (keys) => Object.fromEntries([].concat(keys).map((k) => [k, store[k]])),
      set: async (o) => { Object.assign(store, o); },
    } },
    runtime: { sendMessage: async (msg) => (msg.type === "ratings" ? { list: ratings, problem } : { json: PLAYERS }) },
  };
  if (brokenStorage) { // как после перезагрузки расширения: «Extension context invalidated»
    const boom = () => { throw new Error("Extension context invalidated"); };
    w.chrome.storage.local.get = boom;
    w.chrome.storage.local.set = boom;
  }
  w.eval(SRC);
  const doc = w.document;
  const btn = (text) => [...doc.querySelectorAll("button")].find((b) => b.textContent.includes(text));
  const press = (key) => doc.dispatchEvent(new w.KeyboardEvent("keydown", { key, bubbles: true }));
  const confirm = async () => { btn("Продолжить").click(); await tick(); };
  // «Смотреть здесь» → подтверждение → плееры загружены
  const start = async () => { btn("Смотреть здесь").click(); await tick(); await confirm(); await tick(); };
  return { w, doc, store, opened, btn, press, confirm, start, box: () => doc.getElementById("site-jumper-embed"), frame: () => doc.querySelector("#site-jumper-embed iframe") };
}

test("блок ставится перед заголовком на странице фильма", () => {
  const { doc, box } = setup();
  assert.ok(box());
  assert.equal(box().nextElementSibling, doc.getElementById("title"));
});

test("не страница фильма — блока нет", () => {
  assert.equal(setup({ url: "https://www.kinopoisk.ru/" }).box(), null);
});

test("клик → подтверждение → первый плеер в iframe, есть выбор плеера и озвучки", async () => {
  const t = setup();
  await t.start();
  assert.equal(t.frame().src, "https://a.example/");
  assert.equal(t.doc.querySelectorAll("#site-jumper-embed select").length, 2);
});

test("запомненная озвучка выбирается сразу", async () => {
  const t = setup({ store: { lastVoice: "Дубляж" } });
  await t.start();
  assert.equal(t.frame().src, "https://a.example/?t=2");
  assert.equal(t.doc.querySelectorAll("#site-jumper-embed select")[1].value, "1");
});

test("выбор озвучки загружает её и сохраняется", async () => {
  const t = setup();
  await t.start();
  const voice = t.doc.querySelectorAll("#site-jumper-embed select")[1];
  voice.value = "1";
  voice.dispatchEvent(new t.w.Event("change"));
  assert.equal(t.frame().src, "https://a.example/?t=2");
  await tick();
  assert.equal(t.store.lastVoice, "Дубляж");
});

test("пресеты размера и восстановление сохранённого", async () => {
  const t = setup();
  t.btn("S").click();
  assert.equal(t.box().style.width, "440px");
  t.btn("L").click();
  assert.equal(t.box().style.width, "100%");
  const saved = setup({ store: { playerSize: { w: "500px", h: "250px" } } });
  await tick();
  assert.equal(saved.box().style.height, "250px");
});

test("режим кино: слой затемнения, выход по Esc и по клику на фон", async () => {
  const t = setup();
  const backdrops = () => [...t.doc.body.children].filter((e) => e.style.position === "fixed" && e.id !== "site-jumper-embed");
  t.btn("⛶").click();
  assert.ok(t.box().classList.contains("sj-theatre"));
  assert.equal(backdrops().length, 1);
  t.press("Escape");
  assert.ok(!t.box().classList.contains("sj-theatre"));
  assert.equal(backdrops().length, 0);
  t.btn("⛶").click();
  backdrops()[0].click();
  assert.ok(!t.box().classList.contains("sj-theatre"));
});

test("«↗ зеркало» открывает страницу на зеркале после подтверждения", async () => {
  const t = setup();
  t.btn("зеркало").click();
  await tick();
  await t.confirm();
  assert.equal(t.opened[0][0], "https://www.kinopoisk.me/film/326/");
});

test("переход на другой фильм (SPA) заменяет блок", async () => {
  const t = setup();
  t.w.history.pushState({}, "", "/film/999/");
  t.doc.body.appendChild(t.doc.createElement("i")); // мутация будит MutationObserver
  await tick(60);
  assert.equal(t.box().dataset.id, "999");
});

test("смена плеера: без озвучек — адрес плеера, при возврате — запомненная озвучка", async () => {
  const t = setup({ store: { lastVoice: "Дубляж" } });
  await t.start();
  const player = t.doc.querySelector("#site-jumper-embed select");
  player.value = "1";
  player.dispatchEvent(new t.w.Event("change"));
  assert.equal(t.frame().src, "https://b.example/");
  player.value = "0";
  player.dispatchEvent(new t.w.Event("change"));
  assert.equal(t.frame().src, "https://a.example/?t=2");
});

test("в режиме кино есть крестик на фоне", () => {
  const t = setup();
  t.btn("⛶").click();
  assert.ok([...t.doc.body.children].some((e) => e.textContent === "✕" && e.title.includes("Esc")));
});

test("зеркало: своё подтверждение и свой флаг «не спрашивать»", async () => {
  const t = setup({ store: { skipConfirm: true } }); // флаг плееров на зеркало не действует
  t.btn("зеркало").click();
  await tick();
  assert.match(t.doc.body.textContent, /kinopoisk\.me/);
  t.doc.querySelector("input[type=checkbox]").checked = true;
  await t.confirm();
  assert.equal(t.opened.length, 1);
  assert.equal(t.store.skipConfirmMirror, true);
  t.btn("зеркало").click();
  await tick();
  assert.equal(t.opened.length, 2); // второй раз — без вопроса
});

test("озвучка «Не указано» не запоминается", async () => {
  const t = setup({ store: { lastVoice: "Дубляж" } });
  t.w.chrome.runtime.sendMessage = async () => ({ json: { data: [{ type: "x", iframeUrl: "https://c.example/", translations: [
    { iframeUrl: "https://c.example/?t=1" }, { name: "Дубляж", iframeUrl: "https://c.example/?t=2" }] }] } });
  await t.start();
  const voice = t.doc.querySelectorAll("#site-jumper-embed select")[1];
  voice.value = "0"; // первая озвучка без названия
  voice.dispatchEvent(new t.w.Event("change"));
  await tick();
  assert.equal(t.store.lastVoice, "Дубляж");
});

test("если chrome.storage бросает исключения (после перезагрузки расширения), блок строится, а «не спрашивать» не ломает подтверждение", async () => {
  const t = setup({ store: {} , brokenStorage: true });
  assert.ok(t.box());
  t.btn("Смотреть здесь").click();
  await tick();
  t.doc.querySelector("input[type=checkbox]").checked = true; // set() бросит — подтверждение всё равно должно пройти
  await t.confirm();
  await tick();
  assert.equal(t.frame().src, "https://a.example/");
});

test("оценки других сайтов — отдельным списком; без адреса — просто текст", async () => {
  const t = setup({ ratings: [
    { name: "IMDb", value: 9.3, suffix: "/10", url: null },
    { name: "RT", value: 89, suffix: "%", url: "https://www.rottentomatoes.com/m/x" },
  ] });
  await tick();
  assert.equal(t.doc.querySelector('[title="IMDb: 9.3/10"]').tagName, "DIV");
  const rt = t.doc.querySelector('[title="RT: 89%"]');
  assert.equal(rt.textContent, "RT89%");
  assert.ok(rt.querySelector("svg")); // значок сайта
  assert.equal(rt.closest("#site-jumper-embed"), null); // не на плеере
  assert.equal(rt.href, "https://www.rottentomatoes.com/m/x");
});

test("ошибка загрузки оценок не мешает плееру", async () => {
  const t = setup();
  t.w.chrome.runtime.sendMessage = async (msg) => { if (msg.type === "ratings") throw new Error("нет связи"); return { json: PLAYERS }; };
  await t.start();
  assert.equal(t.frame().src, "https://a.example/");
});

test("оценки встают под рейтинг Кинопоиска и убираются не на странице фильма", async () => {
  const t = setup({ ratings: [{ name: "IMDb", value: 9.3, suffix: "/10", url: null }] });
  const column = t.doc.createElement("div");
  column.className = "styles_filmRating__abc";
  column.innerHTML = "<div>9.1</div><div>баннер</div>";
  t.doc.body.appendChild(column);
  await tick(60);
  const list = t.doc.getElementById("site-jumper-ratings");
  assert.equal(list.previousElementSibling, column.firstElementChild);
  t.w.history.pushState({}, "", "/");
  t.doc.body.appendChild(t.doc.createElement("i"));
  await tick(60);
  assert.equal(t.doc.getElementById("site-jumper-ratings"), null);
});

test("нет колонки и нет оценок — подпись под заголовком", async () => {
  const t = setup();
  await tick();
  const list = t.doc.getElementById("site-jumper-ratings");
  assert.equal(list.previousElementSibling, t.doc.getElementById("title"));
  assert.match(list.textContent, /нет оценок/);
});

test("перерисовка колонки не запрашивает оценки заново", async () => {
  const t = setup();
  let calls = 0;
  t.w.chrome.runtime.sendMessage = async () => { calls++; return { list: [] }; };
  await tick();
  t.doc.getElementById("site-jumper-ratings").remove();
  await tick(60);
  assert.ok(t.doc.getElementById("site-jumper-ratings"));
  assert.equal(calls, 1); // только первый, отложенный с самого старта
});

test("sendMessage бросает сразу — список сообщает об этом, sync не падает", async () => {
  const t = setup();
  t.w.chrome.runtime.sendMessage = () => { throw new Error("Extension context invalidated"); };
  t.w.history.pushState({}, "", "/film/999/");
  t.doc.body.appendChild(t.doc.createElement("i"));
  await tick(60);
  assert.match(t.doc.getElementById("site-jumper-ratings").textContent, /не загрузились/);
});

test("вторая копия расширения не добавляет второй список", async () => {
  const t = setup({ ratings: [{ name: "IMDb", value: 6.7, suffix: "/10", url: null }] });
  t.w.eval("{" + SRC + "}"); // вторая копия на той же странице
  await tick(100);
  assert.equal(t.doc.querySelectorAll("#site-jumper-ratings").length, 1);
});

test("Wikidata не ответила — под оценками видно почему", async () => {
  const t = setup({ ratings: [{ name: "IMDb", value: 6.7, suffix: "/10", url: null }], problem: "Wikidata — HTTP 429" });
  await tick();
  assert.match(t.doc.getElementById("site-jumper-ratings").textContent, /6.7.*HTTP 429/);
});

test("тёмная тема: список берёт цвет названия", async () => {
  const t = setup();
  t.doc.querySelector("h1").style.color = "rgb(255, 255, 255)";
  t.doc.body.appendChild(t.doc.createElement("i"));
  await tick(60);
  assert.equal(t.doc.getElementById("site-jumper-ratings").style.color, "rgb(255, 255, 255)");
});
