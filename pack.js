// Собирает site-jumper-<версия>.zip только из файлов самого расширения (без тестов, package.json и node_modules).
// Новый файл расширения добавьте в FILES: pack.test.js проверяет, что всё из manifest.json сюда попало.
const path = require("node:path");
const fs = require("node:fs");
const { spawnSync } = require("node:child_process");

const FILES = ["manifest.json", "background.js", "content.js", "rules.js", "rules.json", "popup.html", "popup.js", "icons/16.png", "icons/48.png", "icons/128.png"];
module.exports = { FILES };

if (require.main === module) {
  const { version } = require("./manifest.json");
  const out = `site-jumper-${version}.zip`;
  fs.rmSync(path.join(__dirname, out), { force: true }); // zip дописывает в старый архив, а не пересоздаёт
  // shortcut: на Windows системный tar.exe (bsdtar) умеет zip; на других ОС нужен установленный zip.
  const [cmd, args] = process.platform === "win32"
    ? [path.join(process.env.SystemRoot, "System32", "tar.exe"), ["-a", "-cf", out, ...FILES]]
    : ["zip", ["-q", out, ...FILES]];
  const r = spawnSync(cmd, args, { cwd: __dirname, stdio: "inherit" });
  if (r.status !== 0) { console.error("Не удалось собрать архив:", r.error?.message ?? "код " + r.status); process.exit(1); }
  console.log("Готово:", out);
}
