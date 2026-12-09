import { execFileSync } from "node:child_process";
import { access, chmod, copyFile, cp, mkdir, readFile, readdir, readlink, realpath, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { arch, platform } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

/** Корень checkout с package.json и lockfile. */
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
/** Каталог временного app bundle и готовых релизных файлов. */
const output = resolve(root, "release");
/** Версия, закреплённая в package.json для текущего релиза. */
const packageJson = JSON.parse(await readFile(join(root, "package.json"), "utf8"));

/** Запускает программу без shell-интерпретации и прерывает сборку при ошибке. @param {string} command Команда. @param {string[]} args Аргументы процесса. @param {object} options Параметры запуска. @returns {Buffer|string} Вывод процесса. @throws При ненулевом коде команды. */
const run = (command, args, options = {}) => execFileSync(command, args, { cwd: root, stdio: "inherit", ...options });

/** Rewrites pnpm deploy's absolute staging links to portable links inside the runtime. @param {string} directory Runtime directory. @returns {Promise<void>} Completed traversal. @throws If a dependency link escapes the staged runtime or targets a missing package. */
const relocateRuntimeSymlinks = async (directory) => {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isSymbolicLink()) {
      const currentTarget = await readlink(path);
      const resolvedTarget = isAbsolute(currentTarget)
        ? resolve(currentTarget)
        : resolve(dirname(path), currentTarget);
      const targetFromStage = relative(runtimeStage, resolvedTarget);
      if (targetFromStage === ".." || targetFromStage.startsWith(`..${sep}`) || isAbsolute(targetFromStage)) {
        throw new Error(`Production dependency link escapes runtime staging: ${path} -> ${currentTarget}`);
      }
      const bundleTarget = resolve(runtime, targetFromStage);
      await access(bundleTarget);
      const portableTarget = relative(dirname(path), bundleTarget);
      if (currentTarget !== portableTarget) {
        await unlink(path);
        await symlink(portableTarget, path);
      }
    } else if (entry.isDirectory()) {
      await relocateRuntimeSymlinks(path);
    }
  }
};

/** Verifies that every runtime symlink resolves inside the packaged runtime. @param {string} directory Runtime directory. @returns {Promise<void>} Completed traversal. @throws If any link is broken or escapes the bundle. */
const verifyRuntimeSymlinks = async (directory) => {
  const runtimeRoot = await realpath(runtime);
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isSymbolicLink()) {
      const target = await realpath(path);
      const targetFromRuntime = relative(runtimeRoot, target);
      if (targetFromRuntime === ".." || targetFromRuntime.startsWith(`..${sep}`) || isAbsolute(targetFromRuntime)) {
        throw new Error(`Production dependency link escapes app bundle: ${path}`);
      }
    } else if (entry.isDirectory()) {
      await verifyRuntimeSymlinks(path);
    }
  }
};

if (platform() !== "darwin" || arch() !== "arm64") throw new Error("Сборка релиза разрешена только на Apple Silicon с macOS");
if (packageJson.version !== "0.9.0" || packageJson.private !== true) throw new Error("Сборка требует версии 0.9.0 и private: true, чтобы запретить npm-публикацию");
run("pnpm", ["check:runtime-licenses"]);
await rm(output, { recursive: true, force: true });
/** Путь к bundle внутри каталога релизных файлов. */
const app = join(output, "Ebb Style DNA.app");
/** Стандартный каталог метаданных macOS-приложения. */
const contents = join(app, "Contents");
/** Ресурсы, включённые в app bundle. */
const resources = join(contents, "Resources");
/** Исполняемые файлы bundle. */
const macos = join(contents, "MacOS");
/** Изолированный Node runtime с production зависимостями. */
const runtime = join(resources, "runtime");
/** Временный результат pnpm deploy до копирования production dependencies в bundle. */
const runtimeStage = join(output, "runtime-stage");
await Promise.all([mkdir(resources, { recursive: true }), mkdir(macos, { recursive: true })]);

run("swiftc", ["-O", "-parse-as-library", "-target", "arm64-apple-macosx26.5.2", join(root, "macos/AppLauncher.swift"), "-o", join(macos, "EbbStyleDNA"), "-framework", "AppKit", "-framework", "Security"]);
await chmod(join(macos, "EbbStyleDNA"), 0o755);
await copyFile(process.execPath, join(resources, "node"));
await chmod(join(resources, "node"), 0o755);
run("pnpm", ["--config.inject-workspace-packages=true", "--filter", ".", "deploy", "--prod", runtimeStage]);
// pnpm deploy creates absolute symlinks into its staging directory. Copy its
// isolated layout, then rebase those links into the final runtime bundle.
await cp(runtimeStage, runtime, { recursive: true });
await relocateRuntimeSymlinks(runtime);
await verifyRuntimeSymlinks(runtime);
await rm(runtimeStage, { recursive: true, force: true });
// The standalone Blender pilots load these helper scripts at runtime; copy
// them separately because pnpm's package file allow-list contains only dist.
await mkdir(join(runtime, "scripts"), { recursive: true });
await cp(join(root, "scripts/blender"), join(runtime, "scripts/blender"), { recursive: true });
for (const script of ["build_static_pilot.py", "build_animated_pilot.py"]) {
  await access(join(runtime, "scripts/blender", script));
}
await Promise.all(["src", "test", "examples", "docs", "openspec", ".github"].map((path) => rm(join(runtime, path), { recursive: true, force: true })));
/** Удаляет dev-only метаданные из автономного runtime manifest. */
const runtimeManifest = JSON.parse(await readFile(join(runtime, "package.json"), "utf8"));
delete runtimeManifest.devDependencies;
delete runtimeManifest.devEngines;
delete runtimeManifest.scripts;
delete runtimeManifest.packageManager;
await writeFile(join(runtime, "package.json"), `${JSON.stringify(runtimeManifest, null, 2)}\n`, "utf8");

/** Проверяет, что бинарный файл содержит только arm64 архитектуру. @param {string} path Полный путь к исполняемому файлу. @returns {void} Выход при несоответствии архитектуры. @throws Если файл не arm64. */
const verifyArchitecture = (path) => {
  const architectures = execFileSync("lipo", ["-archs", path], { encoding: "utf8" }).trim().split(/\s+/u);
  if (architectures.length !== 1 || architectures[0] !== "arm64") throw new Error(`В пакет попал не arm64 бинарник: ${path}`);
};

/** Проверяет минимальную систему в Info.plist и фактическую версию Mach-O launcher. @param {string} bundlePath Путь к app bundle. @returns {void} Ничего не возвращает при совпадении deployment target и Info.plist. @throws Если plist или бинарник допускает неподдерживаемую версию macOS. */
const verifyMinimumSystem = (bundlePath) => {
  const plistPath = join(bundlePath, "Contents/Info.plist");
  const launcherPath = join(bundlePath, "Contents/MacOS/EbbStyleDNA");
  const plistMinimum = execFileSync("/usr/libexec/PlistBuddy", ["-c", "Print :LSMinimumSystemVersion", plistPath], { encoding: "utf8" }).trim();
  if (plistMinimum !== "26.5.2") throw new Error(`LSMinimumSystemVersion должен быть 26.5.2, получено ${plistMinimum}`);
  const buildInfo = execFileSync("xcrun", ["vtool", "-show-build", launcherPath], { encoding: "utf8" });
  if (!/\bminos\s+26\.5\.2\b/u.test(buildInfo)) throw new Error("Swift launcher должен иметь macOS deployment target 26.5.2");
};

verifyArchitecture(join(resources, "node"));
verifyArchitecture(join(macos, "EbbStyleDNA"));
if (!(await readFile(join(runtime, "dist/cli.js"))).length) throw new Error("Пакет runtime не содержит CLI build output");
for (const packageName of ["vitest", "typescript", "tsx", "@fission-ai/openspec"]) {
  try {
    await access(join(runtime, "node_modules", packageName));
    throw new Error(`DevDependency ${packageName} попал в runtime package`);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code !== "ENOENT") throw error;
    if (error instanceof Error && error.message.startsWith("DevDependency ")) throw error;
  }
}
run(join(resources, "node"), ["-e", 'import sharp from "sharp"; if (process.arch !== "arm64") process.exit(2); await sharp({create:{width:1,height:1,channels:3,background:"#000"}}).png().toBuffer();'], { cwd: runtime });

/** Метаданные CFBundle с минимальной системой и версией приложения. */
const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>EbbStyleDNA</string>
<key>CFBundleIdentifier</key><string>com.vivernet.ebb-style-dna</string>
<key>CFBundleName</key><string>Ebb Style DNA</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>${packageJson.version}</string>
<key>CFBundleVersion</key><string>${packageJson.version}</string>
<key>LSMinimumSystemVersion</key><string>26.5.2</string>
<key>LSArchitecturePriority</key><array><string>arm64</string></array>
<key>NSHighResolutionCapable</key><true/>
</dict></plist>
`;
await writeFile(join(contents, "Info.plist"), plist, "utf8");
verifyMinimumSystem(app);
// Seal the complete app bundle with an ad-hoc signature. It makes no Developer
// ID or notarization claim; macOS still requires a per-app Gatekeeper approval.
run("codesign", ["--force", "--deep", "--sign", "-", app]);
run("codesign", ["--verify", "--deep", "--strict", "--verbose=2", app]);
run(join(macos, "EbbStyleDNA"), ["--self-test"]);

/** Временная структура корня образа диска. */
const dmgRoot = join(output, "dmg-root");
await mkdir(dmgRoot, { recursive: true });
await symlink("/Applications", join(dmgRoot, "Applications"));
const dmgApp = join(dmgRoot, "Ebb Style DNA.app");
await cp(app, dmgApp, { recursive: true, verbatimSymlinks: true });
// Re-seal the final copied bundle: copying can alter resource metadata that is
// covered by the app signature, even when the source bundle remains valid.
run("codesign", ["--force", "--deep", "--sign", "-", dmgApp]);
run("codesign", ["--verify", "--deep", "--strict", "--verbose=2", dmgApp]);
await copyFile(join(root, "LICENSE"), join(dmgRoot, "LICENSE.txt"));
await copyFile(join(root, "docs/releases/0.9.0.md"), join(dmgRoot, "Release notes.md"));
/** Каталог лицензий и upstream notices, поставляемых рядом с установщиком. */
const notices = join(dmgRoot, "Third-party notices");
await mkdir(notices, { recursive: true });
await copyFile(join(root, "THIRD_PARTY_NOTICES.md"), join(notices, "Third-party notices.md"));
/** Находит arm64 libvips пакет внутри pnpm virtual store, где он установлен как транзитивная sharp dependency. */
const sharpLibvipsStoreEntry = (await readdir(join(runtime, "node_modules/.pnpm"))).find(
  (entry) => entry.startsWith("@img+sharp-libvips-darwin-arm64@"),
);
if (!sharpLibvipsStoreEntry) throw new Error("Runtime package не содержит arm64 sharp-libvips dependency");
const sharpLibvipsPackage = join(runtime, "node_modules/.pnpm", sharpLibvipsStoreEntry, "node_modules/@img/sharp-libvips-darwin-arm64");
await copyFile(join(sharpLibvipsPackage, "README.md"), join(notices, "sharp-libvips README.md"));
await copyFile(join(sharpLibvipsPackage, "versions.json"), join(notices, "sharp-libvips versions.json"));
await cp(join(root, "licenses"), join(notices, "licenses"), { recursive: true });
/** Консолидированная лицензия Node.js включает список и тексты лицензий поставляемых библиотек. */
const nodeDistribution = resolve(dirname(process.execPath), "..");
await copyFile(join(nodeDistribution, "LICENSE"), join(notices, "Node.js LICENSE"));
await writeFile(join(dmgRoot, "Установка.txt"), [
  "Ebb Style DNA 0.9.0 — macOS 26.5.2+ для Apple Silicon.",
  "Перетащите приложение в Applications и откройте его.",
  "Сборка не подписана Developer ID и не нотарифицирована.",
  "При блокировке Gatekeeper откройте System Settings → Privacy & Security и подтвердите Open Anyway для этого приложения.",
  "Первый запуск создаёт каталог ~/Library/Application Support/Ebb Style DNA; сервер доступен только на этом Mac.",
  "OpenAI API key хранится в macOS Keychain. Использование OPENAI_API_KEY из окружения требует отдельного согласия в приложении.",
].join("\n") + "\n", "utf8");
/** Стабильное имя самостоятельной Apple Silicon поставки. */
const dmgName = `Ebb-Style-DNA-${packageJson.version}-macos-arm64.dmg`;
/** Полный путь к образу установки. */
const dmgPath = join(output, dmgName);
run("hdiutil", ["create", "-volname", "Ebb Style DNA", "-srcfolder", dmgRoot, "-ov", "-format", "UDZO", dmgPath]);
const verifyMount = join(output, "dmg-verify");
await mkdir(verifyMount, { recursive: true });
run("hdiutil", ["attach", "-readonly", "-nobrowse", "-mountpoint", verifyMount, dmgPath]);
try {
  const mountedApp = join(verifyMount, "Ebb Style DNA.app");
  run("codesign", ["--verify", "--deep", "--strict", "--verbose=2", mountedApp]);
  verifyMinimumSystem(mountedApp);
  verifyArchitecture(join(mountedApp, "Contents/Resources/node"));
  verifyArchitecture(join(mountedApp, "Contents/MacOS/EbbStyleDNA"));
} finally {
  run("hdiutil", ["detach", verifyMount]);
}
await rm(dmgRoot, { recursive: true, force: true });
await rm(verifyMount, { recursive: true, force: true });
/** SHA-256 строка с именем файла для переносимой проверки после загрузки. */
const checksum = execFileSync("shasum", ["-a", "256", dmgName], { cwd: output, encoding: "utf8" });
await writeFile(`${dmgPath}.sha256`, checksum, "utf8");
process.stdout.write(`Созданы ${dmgPath} и SHA-256 checksum.\n`);
