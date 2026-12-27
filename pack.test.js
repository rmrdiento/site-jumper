const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { FILES } = require("./pack.js");
const manifest = require("./manifest.json");

test("в архив попадает всё, что требует manifest.json, и ничего лишнего", () => {
  const needed = new Set([
    manifest.background.service_worker, ...manifest.background.scripts,
    ...manifest.content_scripts.flatMap((c) => c.js),
    ...manifest.declarative_net_request.rule_resources.map((r) => r.path),
    ...Object.values(manifest.icons), ...Object.values(manifest.action?.default_icon ?? {}),
    manifest.action.default_popup,
    ...[...fs.readFileSync(__dirname + "/" + manifest.action.default_popup, "utf8").matchAll(/<script src="([^"]+)"/g)].map((m) => m[1]),
    "manifest.json",
  ]);
  for (const f of needed) assert.ok(FILES.includes(f), `${f} нет в FILES`);
  for (const f of FILES) {
    assert.ok(fs.existsSync(__dirname + "/" + f), `${f} не существует`);
    assert.ok(!/test|package|node_modules/.test(f), `${f} — не файл расширения`);
  }
});
