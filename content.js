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
  const BACKDROP_ID = "site-jumper-backdrop";
  const btnCss = "padding:10px 16px;border:0;border-radius:999px;cursor:pointer;font:600 14px system-ui,sans-serif;";

  // Верхний слой (popover) — единственный способ оказаться над шапкой Кинопоиска, не перенося блок в DOM: z-index не выходит за слой его колонки.
  // Старый браузер без popover: плеер просто может оказаться под шапкой.
  function toTopLayer(el, on) {
    if (!el.showPopover || !el.isConnected || el.matches(":popover-open") === on) return;
    if (on) { el.popover = "manual"; el.showPopover(); } else { el.hidePopover(); el.popover = null; }
  }

  // Своё окно подтверждения: window.confirm() в контент-скриптах ненадёжен (в Firefox может молча не показываться).
  // Возвращает { ok, remember }. Окно — тоже в верхнем слое, иначе перемещённый плеер его закроет.
  function askConfirm(message) {
    return new Promise((resolve) => {
      const overlay = document.createElement("div");
      overlay.style.cssText = "position:fixed;inset:0;width:auto;height:auto;margin:0;padding:0;border:0;z-index:2147483647;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.6);";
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
      toTopLayer(overlay, true);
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
    if (players.length > 1) {
      const next = document.createElement("button");
      next.textContent = "⏭";
      next.title = "Следующий плеер — если этот не работает";
      next.style.cssText = "height:32px;padding:0 10px;border:0;border-radius:6px;cursor:pointer;background:#333;color:#fff;font:13px system-ui,sans-serif;";
      next.addEventListener("click", () => {
        playerSel.value = (Number(playerSel.value) + 1) % players.length;
        playerSel.dispatchEvent(new Event("change"));
      });
      bar.append(next);
    }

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

  // Настройки блока: размер, место (null — над заголовком), замок, свёрнут ли, загружать ли без клика (из меню расширения).
  const SIZE_KEY = "playerSize";
  const POS_KEY = "playerPos";
  const LOCK_KEY = "playerLocked";
  const COLLAPSED_KEY = "playerCollapsed";
  const AUTO_KEY = "autoload";
  const FADE_KEY = "fade"; // непрозрачность перемещённого плеера без мыши: 1 — не просвечивает
  const applyFade = (box, v) => box.style.setProperty("--sj-fade", v ?? 1);
  const applySize = (box, s) => { box.style.width = s.w; box.style.height = s.h; };

  const style = document.createElement("style");
  style.textContent = `#${EMBED_ID}.sj-theatre{position:fixed!important;inset:3vh 3vw!important;width:auto!important;height:auto!important;max-width:none!important;margin:0!important;resize:none!important;z-index:2147483646!important;}
#${EMBED_ID}.sj-collapsed{height:auto!important;min-height:0!important;resize:none!important;}
#${EMBED_ID}.sj-collapsed>:not(:first-child){display:none!important;}
#${EMBED_ID}{transition:opacity .2s;}
#${EMBED_ID}.sj-moved:not(.sj-theatre):not(:hover){opacity:var(--sj-fade,1);}`;
  document.head.appendChild(style);

  // Оценки других сайтов — под рейтингом Кинопоиска: загружаются сразу, без клика.
  const RATINGS_ID = "site-jumper-ratings";
  const HIDDEN_KEY = "hiddenRatings"; // выключенные в меню расширения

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
    (async () => {
      const { [HIDDEN_KEY]: hidden = [] } = await storage.get(HIDDEN_KEY);
      if (RATING_NAMES.every((n) => hidden.includes(n))) { list.style.display = "none"; return; } // всё выключено — и запросов нет
      const res = await api.runtime.sendMessage({ type: "ratings", id });
      const shown = (res?.list ?? []).filter((r) => !hidden.includes(r.name));
      const failed = (res?.failed ?? []).filter((f) => !hidden.includes(f.name));
      const problem = failed.length && (res.noAccess
        ? "Нет доступа к другим сайтам: кнопка «Расширения» (пазл) в браузере → Site Jumper → «Разрешить доступ»"
        : `Не все сайты: ${failed.map((f) => `${f.name} — ${f.reason}`).join("; ")}`);
      if (!shown.length) return note(problem || "Другие сайты: нет оценок");
      list.textContent = "";
      list.style.opacity = "";
      for (const r of shown) {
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
        value.style.color = ratingColor(r.value, r.suffix);
        row.append(name, value);
        list.appendChild(row);
      }
      if (problem) {
        const row = document.createElement("div");
        row.textContent = problem;
        row.style.cssText = "opacity:.6;font-size:12px;";
        list.appendChild(row);
      }
    })().catch((err) => {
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

  // IMDb в подборках и поиске — рядом с оценкой Кинопоиска. Спрашиваем, только когда строка видна, и не больше четырёх сразу.
  const LIST_RATING = '[class*="styles_kinopoiskValueBlock"], .search_results .rating';
  const BADGE_CLASS = "site-jumper-imdb";
  let listed = new WeakMap(); // элемент с оценкой → { id, badge }
  let imdbOn = false; // пока не прочитали настройку
  let active = 0;
  const waiting = [];
  const onScreen = new IntersectionObserver((entries) => {
    for (const { isIntersecting, target } of entries) if (isIntersecting) {
      onScreen.unobserve(target);
      if (!waiting.includes(target)) waiting.push(target); // строка сменила фильм, ещё стоя в очереди
    }
    nextBadge();
  }, { rootMargin: "300px" });

  function listedFilm(el) {
    for (let n = el.parentElement, i = 0; n && i < 6; n = n.parentElement, i++) {
      const link = n.querySelector('a[href*="/film/"], a[href*="/series/"]');
      if (link) return filmId(link.href);
    }
    return null;
  }

  function markLists() {
    if (!imdbOn || filmId(location.href)) return;
    for (const b of document.querySelectorAll("." + BADGE_CLASS)) if (b.ratingEl && !b.ratingEl.isConnected) b.remove(); // оценку перерисовали, а наш значок остался
    for (const el of document.querySelectorAll(LIST_RATING)) {
      const id = listedFilm(el);
      const known = listed.get(el);
      if (!id || known?.id === id) continue;
      known?.badge?.remove(); // React отдал ту же строку другому фильму
      listed.set(el, { id });
      onScreen.unobserve(el); // иначе повторный observe не сработает
      onScreen.observe(el);
    }
  }

  async function nextBadge() {
    if (active >= 4 || !waiting.length) return;
    const el = waiting.shift();
    const film = listed.get(el);
    active++;
    nextBadge();
    try {
      const res = film && el.isConnected && (await api.runtime.sendMessage({ type: "imdb", id: film.id }));
      if (res?.value && el.isConnected && listed.get(el) === film) film.badge = addBadge(el, res.value);
    } catch (err) {
      console.error("[Site Jumper]", err);
    }
    active--;
    nextBadge();
  }

  function addBadge(el, value) {
    const inSearch = el.matches(".rating");
    const after = inSearch ? el : el.parentElement; // в подборке — под числом оценок
    if (after.nextElementSibling?.classList.contains(BADGE_CLASS)) return null; // вторая копия расширения уже поставила
    const badge = document.createElement("div");
    badge.className = BADGE_CLASS;
    badge.ratingEl = el;
    badge.title = `IMDb: ${value}/10`;
    badge.innerHTML = LOGOS.IMDb; // константа выше
    badge.style.cssText = "display:flex;align-items:center;gap:6px;margin-top:4px;font:600 13px/16px system-ui,sans-serif;";
    // В поиске оценка Кинопоиска стоит абсолютно: встаём под неё, по её правому краю.
    if (inSearch) Object.assign(badge.style, { position: "absolute", margin: "0", top: `${el.offsetTop + el.offsetHeight + 6}px`, right: `${(el.offsetParent?.clientWidth ?? 0) - el.offsetLeft - el.offsetWidth}px` });
    const number = document.createElement("span");
    number.textContent = value;
    number.style.color = ratingColor(value, "/10");
    badge.append(number);
    after.after(badge);
    return badge;
  }

  function setImdbOn(hidden = []) {
    imdbOn = !hidden.includes("IMDb");
    if (imdbOn) return markLists();
    for (const b of document.querySelectorAll("." + BADGE_CLASS)) b.remove();
    listed = new WeakMap();
  }
  storage.get(HIDDEN_KEY).then((s) => setImdbOn(s[HIDDEN_KEY]));

  // onExpand — блок развернули. Возвращает { bar, restore }: restore применяет сохранённые настройки.
  function buildToolbar(box, onExpand) {
    const bar = document.createElement("div");
    bar.title = "Тяните за панель, чтобы переместить плеер";
    bar.style.cssText = "display:flex;flex-wrap:wrap;align-items:center;gap:4px;padding:4px 6px;background:#161616;color:#888;cursor:move;touch-action:none;user-select:none;";
    bar.append("⠿");
    const tool = (text, title, onClick) => {
      const b = document.createElement("button");
      b.textContent = text;
      b.title = title;
      b.style.cssText = "min-width:28px;height:24px;padding:0 8px;border:0;border-radius:4px;cursor:pointer;background:#333;color:#fff;font:12px system-ui,sans-serif;";
      b.addEventListener("click", onClick);
      bar.appendChild(b);
      return b;
    };
    const inTheatre = () => box.classList.contains("sj-theatre");
    const presets = SIZE_PRESETS.map(([name, size]) => tool(name, `Размер плеера: ${name}`, () => { applySize(box, size); place(); }));

    // Перемещение: блок остаётся на своём месте в DOM (перенос iframe перезагрузил бы видео), меняется только position.
    let pos = null;
    let locked = false;
    const fit = (p) => clampPos(p, { w: box.offsetWidth, h: box.offsetHeight }, { w: document.documentElement.clientWidth, h: window.innerHeight });
    function place() {
      dock.style.display = pos ? "" : "none";
      box.classList.toggle("sj-moved", !!pos);
      toTopLayer(box, !!pos || inTheatre());
      if (!pos) return Object.assign(box.style, { position: "", left: "", top: "", right: "", bottom: "", zIndex: "", margin: "0 0 16px" });
      Object.assign(box.style, { position: "fixed", zIndex: "2147483000", margin: "0" });
      if (inTheatre()) return; // размеры сейчас не свои; место поправим на выходе
      const { x, y } = fit(pos);
      Object.assign(box.style, { left: `${x}px`, top: `${y}px`, right: "auto", bottom: "auto" }); // auto — у popover по умолчанию inset:0
    }
    box.refit = place;
    // Окно стало меньше — плеер остаётся на виду; сохранённое место не меняем.
    window.addEventListener("resize", function onResize() {
      if (box.isConnected) place(); else window.removeEventListener("resize", onResize);
    });
    bar.addEventListener("pointerdown", (e) => {
      if (locked || e.button || inTheatre() || e.target.closest("button")) return;
      e.preventDefault();
      const from = box.getBoundingClientRect();
      let moved = false;
      bar.setPointerCapture?.(e.pointerId); // иначе над iframe движения мыши уйдут в него
      const move = (ev) => {
        const dx = ev.clientX - e.clientX, dy = ev.clientY - e.clientY;
        if (!moved && Math.hypot(dx, dy) < 4) return; // просто клик
        if (!moved && !pos) box.style.width = `${from.width}px`; // вне колонки max-width уже не держит прежнюю ширину
        moved = true;
        pos = { x: from.left + dx, y: from.top + dy };
        place();
        pos = fit(pos);
      };
      const end = () => {
        bar.removeEventListener("pointermove", move);
        for (const t of ["pointerup", "pointercancel"]) bar.removeEventListener(t, end);
        if (!moved) return;
        const size = { w: box.style.width, h: box.style.height }; // ширину зафиксировали выше
        box.savedSize = JSON.stringify(size);
        storage.set({ [POS_KEY]: pos, [SIZE_KEY]: size });
      };
      bar.addEventListener("pointermove", move);
      for (const t of ["pointerup", "pointercancel"]) bar.addEventListener(t, end);
    });

    // Затемнение — отдельный слой: перекрывает страницу и закрывает режим по клику. Esc работает, пока фокус не в чужом iframe.
    let backdrop = null;
    const onEsc = (e) => {
      if (!box.isConnected) return document.removeEventListener("keydown", onEsc, true);
      if (e.key === "Escape") toggleTheatre();
    };
    const theatre = tool("⛶", "Режим кино (Esc — выйти)", () => toggleTheatre());
    function toggleTheatre() {
      if (box.classList.contains("sj-collapsed")) setCollapsed(false);
      const on = box.classList.toggle("sj-theatre");
      theatre.textContent = on ? "✕" : "⛶";
      backdrop?.remove();
      backdrop = null;
      if (on) {
        backdrop = document.createElement("div");
        backdrop.id = BACKDROP_ID;
        backdrop.style.cssText = "position:fixed;inset:0;z-index:2147483645;background:rgba(0,0,0,.88);";
        backdrop.textContent = "✕";
        backdrop.title = "Закрыть (Esc)";
        backdrop.style.cssText += "color:#fff;font:20px system-ui,sans-serif;text-align:right;padding:2px 10px;cursor:pointer;"; // видна и когда фокус в плеере и Esc не доходит
        backdrop.addEventListener("click", toggleTheatre);
        document.body.appendChild(backdrop);
      }
      document[on ? "addEventListener" : "removeEventListener"]("keydown", onEsc, true);
      place();
    }

    const collapse = tool("–", "", () => {
      if (inTheatre()) toggleTheatre();
      const on = !box.classList.contains("sj-collapsed");
      setCollapsed(on);
      storage.set({ [COLLAPSED_KEY]: on });
    });
    function setCollapsed(on) {
      box.classList.toggle("sj-collapsed", on);
      collapse.textContent = on ? "▢" : "–";
      collapse.title = on ? "Развернуть плеер" : "Свернуть плеер в полоску (видео не останавливается)";
      place();
      if (!on) onExpand();
    }

    const lock = tool("🔓", "", () => { setLocked(!locked); storage.set({ [LOCK_KEY]: locked }); });
    function setLocked(on) {
      locked = on;
      lock.textContent = on ? "🔒" : "🔓";
      lock.title = on ? "Место и размер закреплены — нажмите, чтобы открепить" : "Закрепить место и размер плеера";
      bar.style.cursor = on ? "" : "move";
      box.style.resize = on ? "none" : "both";
      for (const b of [...presets, dock]) { b.disabled = on; b.style.opacity = on ? ".4" : ""; }
    }
    const dock = tool("⤓", "Вернуть плеер на место над заголовком", () => { pos = null; place(); storage.set({ [POS_KEY]: null }); });
    const mirror = tool("↗ зеркало", "Открыть эту страницу на зеркале в новой вкладке", async () => {
      try {
        const href = mirrorUrl(location.href);
        if (href && (await confirmOnce(SKIP_MIRROR_KEY, MIRROR_WARNING))) window.open(href, "_blank", "noopener");
      } catch (err) {
        console.error("[Site Jumper]", err);
      }
    });
    mirror.style.marginLeft = "auto";
    return {
      bar,
      restore(s) {
        if (s[POS_KEY]) pos = s[POS_KEY];
        setLocked(!!s[LOCK_KEY]);
        setCollapsed(!!s[COLLAPSED_KEY]);
      },
    };
  }

  function buildEmbed(id) {
    const box = document.createElement("div");
    box.id = EMBED_ID;
    box.dataset.id = id;
    // resize:both — размер тянется за правый нижний угол; max-width ограничивает шириной колонки.
    box.style.cssText = `display:flex;flex-direction:column;width:${DEFAULT_SIZE.w};height:${DEFAULT_SIZE.h};min-width:320px;min-height:180px;max-width:100%;resize:both;margin:0 0 16px;padding:0;border:0;border-radius:8px;overflow:hidden;background:#111;`;
    let autoload = false;
    const { bar, restore } = buildToolbar(box, () => tryAutoload());
    box.prepend(bar);
    box.savedSize = JSON.stringify(DEFAULT_SIZE); // что лежит в storage: обновлять при каждой записи размера
    storage.get([SIZE_KEY, POS_KEY, LOCK_KEY, COLLAPSED_KEY, AUTO_KEY, FADE_KEY]).then((s) => {
      applyFade(box, s[FADE_KEY]);
      if (s[SIZE_KEY]) { applySize(box, s[SIZE_KEY]); box.savedSize = JSON.stringify(s[SIZE_KEY]); }
      autoload = !!s[AUTO_KEY];
      restore(s);
    });
    new ResizeObserver(() => {
      if (box.classList.contains("sj-theatre")) return;
      clearTimeout(box.sizeTimer);
      box.sizeTimer = setTimeout(() => {
        const size = { w: box.style.width, h: box.style.height };
        if (JSON.stringify(size) === box.savedSize) return; // размер не меняли: не затираем выбранный в меню или в другой вкладке
        box.savedSize = JSON.stringify(size);
        storage.set({ [SIZE_KEY]: size });
      }, 300);
    }).observe(box);

    const start = document.createElement("button");
    start.textContent = "▶ Смотреть здесь";
    start.style.cssText = btnCss + "flex:1;width:100%;border-radius:0;background:#222;color:#fff;";
    let busy = false;
    const begin = async (agreed) => {
      if (busy) return;
      busy = true;
      try {
        if (!agreed && !(await confirmOnce())) return;
        start.textContent = "Загрузка плееров…";
        await showPlayers(box, start, id);
      } catch (err) {
        console.error("[Site Jumper]", err);
        start.textContent = "Не удалось загрузить плееры — нажмите, чтобы повторить";
      } finally {
        busy = false;
      }
    };
    start.addEventListener("click", () => begin(false));
    // Согласие на сторонние плееры дано в меню, рядом с самой настройкой. Во вкладке, открытой в фоне, ждём, пока её откроют.
    const tryAutoload = () => {
      if (!autoload || !start.isConnected || box.classList.contains("sj-collapsed")) return;
      if (document.hidden) return document.addEventListener("visibilitychange", tryAutoload, { once: true });
      autoload = false; // один раз на блок
      begin(true);
    };
    box.appendChild(start);
    return box;
  }

  // Недавно открытые (меню расширения). При SPA-переходе заголовок меняется позже адреса — тогда запись обновится.
  let remembered = "";
  async function remember(id, title) {
    const name = title.querySelector("h1").textContent.trim();
    const key = `${id} ${name}`;
    if (!name || key === remembered || api.extension?.inIncognitoContext) return;
    remembered = key;
    const { recent } = await storage.get("recent");
    await storage.set({ recent: addRecent(recent, { id, kind: location.pathname.split("/")[1], title: name }) });
  }

  // Прозрачность, выбор оценок в меню и выданный доступ (background.js удаляет кеш) видны сразу, без обновления страницы.
  api.storage?.onChanged?.addListener((ch) => {
    const embed = document.getElementById(EMBED_ID);
    if (ch[FADE_KEY] && embed) applyFade(embed, ch[FADE_KEY].newValue);
    if (ch[HIDDEN_KEY]) setImdbOn(ch[HIDDEN_KEY].newValue);
    const cache = ratingsList && ch["ratings:" + ratingsList.dataset.id];
    if (!ratingsList || !(ch[HIDDEN_KEY] || (cache && !cache.newValue))) return;
    ratingsList.remove();
    ratingsList = null;
    sync();
  });

  function sync() {
    if (!document.querySelector(`#${EMBED_ID}.sj-theatre`)) document.getElementById(BACKDROP_ID)?.remove(); // блок в режиме кино убрали (другой фильм) — затемнение не должно остаться
    let box = document.getElementById(EMBED_ID);
    const id = filmId(location.href);
    if (!id) { box?.remove(); document.getElementById(RATINGS_ID)?.remove(); return; }
    if (!loadedOnFilm) { reloading ||= (location.reload(), true); return; } // shortcut: страница перезагружается при SPA-переходе на фильм; без неё не обойтись, CSP не снять у уже загруженного документа

    for (const stale of document.querySelectorAll("#" + RATINGS_ID)) if (stale.dataset.id !== id) stale.remove(); // оценки прошлого фильма не должны висеть, пока рисуется новый

    const title = findTitle();
    if (!title) return; // страница ещё рисуется: повторим на следующей мутации

    if (box && box.dataset.id !== id) { box.remove(); box = null; } // другой фильм (SPA)
    box ??= buildEmbed(id);
    if (box.nextElementSibling !== title) { title.before(box); box.refit?.(); } // перенос в DOM закрывает popover — поднимаем снова
    placeRatings(id, title);
    remember(id, title);
  }

  // Кинопоиск — SPA: React перерисовывает страницу и меняет адрес без перезагрузки.
  let queued = false;
  const schedule = () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => { queued = false; sync(); markLists(); });
  };
  new MutationObserver(schedule).observe(document.body, { childList: true, characterData: true, subtree: true });
  sync();
})();
