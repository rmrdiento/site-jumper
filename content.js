// Плееры прямо на странице фильма/сериала: блок над заголовком фильма, 582×280 на экране 1920 px.
// Список плееров — из API Kinobox (как на зеркале), выбор плеера и озвучки — своя панель. Кинопоиск запрещает чужие фреймы через CSP — её снимает правило из rules.json.
(() => {
  const api = globalThis.browser ?? chrome;
  // CSP снимается только у документа, загруженного сразу на странице фильма; пришли по SPA-ссылке с другой страницы — нужна перезагрузка.
  const loadedOnFilm = !!filmId(location.href);
  let reloading = false; // sync() срабатывает на каждую мутацию — перезагружаем один раз
  const SKIP_KEY = "skipConfirm";
  const SKIP_MIRROR_KEY = "skipConfirmMirror";
  const PLAYERS_WARNING = "Плееры загружаются со сторонних сайтов: там возможна реклама. Продолжить?";
  const MIRROR_WARNING = "Откроется сторонний сайт kinopoisk.me: там возможна реклама. Продолжить?";

  // После перезагрузки расширения API в уже открытой вкладке бросает исключение: тогда работаем без сохранения настроек.
  const storage = {
    get: async (keys) => { try { return await api.storage.local.get(keys); } catch { return {}; } },
    set: async (obj) => { try { await api.storage.local.set(obj); } catch { /* не сохранилось — не страшно */ } },
  };
  const EMBED_ID = "site-jumper-embed";
  const btnCss = "padding:10px 16px;border:0;border-radius:999px;cursor:pointer;font:600 14px system-ui,sans-serif;";

  // Своё окно подтверждения: window.confirm() в контент-скриптах ненадёжен (в Firefox может молча не показываться).
  // Возвращает { ok, remember }.
  function askConfirm(message) {
    return new Promise((resolve) => {
      const overlay = document.createElement("div");
      overlay.style.cssText = "position:fixed;inset:0;z-index:2147483647;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.6);";
      const box = document.createElement("div");
      box.style.cssText = "max-width:380px;padding:20px;border-radius:12px;background:#fff;color:#111;font:14px/1.4 system-ui,sans-serif;";
      box.innerHTML =
        `<p style="margin:0 0 12px"></p>` +
        `<label style="display:block;margin-bottom:14px"><input type="checkbox"> Больше не спрашивать</label>` +
        `<div style="display:flex;gap:8px;justify-content:flex-end"></div>`;
      box.querySelector("p").textContent = message;
      const remember = box.querySelector("input");
      const row = box.querySelector("div");
      const done = (ok) => { overlay.remove(); resolve({ ok, remember: remember.checked }); };
      for (const [text, ok, css] of [["Отмена", false, "background:#ddd;color:#111;"], ["Продолжить", true, "background:#f60;color:#fff;"]]) {
        const b = document.createElement("button");
        b.textContent = text;
        b.style.cssText = btnCss + css;
        b.addEventListener("click", () => done(ok));
        row.appendChild(b);
      }
      overlay.addEventListener("click", (e) => { if (e.target === overlay) done(false); });
      overlay.appendChild(box);
      document.body.appendChild(overlay);
    });
  }

  async function confirmOnce(key = SKIP_KEY, message = PLAYERS_WARNING) {
    const { [key]: skip } = await storage.get(key);
    if (skip) return true;
    const { ok, remember } = await askConfirm(message);
    if (ok && remember) await storage.set({ [key]: true });
    return ok;
  }

  // Заголовок — h1[itemprop=name] (классы Кинопоиска с хешами меняются, itemprop стабильный). Блок ставим перед его обёрткой,
  // т.е. над заголовком в той же колонке. Второй h1 на странице — окно cookie, поэтому ищем по itemprop.
  const findTitle = () => document.querySelector('h1[itemprop="name"]')?.parentElement;

  const selectCss = "flex:1;min-width:0;height:32px;padding:0 8px;border:0;border-radius:6px;background:#333;color:#fff;font:13px system-ui,sans-serif;";
  const PLAYER_KEY = "lastPlayer";
  const VOICE_KEY = "lastVoice";

  // Список плееров запрашивает background.js (у content script на странице действует CORS).
  async function loadPlayers(id) {
    const res = await api.runtime.sendMessage({ type: "players", id });
    if (!res || res.error) throw new Error(res?.error ?? "нет ответа от фонового скрипта");
    return normalizePlayers(res.json);
  }

  function makeFrame(src) {
    const frame = document.createElement("iframe");
    frame.src = src;
    // "*": плееры перенаправляют на другие домены, а голое "fullscreen" действует только на домен из src.
    frame.allow = "fullscreen *; autoplay *; encrypted-media *; picture-in-picture *";
    frame.allowFullscreen = true;
    frame.referrerPolicy = "origin"; // без Referer Alloha и др. отвечают «Ошибка!»; "origin" отдаёт только https://www.kinopoisk.ru/
    frame.style.cssText = "display:block;flex:1;min-height:0;width:100%;border:0;";
    return frame;
  }

  const makeSelect = (items) => {
    const sel = document.createElement("select");
    sel.style.cssText = selectCss;
    items.forEach((text, i) => sel.add(new Option(text, i)));
    return sel;
  };

  // Панель выбора (плеер + озвучка) над iframe.
  async function showPlayers(box, start, id) {
    const players = await loadPlayers(id);
    if (!players.length) { start.textContent = "Плееры не найдены"; return; }

    const { [PLAYER_KEY]: last, [VOICE_KEY]: lastVoice } = await storage.get([PLAYER_KEY, VOICE_KEY]);
    let voiceName = lastVoice;
    const bar = document.createElement("div");
    bar.style.cssText = "display:flex;gap:8px;padding:6px;background:#1b1b1b;";
    const playerSel = makeSelect(players.map((p) => p.label));
    const voiceSel = makeSelect([]);
    bar.append(playerSel, voiceSel);

    let frame = null;
    const load = (url) => {
      const next = makeFrame(url);
      (frame ?? start).replaceWith(next);
      frame = next;
    };
    const fillVoices = () => {
      const p = players[playerSel.value];
      voiceSel.replaceChildren(...p.translations.map((t, i) => new Option(`${t.name} (${t.quality})`, i)));
      voiceSel.hidden = !p.translations.length;
      const i = voiceIndex(p.translations, voiceName);
      voiceSel.value = Math.max(0, i);
      return p.translations[i]?.url ?? p.url; // запомненной озвучки у этого плеера нет — его адрес по умолчанию
    };
    playerSel.addEventListener("change", () => {
      const p = players[playerSel.value];
      load(fillVoices());
      storage.set({ [PLAYER_KEY]: p.type });
    });
    voiceSel.addEventListener("change", () => {
      const t = players[playerSel.value].translations[voiceSel.value];
      load(t.url);
      if (t.name === NO_NAME) return; // «Не указано» не запоминаем: оно совпало бы у любого другого плеера
      voiceName = t.name;
      storage.set({ [VOICE_KEY]: t.name });
    });

    const startIndex = Math.max(0, players.findIndex((p) => p.type === last));
    playerSel.value = startIndex;
    const url = fillVoices();
    box.firstElementChild.after(bar); // под панелью размера
    load(url);
  }

  // Размер плеера: пресеты, запоминание, режим кино (на всё окно, выход — Esc) и ссылка на зеркало.
  const SIZE_KEY = "playerSize";
  const DEFAULT_SIZE = { w: "582px", h: "280px" };
  const PRESETS = [["S", { w: "440px", h: "220px" }], ["M", DEFAULT_SIZE], ["L", { w: "100%", h: "380px" }]];
  const applySize = (box, s) => { box.style.width = s.w; box.style.height = s.h; };

  const style = document.createElement("style");
  style.textContent = `#${EMBED_ID}.sj-theatre{position:fixed!important;inset:3vh 3vw!important;width:auto!important;height:auto!important;max-width:none!important;margin:0!important;resize:none!important;z-index:2147483646!important;}`;
  document.head.appendChild(style);

  // Оценки других сайтов — под рейтингом Кинопоиска: загружаются сразу, без клика.
  const RATINGS_ID = "site-jumper-ratings";

  // Значки нарисованы здесь же: без файлов и без запросов на чужие сайты.
  const svg = (body) => `<svg width="28" height="16" viewBox="0 0 28 16" aria-hidden="true">${body}</svg>`;
  const letter = (x, y, size, text) => `<text x="${x}" y="${y}" text-anchor="middle" font-family="Arial Black,Arial,sans-serif" font-weight="900" font-size="${size}" fill="#000">${text}</text>`;
  const LOGOS = {
    IMDb: svg(`<rect width="28" height="16" rx="3" fill="#f5c518"/>${letter(14, 11.5, 9.5, "IMDb")}`),
    Letterboxd: svg(`<circle cx="7" cy="8" r="5.5" fill="#ff8000"/><circle cx="21" cy="8" r="5.5" fill="#40bcf4"/><circle cx="14" cy="8" r="5.5" fill="#00e054"/>`),
    RT: svg(`<circle cx="14" cy="9" r="6.5" fill="#fa320a"/><path d="M14 4 9 3l3-1 1-2 2 2 4 0-3 2 1 2z" fill="#0a8f3c"/>`),
    Metacritic: svg(`<circle cx="14" cy="8" r="8" fill="#ffcc33"/>${letter(14, 11.5, 10, "M")}`),
  };

  function buildRatings(id) {
    const list = document.createElement("div");
    list.id = RATINGS_ID;
    list.dataset.id = id;
    list.style.cssText = "display:flex;flex-direction:column;gap:6px;margin:16px 0;font-size:14px;line-height:18px;";
    const note = (text) => { list.textContent = text; list.style.opacity = ".6"; };
    note("Другие сайты: загрузка…");
    // через then: после перезагрузки расширения sendMessage бросает сразу, а не отклоняет промис
    Promise.resolve().then(() => api.runtime.sendMessage({ type: "ratings", id })).then((res) => {
      const problem = res?.problem && `Не все сайты: ${res.problem}`;
      if (!res?.list?.length) return note(problem || "Другие сайты: нет оценок");
      list.textContent = "";
      list.style.opacity = "";
      for (const r of res.list) {
        const row = document.createElement(r.url ? "a" : "div");
        row.title = `${r.name}: ${r.value}${r.suffix}`;
        if (r.url) Object.assign(row, { href: r.url, target: "_blank", rel: "noopener noreferrer" });
        row.style.cssText = "display:flex;justify-content:space-between;align-items:center;color:inherit;text-decoration:none;";
        const name = document.createElement("span");
        name.style.cssText = "display:flex;align-items:center;gap:8px;";
        name.innerHTML = LOGOS[r.name] ?? ""; // только константы выше
        name.append(r.name);
        const value = document.createElement("b");
        value.textContent = `${r.value}${r.suffix === "%" ? "%" : ""}`;
        row.append(name, value);
        list.appendChild(row);
      }
      if (problem) {
        const row = document.createElement("div");
        row.textContent = problem;
        row.style.cssText = "opacity:.6;font-size:12px;";
        list.appendChild(row);
      }
    }).catch((err) => {
      console.error("[Site Jumper]", err);
      note("Другие сайты: не загрузились");
    });
    return list;
  }

  // Колонка рейтинга (класс с хешем, поэтому по началу имени); не нашли — ставим под заголовком.
  let ratingsList = null;
  function placeRatings(id, title) {
    // Список уже вставила вторая копия расширения: не добавляем свой и не перетягиваем (иначе дубль и вечная борьба за место).
    const other = document.getElementById(RATINGS_ID);
    if (other && other !== ratingsList) { ratingsList?.remove(); return; }
    // Узел храним: если React выбросил колонку вместе со списком, вставляем тот же без нового запроса.
    if (ratingsList?.dataset.id !== id) ratingsList = buildRatings(id);
    const list = ratingsList;
    // Тёмная тема: цвет берём у самого заголовка (обёртка может оставаться чёрной), иначе текст не видно.
    const color = getComputedStyle(title.querySelector("h1")).color;
    if (list.style.color !== color) list.style.color = color;
    const column = document.querySelector('[class*="styles_filmRating"]');
    const rating = column?.contains(title) ? null : column?.firstElementChild;
    if (rating && rating !== list) { if (list.previousElementSibling !== rating) rating.after(list); }
    else if (title.nextElementSibling !== list) title.after(list);
  }

  function buildToolbar(box) {
    const bar = document.createElement("div");
    bar.style.cssText = "display:flex;gap:4px;padding:4px 6px;background:#161616;";
    const tool = (text, title, onClick) => {
      const b = document.createElement("button");
      b.textContent = text;
      b.title = title;
      b.style.cssText = "min-width:28px;height:24px;padding:0 8px;border:0;border-radius:4px;cursor:pointer;background:#333;color:#fff;font:12px system-ui,sans-serif;";
      b.addEventListener("click", onClick);
      bar.appendChild(b);
      return b;
    };
    for (const [name, size] of PRESETS) tool(name, `Размер плеера: ${name}`, () => applySize(box, size));

    // Затемнение — отдельный слой: перекрывает страницу и закрывает режим по клику. Esc работает, пока фокус не в чужом iframe.
    let backdrop = null;
    const onEsc = (e) => {
      if (!box.isConnected) return document.removeEventListener("keydown", onEsc, true);
      if (e.key === "Escape") toggleTheatre();
    };
    const theatre = tool("⛶", "Режим кино (Esc — выйти)", () => toggleTheatre());
    function toggleTheatre() {
      const on = box.classList.toggle("sj-theatre");
      theatre.textContent = on ? "✕" : "⛶";
      backdrop?.remove();
      backdrop = null;
      if (on) {
        backdrop = document.createElement("div");
        backdrop.style.cssText = "position:fixed;inset:0;z-index:2147483645;background:rgba(0,0,0,.88);";
        backdrop.textContent = "✕";
        backdrop.title = "Закрыть (Esc)";
        backdrop.style.cssText += "color:#fff;font:20px system-ui,sans-serif;text-align:right;padding:2px 10px;cursor:pointer;"; // видна и когда фокус в плеере и Esc не доходит
        backdrop.addEventListener("click", toggleTheatre);
        document.body.appendChild(backdrop);
      }
      document[on ? "addEventListener" : "removeEventListener"]("keydown", onEsc, true);
    }

    const mirror = tool("↗ зеркало", "Открыть эту страницу на зеркале в новой вкладке", async () => {
      try {
        const href = mirrorUrl(location.href);
        if (href && (await confirmOnce(SKIP_MIRROR_KEY, MIRROR_WARNING))) window.open(href, "_blank", "noopener");
      } catch (err) {
        console.error("[Site Jumper]", err);
      }
    });
    mirror.style.marginLeft = "auto";
    return bar;
  }

  function buildEmbed(id) {
    const box = document.createElement("div");
    box.id = EMBED_ID;
    box.dataset.id = id;
    // resize:both — размер тянется за правый нижний угол; max-width ограничивает шириной колонки.
    box.style.cssText = `display:flex;flex-direction:column;width:${DEFAULT_SIZE.w};height:${DEFAULT_SIZE.h};min-width:320px;min-height:180px;max-width:100%;resize:both;margin:0 0 16px;border-radius:8px;overflow:hidden;background:#111;`;
    box.prepend(buildToolbar(box));
    storage.get(SIZE_KEY).then(({ [SIZE_KEY]: s }) => { if (s) applySize(box, s); });
    new ResizeObserver(() => {
      if (box.classList.contains("sj-theatre")) return;
      clearTimeout(box.sizeTimer);
      box.sizeTimer = setTimeout(() => storage.set({ [SIZE_KEY]: { w: box.style.width, h: box.style.height } }), 300);
    }).observe(box);

    const start = document.createElement("button");
    start.textContent = "▶ Смотреть здесь";
    start.style.cssText = btnCss + "flex:1;width:100%;border-radius:0;background:#222;color:#fff;";
    start.addEventListener("click", async () => {
      try {
        if (!(await confirmOnce())) return;
        start.textContent = "Загрузка плееров…";
        await showPlayers(box, start, id);
      } catch (err) {
        console.error("[Site Jumper]", err);
        start.textContent = "Не удалось загрузить плееры — нажмите, чтобы повторить";
      }
    });
    box.appendChild(start);
    return box;
  }

  function sync() {
    let box = document.getElementById(EMBED_ID);
    const id = filmId(location.href);
    if (!id) { box?.remove(); document.getElementById(RATINGS_ID)?.remove(); return; }
    if (!loadedOnFilm) { reloading ||= (location.reload(), true); return; } // shortcut: страница перезагружается при SPA-переходе на фильм; без неё не обойтись, CSP не снять у уже загруженного документа

    for (const stale of document.querySelectorAll("#" + RATINGS_ID)) if (stale.dataset.id !== id) stale.remove(); // оценки прошлого фильма не должны висеть, пока рисуется новый

    const title = findTitle();
    if (!title) return; // страница ещё рисуется: повторим на следующей мутации

    if (box && box.dataset.id !== id) { box.remove(); box = null; } // другой фильм (SPA)
    box ??= buildEmbed(id);
    if (box.nextElementSibling !== title) title.before(box);
    placeRatings(id, title);
  }

  // Кинопоиск — SPA: React перерисовывает страницу и меняет адрес без перезагрузки.
  let queued = false;
  const schedule = () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => { queued = false; sync(); });
  };
  new MutationObserver(schedule).observe(document.body, { childList: true, subtree: true });
  sync();
})();
