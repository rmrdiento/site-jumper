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

function setup({ url = "https://www.kinopoisk.ru/film/326/", store = {}, brokenStorage = false, ratings = [], failed, noAccess, body = "", imdb = {} } = {}) {
  const dom = new JSDOM('<body><div id="col"><div id="title"><h1 itemprop="name">Тест</h1></div></div>' + body + '</body>',
    { url, runScripts: "outside-only", pretendToBeVisual: true });
  const w = dom.window;
  const opened = [];
  let changed;
  w.open = (...a) => opened.push(a);
  w.ResizeObserver = class { constructor(f) { w.resized = f; } observe() {} }; // раскладки в jsdom нет: размеры блока — 0, ширину окна задаём сами
  Object.defineProperty(w.document.documentElement, "clientWidth", { value: 1024 });
  const asked = [];
  w.IntersectionObserver = class { constructor(f) { this.f = f; } observe(target) { this.f([{ isIntersecting: true, target }]); } unobserve() {} };
  w.chrome = {
    storage: { local: {
      get: async (keys) => Object.fromEntries([].concat(keys).map((k) => [k, store[k]])),
      set: async (o) => { Object.assign(store, o); },
    }, onChanged: { addListener: (f) => { changed = f; } } },
    runtime: { sendMessage: async (msg) => (msg.type === "imdb" ? (asked.push(msg.id), { value: imdb[msg.id] ?? null }) : msg.type === "ratings" ? { list: ratings, failed, noAccess } : { json: PLAYERS }) },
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
  const drag = (dx, dy, target = box().firstElementChild) => {
    const fire = (type, x, y) => target.dispatchEvent(new w.MouseEvent(type, { clientX: x, clientY: y, bubbles: true, cancelable: true }));
    fire("pointerdown", 10, 10); fire("pointermove", 10 + dx, 10 + dy); fire("pointerup", 10 + dx, 10 + dy);
  };
  const box = () => doc.getElementById("site-jumper-embed");
  return { asked, drag, change: (ch) => changed(ch), w, doc, store, opened, btn, press, confirm, start, box, frame: () => doc.querySelector("#site-jumper-embed iframe") };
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
  assert.equal(t.box().style.width, "900px");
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
  const t = setup({ ratings: [{ name: "IMDb", value: 6.7, suffix: "/10", url: null }], failed: [{ name: "Wikidata", reason: "HTTP 429" }] });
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

test("перетаскивание: плеер встаёт на новое место, место запоминается, «⤓» возвращает", async () => {
  const t = setup();
  await tick();
  t.drag(2, 1); // дрожание руки — не перетаскивание
  assert.equal(t.box().style.position, "");
  t.drag(120, 80);
  assert.equal(t.box().style.position, "fixed");
  assert.equal(t.box().style.left, "120px");
  assert.equal(t.box().nextElementSibling, t.doc.getElementById("title")); // в DOM не переносим, иначе видео перезагрузится
  await tick();
  assert.deepEqual({ ...t.store.playerPos }, { x: 120, y: 80 });
  const again = setup({ store: t.store });
  await tick();
  assert.equal(again.box().style.top, "80px");
  again.btn("⤓").click();
  await tick();
  assert.equal(again.box().style.position, "");
  assert.equal(again.store.playerPos, null);
});

test("замок: не двигается и не меняет размер, запоминается; снимается", async () => {
  const t = setup();
  await tick();
  t.btn("🔓").click();
  await tick();
  assert.equal(t.store.playerLocked, true);
  t.drag(120, 80);
  t.btn("S").click();
  assert.equal(t.box().style.position, "");
  assert.equal(t.box().style.width, "582px");
  assert.equal(t.box().style.resize, "none");
  const again = setup({ store: t.store });
  await tick();
  again.btn("🔒").click();
  again.drag(120, 80);
  assert.equal(again.box().style.position, "fixed");
});

test("размер, выбранный до перетаскивания, сохраняется и после него", async () => {
  const t = setup({ store: { playerSize: { w: "900px", h: "380px" } } });
  await tick();
  t.drag(120, 80); // в jsdom ширина блока 0: сохранится «0px»
  await tick();
  assert.equal(t.store.playerSize.w, "0px");
  t.btn("L").click();
  t.w.resized();
  await tick(350);
  assert.deepEqual({ ...t.store.playerSize }, { w: "900px", h: "380px" });
});

test("прозрачность — только у перемещённого плеера, меняется сразу", async () => {
  const t = setup({ store: { fade: 0.5 } });
  await tick();
  assert.equal(t.box().style.getPropertyValue("--sj-fade"), "0.5");
  assert.ok(!t.box().classList.contains("sj-moved"));
  t.drag(120, 80);
  assert.ok(t.box().classList.contains("sj-moved"));
  t.change({ fade: { newValue: 1 } });
  assert.equal(t.box().style.getPropertyValue("--sj-fade"), "1");
  t.btn("⤓").click();
  assert.ok(!t.box().classList.contains("sj-moved"));
});

const LISTS = "https://www.kinopoisk.ru/lists/movies/top250/";
const rowHtml = (id) => `<div class="row"><a href="/film/${id}/"></a><div><div class="k"><div class="styles_kinopoiskValueBlock__x">8</div></div></div></div>`;

test("подборка: IMDb под оценкой, один запрос на фильм; строка сменила фильм — новая оценка", async () => {
  const t = setup({ url: LISTS, body: rowHtml(1) + rowHtml(2) + rowHtml(3), imdb: { 1: 8.7, 3: 5.5, 4: 4 } });
  await tick(60);
  const badges = () => [...t.doc.querySelectorAll(".site-jumper-imdb")].map((b) => b.title);
  assert.deepEqual(badges(), ["IMDb: 8.7/10", "IMDb: 5.5/10"]);
  t.doc.body.append("ещё");
  await tick(60);
  assert.deepEqual(t.asked, ["1", "2", "3"]);
  t.doc.querySelector(".row a").href = "/film/4/";
  t.doc.body.append("ещё");
  await tick(60);
  assert.deepEqual(badges(), ["IMDb: 4/10", "IMDb: 5.5/10"]);
  t.change({ hiddenRatings: { newValue: ["IMDb"] } });
  assert.deepEqual(badges(), []);
  t.change({ hiddenRatings: { newValue: [] } });
  await tick(60);
  assert.equal(badges().length, 2);
});

test("подборка: строка сменила фильм, пока ждала в очереди, или перерисовала оценку — чужой оценки не остаётся", async () => {
  const value = (id) => ({ value: Number(id) / 10 });
  const t = setup({ url: LISTS, body: [1, 2, 3, 4, 5, 6].map(rowHtml).join("") });
  const asked = [];
  t.w.chrome.runtime.sendMessage = async ({ id }) => { asked.push(id); await tick(80); return value(id); };
  const last = [...t.doc.querySelectorAll(".row")].at(-1);
  const show = async (id, ms) => { last.querySelector("a").href = `/film/${id}/`; t.doc.body.append("ещё"); await tick(ms); };
  await tick(20);
  await show(17, 300);
  assert.deepEqual(asked, ["1", "2", "3", "4", "5", "17"]);
  await show(24, 200);
  assert.deepEqual([...last.querySelectorAll(".site-jumper-imdb")].map((b) => b.title), ["IMDb: 2.4/10"]);
  last.querySelector(".k").innerHTML = "";
  t.doc.body.append("ещё");
  await tick(60);
  assert.equal(last.querySelector(".site-jumper-imdb"), null);
});

test("поиск: IMDb рядом с оценкой; выключенный IMDb не запрашивается; на странице фильма значков нет", async () => {
  const body = '<div class="search_results"><div class="element"><div class="right"><div class="rating">8.5</div><a href="/film/301/cast/">актеры</a></div></div></div>';
  const url = "https://www.kinopoisk.ru/index.php?kp_query=x";
  const t = setup({ url, body, imdb: { 301: 8.7 } });
  await tick(60);
  assert.equal(t.doc.querySelector(".rating").nextElementSibling.textContent.trim().endsWith("8.7"), true);
  const off = setup({ url, body, imdb: { 301: 8.7 }, store: { hiddenRatings: ["IMDb"] } });
  await tick(60);
  assert.deepEqual(off.asked, []);
  const film = setup({ body: rowHtml(1), imdb: { 1: 8 } });
  await tick(60);
  assert.deepEqual(film.asked, []);
});

test("за кнопку плеер не тянется", async () => {
  const t = setup();
  t.drag(120, 80, t.btn("S"));
  assert.equal(t.box().style.position, "");
});

test("сворачивание запоминается; режим кино разворачивает", async () => {
  const t = setup();
  await tick();
  t.btn("–").click();
  await tick();
  const again = setup({ store: t.store });
  await tick();
  assert.ok(again.box().classList.contains("sj-collapsed"));
  again.btn("⛶").click();
  assert.ok(!again.box().classList.contains("sj-collapsed"));
  assert.ok(again.box().classList.contains("sj-theatre"));
});

test("автозагрузка: плеер сразу и без вопроса; свёрнутый ждёт разворачивания", async () => {
  const t = setup({ store: { autoload: true } });
  await tick(60);
  assert.equal(t.frame().src, "https://a.example/");
  const c = setup({ store: { autoload: true, playerCollapsed: true } });
  await tick(60);
  assert.equal(c.frame(), null);
  c.btn("▢").click();
  await tick();
  assert.equal(c.frame().src, "https://a.example/");
});

test("«⏭» включает следующий плеер по кругу", async () => {
  const t = setup();
  await t.start();
  t.btn("⏭").click();
  assert.equal(t.frame().src, "https://b.example/");
  t.btn("⏭").click();
  assert.equal(t.frame().src, "https://a.example/");
});

test("открытый фильм попадает в недавние; в приватном окне — нет", async () => {
  const t = setup();
  await tick();
  assert.deepEqual(JSON.parse(JSON.stringify(t.store.recent)), [{ id: "326", kind: "film", title: "Тест" }]);
  t.w.chrome.extension = { inIncognitoContext: true };
  t.w.history.pushState({}, "", "/series/999/");
  t.doc.body.appendChild(t.doc.createElement("i"));
  await tick(60);
  assert.equal(t.store.recent.length, 1);
});

test("выключенные в меню оценки скрыты сразу; выключены все — запросов нет", async () => {
  const t = setup({ ratings: [{ name: "IMDb", value: 6.7, suffix: "/10", url: null }, { name: "RT", value: 42, suffix: "%", url: null }], failed: [{ name: "Letterboxd", reason: "HTTP 403" }] });
  await tick();
  const list = () => t.doc.getElementById("site-jumper-ratings");
  assert.equal(list().querySelectorAll("b")[1].style.color, "rgb(255, 0, 0)");
  t.store.hiddenRatings = ["RT", "Letterboxd"];
  t.change({ hiddenRatings: {} });
  await tick();
  assert.equal(list().textContent, "IMDbIMDb6.7");
  t.store.hiddenRatings = ["IMDb", "Letterboxd", "RT", "Metacritic"];
  t.w.chrome.runtime.sendMessage = () => assert.fail("лишний запрос");
  t.change({ hiddenRatings: {} });
  await tick();
  assert.equal(list().style.display, "none");
});

test("нет доступа к сайтам — подсказка, где его дать", async () => {
  const t = setup({ failed: [{ name: "RT", reason: "NetworkError" }], noAccess: true });
  await tick();
  assert.match(t.doc.getElementById("site-jumper-ratings").textContent, /Разрешить доступ/);
});

test("переход на другой фильм в режиме кино убирает затемнение", async () => {
  const t = setup();
  t.btn("⛶").click();
  assert.ok(t.doc.getElementById("site-jumper-backdrop"));
  t.w.history.pushState({}, "", "/film/999/");
  t.doc.body.appendChild(t.doc.createElement("i"));
  await tick(100);
  assert.equal(t.doc.getElementById("site-jumper-backdrop"), null);
});

test("вместе с местом сохраняется ширина: старый размер «100%» не растянет плеер на всё окно", async () => {
  const t = setup({ store: { playerSize: { w: "100%", h: "380px" } } });
  await tick();
  t.drag(120, 80);
  await tick();
  assert.match(t.store.playerSize.w, /px$/);
});

test("заголовок сменил текст на месте — в недавних новое название", async () => {
  const t = setup();
  await tick();
  t.doc.querySelector("h1").firstChild.nodeValue = "Новый";
  await tick(60);
  assert.equal(t.store.recent[0].title, "Новый");
});
