/**
 * Собирает приложение и образ диска для Apple Silicon из проверенного манифеста.
 * @module package-macos
 * @throws При несовпадении версии, платформы, подписи или состава сборки.
 */
import sharp from "sharp";
import { execFileSync } from "node:child_process";
import { access, chmod, copyFile, cp, mkdir, mkdtemp, readFile, readdir, readlink, realpath, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { arch, platform } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

/** Корень checkout с package.json и lockfile. */
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
/** Каталог временного app bundle и готовых релизных файлов. */
const output = resolve(root, "release");
/** Манифест проекта с номером сборки и признаком запрета публикации в npm. */
const packageJson = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
/** Три десятичных компонента без ведущих нулей, суффиксов и разделителей пути. */
const version = packageJson.version;
if (typeof version !== "string" || !/^(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){2}$/u.test(version)) {
  throw new Error("Для сборки нужна числовая версия вида X.Y.Z в package.json");
}
if (packageJson.private !== true) throw new Error("Для сборки требуется private: true в package.json");
/** Заметки проверяются до очистки каталога предыдущей сборки. */
const releaseNotes = await readFile(join(root, "docs/releases", `${version}.md`), "utf8");
if (releaseNotes.split(/\r?\n/u, 1)[0] !== `# Ebb Style DNA ${version}`) {
  throw new Error(`Заголовок заметок не соответствует версии ${version}`);
}

/**
 * Запускает программу без shell-интерпретации и прерывает сборку при ошибке.
 * @param {string} command Имя программы.
 * @param {string[]} args Аргументы процесса.
 * @param {Object} options Дополнительные параметры execFileSync.
 * @returns {Buffer|string} Вывод процесса.
 * @throws При ненулевом коде команды.
 */
const run = (command, args, options = {}) => execFileSync(command, args, { cwd: root, stdio: "inherit", ...options });

/**
 * Переписывает абсолютные ссылки pnpm deploy на переносимые ссылки внутри runtime.
 * @param {string} directory Каталог runtime для рекурсивного обхода.
 * @returns {Promise<void>} Завершает обход без результата.
 * @throws Если ссылка выходит за staging-каталог или указывает на отсутствующий пакет.
 */
const relocateRuntimeSymlinks = async (directory) => {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    /** Путь текущего файла или каталога в обходе. */
    const path = join(directory, entry.name);
    if (entry.isSymbolicLink()) {
      /** Исходная цель ссылки, созданной pnpm. */
      const currentTarget = await readlink(path);
      /** Абсолютная цель ссылки независимо от её исходной формы. */
      const resolvedTarget = isAbsolute(currentTarget)
        ? resolve(currentTarget)
        : resolve(dirname(path), currentTarget);
      /** Путь цели относительно временной области deployment. */
      const targetFromStage = relative(runtimeStage, resolvedTarget);
      if (targetFromStage === ".." || targetFromStage.startsWith(`..${sep}`) || isAbsolute(targetFromStage)) {
        throw new Error(`Production dependency link escapes runtime staging: ${path} -> ${currentTarget}`);
      }
      /** Путь той же зависимости в окончательном runtime bundle. */
      const bundleTarget = resolve(runtime, targetFromStage);
      await access(bundleTarget);
      /** Относительная цель ссылки, переносимая вместе с bundle. */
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

/**
 * Проверяет, что каждая ссылка runtime разрешается внутри установленного bundle.
 * @param {string} directory Каталог runtime для рекурсивной проверки.
 * @returns {Promise<void>} Завершает проверку без результата.
 * @throws Если ссылка сломана или выходит за границы bundle.
 */
const verifyRuntimeSymlinks = async (directory) => {
  /** Канонический путь корня установленного runtime. */
  const runtimeRoot = await realpath(runtime);
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    /** Путь текущего элемента обхода. */
    const path = join(directory, entry.name);
    if (entry.isSymbolicLink()) {
      /** Каноническая цель проверяемой ссылки. */
      const target = await realpath(path);
      /** Путь цели относительно корня runtime; родительский переход означает выход наружу. */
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

/** Системный iconutil ожидает пару плотностей для каждого логического размера. */
const iconset = join(output, "AppIcon.iconset");
await mkdir(iconset);
for (const size of [16, 32, 128, 256, 512]) {
  for (const scale of [1, 2]) {
    /** Уменьшаем оригинал с одинаковым сглаживанием для всех экранов. */
    const name = `icon_${size}x${size}${scale === 2 ? "@2x" : ""}.png`;
    await sharp(join(root, "macos/AppIcon.svg")).resize(size * scale).png().toFile(join(iconset, name));
  }
}
run("iconutil", ["-c", "icns", iconset, "-o", join(resources, "AppIcon.icns")]);

run("swiftc", ["-O", "-parse-as-library", "-target", "arm64-apple-macosx26.5.2", join(root, "macos/AppLauncher.swift"), "-o", join(macos, "EbbStyleDNA"), "-framework", "AppKit", "-framework", "Security"]);
await chmod(join(macos, "EbbStyleDNA"), 0o755);
await copyFile(process.execPath, join(resources, "node"));
await chmod(join(resources, "node"), 0o755);
run("pnpm", ["--config.inject-workspace-packages=true", "--filter", ".", "deploy", "--prod", runtimeStage]);
// pnpm deploy создаёт абсолютные ссылки на staging-каталог. Копируем
// изолированный runtime и переписываем ссылки внутрь окончательного bundle.
await cp(runtimeStage, runtime, { recursive: true });
await relocateRuntimeSymlinks(runtime);
await verifyRuntimeSymlinks(runtime);
await rm(runtimeStage, { recursive: true, force: true });
// Blender-пилоты загружают эти обработчики при запуске. Копируем их отдельно,
// потому что allow-list пакета pnpm включает только каталог dist.
await mkdir(join(runtime, "scripts"), { recursive: true });
await cp(join(root, "scripts/blender"), join(runtime, "scripts/blender"), { recursive: true });
/** Подготовленный анализатором fixture, необходимый установленному редактору. */
const fixtureSource = join(root, "examples/plan-2/visual-observations.json");
await access(fixtureSource);
for (const script of ["build_static_pilot.py", "build_animated_pilot.py"]) {
  await access(join(runtime, "scripts/blender", script));
}
await Promise.all(["src", "test", "examples", "docs", "openspec", ".github"].map(
  /** Удаляет из bundle каталоги исходников и разработки. */
  (path) => rm(join(runtime, path), { recursive: true, force: true }),
));
/** Подпапка runtime с данными, которые синтетический анализатор открывает из module-relative пути. */
const fixtureDirectory = join(runtime, "examples/plan-2");
await mkdir(fixtureDirectory, { recursive: true });
await copyFile(fixtureSource, join(fixtureDirectory, "visual-observations.json"));
await access(join(fixtureDirectory, "visual-observations.json"));
/** Удаляет dev-only метаданные из автономного runtime manifest. */
const runtimeManifest = JSON.parse(await readFile(join(runtime, "package.json"), "utf8"));
if (runtimeManifest.version !== version) throw new Error("Версия пакета MCP расходится с версией приложения");
delete runtimeManifest.devDependencies;
delete runtimeManifest.devEngines;
delete runtimeManifest.scripts;
delete runtimeManifest.packageManager;
await writeFile(join(runtime, "package.json"), `${JSON.stringify(runtimeManifest, null, 2)}\n`, "utf8");

/**
 * Проверяет, что бинарный файл содержит только arm64 архитектуру.
 * @param {string} path Полный путь к исполняемому файлу.
 * @returns {void} Завершает проверку без результата.
 * @throws Если файл содержит другую или несколько архитектур.
 */
const verifyArchitecture = (path) => {
  /** Архитектуры, перечисленные утилитой lipo. */
  const architectures = execFileSync("lipo", ["-archs", path], { encoding: "utf8" }).trim().split(/\s+/u);
  if (architectures.length !== 1 || architectures[0] !== "arm64") throw new Error(`В пакет попал не arm64 бинарник: ${path}`);
};

/**
 * Сверяет версию приложения в Info.plist и минимальную macOS в plist и Mach-O.
 * @param {string} bundlePath Путь к app bundle.
 * @returns {void} Завершает проверку без результата.
 * @throws Если версия приложения или целевой системы расходится с условиями сборки.
 */
const verifyBundleMetadata = (bundlePath) => {
  /** Путь к метаданным bundle. */
  const plistPath = join(bundlePath, "Contents/Info.plist");
  /** Путь к исполняемому Swift launcher. */
  const launcherPath = join(bundlePath, "Contents/MacOS/EbbStyleDNA");
  for (const key of ["CFBundleShortVersionString", "CFBundleVersion"]) {
    /** Номер версии в конкретном поле уже собранного приложения. */
    const actual = execFileSync("/usr/libexec/PlistBuddy", ["-c", `Print :${key}`, plistPath], { encoding: "utf8" }).trim();
    if (actual !== version) throw new Error(`${key} должен быть ${version}, получено ${actual}`);
  }
  /** Проверяем ссылку в метаданных и читаемость ресурса также на смонтированном образе. */
  const icon = execFileSync("/usr/libexec/PlistBuddy", ["-c", "Print :CFBundleIconFile", plistPath], { encoding: "utf8" }).trim();
  if (icon !== "AppIcon.icns") throw new Error("В Info.plist отсутствует ссылка на иконку приложения");
  run("sips", ["-g", "pixelWidth", join(bundlePath, "Contents/Resources", icon)]);
  /** Минимальная версия системы, объявленная в plist. */
  const plistMinimum = execFileSync("/usr/libexec/PlistBuddy", ["-c", "Print :LSMinimumSystemVersion", plistPath], { encoding: "utf8" }).trim();
  if (plistMinimum !== "26.5.2") throw new Error(`LSMinimumSystemVersion должен быть 26.5.2, получено ${plistMinimum}`);
  /** Фактическая версия системы, требуемая бинарником launcher. */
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
    /** Ошибка отсутствия devDependency считается ожидаемой; остальные ошибки пробрасываются. */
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
<key>CFBundleIconFile</key><string>AppIcon.icns</string>
<key>CFBundleName</key><string>Ebb Style DNA</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>${version}</string>
<key>CFBundleVersion</key><string>${version}</string>
<key>LSMinimumSystemVersion</key><string>26.5.2</string>
<key>LSArchitecturePriority</key><array><string>arm64</string></array>
<key>NSHighResolutionCapable</key><true/>
</dict></plist>
`;
await writeFile(join(contents, "Info.plist"), plist, "utf8");
verifyBundleMetadata(app);
// Добавляем ad-hoc подпись всему bundle для проверки его целостности. Она не
// заменяет Developer ID и нотариализацию; Gatekeeper всё ещё требует разрешить app.
run("codesign", ["--force", "--deep", "--sign", "-", app]);
run("codesign", ["--verify", "--deep", "--strict", "--verbose=2", app]);
/** Изолированная база, которую self-test создаёт только внутри каталога сборки. */
const selfTestDataDirectory = join(output, "self-test-data");
await mkdir(selfTestDataDirectory, { recursive: true });
try {
  run(join(macos, "EbbStyleDNA"), ["--self-test"], {
    env: { ...process.env, EBB_STYLE_DNA_SELF_TEST_DATA_DIR: selfTestDataDirectory },
  });
} finally {
  await rm(selfTestDataDirectory, { recursive: true, force: true });
}

/** Временная структура корня образа диска. */
const dmgRoot = join(output, "dmg-root");
await mkdir(dmgRoot, { recursive: true });
await symlink("/Applications", join(dmgRoot, "Applications"));
/** Копия app bundle, которая попадёт в корень образа. */
const dmgApp = join(dmgRoot, "Ebb Style DNA.app");
await cp(app, dmgApp, { recursive: true, verbatimSymlinks: true });
// Повторно подписываем копию для DMG: копирование может изменить метаданные,
// покрытые подписью, даже если исходный bundle остаётся действительным.
run("codesign", ["--force", "--deep", "--sign", "-", dmgApp]);
run("codesign", ["--verify", "--deep", "--strict", "--verbose=2", dmgApp]);
await copyFile(join(root, "LICENSE"), join(dmgRoot, "LICENSE.txt"));
await writeFile(join(dmgRoot, "Release notes.md"), releaseNotes, "utf8");
/** Каталог лицензий и upstream notices, поставляемых рядом с установщиком. */
const notices = join(dmgRoot, "Third-party notices");
await mkdir(notices, { recursive: true });
await copyFile(join(root, "THIRD_PARTY_NOTICES.md"), join(notices, "Third-party notices.md"));
/** Находит arm64 libvips пакет внутри pnpm virtual store, где он установлен как транзитивная sharp dependency. */
const sharpLibvipsStoreEntry = (await readdir(join(runtime, "node_modules/.pnpm"))).find(
  /** Выбирает arm64 пакет libvips из виртуального store pnpm. */
  (entry) => entry.startsWith("@img+sharp-libvips-darwin-arm64@"),
);
if (!sharpLibvipsStoreEntry) throw new Error("Runtime package не содержит arm64 sharp-libvips dependency");
/** Полный путь к runtime-пакету arm64 libvips. */
const sharpLibvipsPackage = join(runtime, "node_modules/.pnpm", sharpLibvipsStoreEntry, "node_modules/@img/sharp-libvips-darwin-arm64");
await copyFile(join(sharpLibvipsPackage, "README.md"), join(notices, "sharp-libvips README.md"));
await copyFile(join(sharpLibvipsPackage, "versions.json"), join(notices, "sharp-libvips versions.json"));
await cp(join(root, "licenses"), join(notices, "licenses"), { recursive: true });
/** Консолидированная лицензия Node.js включает список и тексты лицензий поставляемых библиотек. */
const nodeDistribution = resolve(dirname(process.execPath), "..");
await copyFile(join(nodeDistribution, "LICENSE"), join(notices, "Node.js LICENSE"));
await writeFile(join(dmgRoot, "Установка.txt"), [
  `Ebb Style DNA ${version} — Apple Silicon. Поддержка с macOS 26.7.3. Технический минимум запуска — 26.5.2.`,
  "Перетащите приложение в Applications и откройте его.",
  "Сборка не подписана Developer ID и не нотарифицирована.",
  "При блокировке Gatekeeper откройте System Settings → Privacy & Security и подтвердите Open Anyway для этого приложения.",
  "Первый запуск создаёт каталог ~/Library/Application Support/Ebb Style DNA; сервер доступен только на этом Mac.",
  "OpenAI API key хранится в macOS Keychain. Использование OPENAI_API_KEY из окружения требует отдельного согласия в приложении.",
].join("\n") + "\n", "utf8");
/** Стабильное имя самостоятельной Apple Silicon поставки. */
const dmgName = `Ebb-Style-DNA-${version}-macos-arm64.dmg`;
/** Полный путь к образу установки. */
const dmgPath = join(output, dmgName);
run("hdiutil", ["create", "-volname", "Ebb Style DNA", "-srcfolder", dmgRoot, "-ov", "-format", "UDZO", dmgPath]);
run("hdiutil", ["verify", dmgPath]);
/** Временная точка монтирования собранного DMG для проверки содержимого. */
const verifyMount = join(output, "dmg-verify");
await mkdir(verifyMount, { recursive: true });
run("hdiutil", ["attach", "-readonly", "-nobrowse", "-mountpoint", verifyMount, dmgPath]);
try {
  /** Копия приложения, смонтированная непосредственно из итогового DMG. */
  const mountedApp = join(verifyMount, "Ebb Style DNA.app");
  run("codesign", ["--verify", "--deep", "--strict", "--verbose=2", mountedApp]);
  verifyBundleMetadata(mountedApp);
  verifyArchitecture(join(mountedApp, "Contents/Resources/node"));
  verifyArchitecture(join(mountedApp, "Contents/MacOS/EbbStyleDNA"));
  /** Проверка копии с образа без установки поверх приложения пользователя. */
  const isolated = await mkdtemp("/private/tmp/ebb-package-");
  /** Путь вне checkout исключает зависимости из дерева разработчика. */
  const copied = join(isolated, "Ebb Style DNA.app");
  try {
    run("ditto", [mountedApp, copied]);
    run("codesign", ["--verify", "--deep", "--strict", copied]);
    verifyBundleMetadata(copied);
    /** Свежая база только для проверки изолированного launcher. */
    const testData = join(isolated, "launcher-data");
    /** Среда без дополнительных путей загрузки Node и ключа провайдера. */
    const testEnv = { ...process.env, HOME: isolated, TMPDIR: isolated };
    delete testEnv.NODE_PATH;
    delete testEnv.NODE_OPTIONS;
    delete testEnv.OPENAI_API_KEY;
    await mkdir(testData);
    run(join(copied, "Contents/MacOS/EbbStyleDNA"), ["--self-test"], {
      cwd: isolated, env: { ...testEnv, EBB_STYLE_DNA_SELF_TEST_DATA_DIR: testData }, timeout: 45000,
    });
    /** Запускаем приложение с его собственными зависимостями и Node. */
    const bundled = join(copied, "Contents/Resources");
    await copyFile(join(root, "scripts/check-studio-runtime.mjs"), join(isolated, "check-studio-runtime.mjs"));
    run(join(bundled, "node"), ["check-studio-runtime.mjs", join(bundled, "runtime"), version], {
      cwd: isolated, env: testEnv, timeout: 90000,
    });
  } finally {
    await rm(isolated, { recursive: true, force: true });
  }
} finally {
  run("hdiutil", ["detach", verifyMount]);
}
await rm(dmgRoot, { recursive: true, force: true });
await rm(verifyMount, { recursive: true, force: true });
/** SHA-256 строка с именем файла для переносимой проверки после загрузки. */
const checksum = execFileSync("shasum", ["-a", "256", dmgName], { cwd: output, encoding: "utf8" });
await writeFile(`${dmgPath}.sha256`, checksum, "utf8");
run("shasum", ["-a", "256", "-c", `${dmgName}.sha256`], { cwd: output });
process.stdout.write(`Созданы ${dmgPath} и SHA-256 checksum.\n`);
