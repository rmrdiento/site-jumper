// Меню по клику на значок расширения: доступ к сайтам, недавние фильмы, настройки. Всё хранится в storage.local.
(async () => {
  const api = globalThis.browser ?? chrome;
  const $ = (id) => document.getElementById(id);
  const origins = api.runtime.getManifest().host_permissions;

  const showAccess = async () => { $("access").hidden = await api.permissions.contains({ origins }); };
  // request() — первым делом в обработчике клика, до любого await: иначе Firefox не засчитает клик. Кеш оценок чистит background.js (окно меню может закрыться).
  $("grant").addEventListener("click", () => { api.permissions.request({ origins }).then(showAccess, (err) => console.error("[Site Jumper]", err)); });
  showAccess();

  const s = await api.storage.local.get(["recent", "autoload", "playerSize", "hiddenRatings", "fade"]);

  const showRecent = (list) => {
    $("clear").hidden = !list.length;
    $("recent").replaceChildren(...list.map(({ id, kind, title }) => {
      const a = document.createElement("a");
      a.href = `https://www.kinopoisk.ru/${kind}/${id}/`;
      a.target = "_blank";
      a.textContent = a.title = title;
      const li = document.createElement("li");
      li.append(a);
      return li;
    }));
    if (!list.length) $("recent").textContent = "Пока пусто";
  };
  showRecent(s.recent ?? []);
  $("clear").addEventListener("click", async () => { await api.storage.local.remove("recent"); showRecent([]); });

  $("autoload").checked = !!s.autoload;
  $("autoload").addEventListener("change", (e) => api.storage.local.set({ autoload: e.target.checked }));

  const size = s.playerSize ?? DEFAULT_SIZE;
  const current = SIZE_PRESETS.findIndex(([, p]) => p.w === size.w && p.h === size.h);
  SIZE_PRESETS.forEach(([name], i) => $("size").add(new Option(name, i)));
  if (current < 0) $("size").add(new Option("свой", -1));
  $("size").value = current;
  $("size").addEventListener("change", (e) => { if (e.target.value >= 0) api.storage.local.set({ playerSize: SIZE_PRESETS[e.target.value][1] }); });

  $("fade").value = s.fade ?? 1;
  $("fade").addEventListener("change", (e) => api.storage.local.set({ fade: Number(e.target.value) }));

  for (const name of RATING_NAMES) {
    const box = document.createElement("input");
    box.type = "checkbox";
    box.value = name;
    box.checked = !(s.hiddenRatings ?? []).includes(name);
    const label = document.createElement("label");
    label.append(box, { RT: "Rotten Tomatoes (RT)", IMDb: "IMDb — и в подборках с поиском" }[name] ?? name);
    $("ratings").append(label);
  }
  $("ratings").addEventListener("change", () => api.storage.local.set({
    hiddenRatings: [...$("ratings").querySelectorAll("input:not(:checked)")].map((b) => b.value),
  }));

  $("ask").addEventListener("click", async (e) => {
    await api.storage.local.remove(["skipConfirm", "skipConfirmMirror"]);
    e.target.textContent = "Готово: спросим снова";
  });
})();
