/**
 * Проверяет, что mise и совместимые файлы проекта закрепляют одинаковые версии Node.js и pnpm.
 * @module check-toolchain
 * @throws Ошибки чтения файлов или некорректный JSON завершают процесс с сообщением Node.js.
 */

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Абсолютный путь к корню репозитория, вычисленный от расположения этого скрипта. @type {string} */
const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** Текст конфигурации mise, из которой читается единственная разрешённая секция инструментов. @type {string} */
const miseConfiguration = readFileSync(resolve(projectRoot, "mise.toml"), "utf8");

/** JSON-манифест проекта с ограничениями Node.js и закреплённым package manager. @type {Record<string, unknown>} */
const packageManifest = JSON.parse(readFileSync(resolve(projectRoot, "package.json"), "utf8"));

/** Версия Node.js для совместимых инструментов, взятая из `.node-version`. @type {string} */
const nodeVersionFile = readFileSync(resolve(projectRoot, ".node-version"), "utf8").trim();

/** Строки конфигурации mise, обрабатываемые без выполнения TOML-шаблонов. @type {string[]} */
const configurationLines = miseConfiguration.split(/\r?\n/);

/** Значения версии только для разрешённых декларативных инструментов. @type {Record<string, string>} */
const toolVersions = Object.create(null);

/** Ошибки синтаксиса и рассогласования, показанные вместе в конце проверки. @type {string[]} */
const errors = [];

/** Показывает, что текущие строки находятся внутри секции `[tools]`. @type {boolean} */
let inToolsSection = false;

/** Читает строки, сохраняя отклонение любых секций и директив вне `[tools]`. @type {number} */
for (let lineIndex = 0; lineIndex < configurationLines.length; lineIndex += 1) {
  /** Текущая строка TOML. @type {string} */
  const line = configurationLines[lineIndex];
  /** Название секции, если текущая строка объявляет секцию TOML. @type {RegExpExecArray | null} */
  const sectionMatch = /^\s*\[([A-Za-z0-9_.-]+)\]\s*(?:#.*)?$/.exec(line);

  if (sectionMatch) {
    /** Имя секции, проверяемой по разрешённому профилю конфигурации. @type {string} */
    const sectionName = sectionMatch[1];
    inToolsSection = sectionName === "tools";
    if (!inToolsSection) {
      errors.push(`mise.toml: секция [${sectionName}] запрещена; разрешена только [tools]`);
    }
    continue;
  }

  /** Строка без отступов, используемая для распознавания пустых строк и комментариев. @type {string} */
  const trimmedLine = line.trim();
  if (!trimmedLine || trimmedLine.startsWith("#")) {
    continue;
  }

  if (!inToolsSection) {
    errors.push(`mise.toml, строка ${lineIndex + 1}: вне [tools] допустимы только комментарии и пустые строки`);
    continue;
  }

  /** Имя и версия декларативного инструмента из текущей строки. @type {RegExpExecArray | null} */
  const toolMatch = /^\s*(?:"([A-Za-z0-9_:-]+)"|([A-Za-z0-9_-]+))\s*=\s*["']([^"']+)["']\s*(?:#.*)?$/.exec(line);
  if (!toolMatch) {
    errors.push(`mise.toml, строка ${lineIndex + 1}: ожидалось имя инструмента и строковая версия`);
    continue;
  }

  /** Короткое имя инструмента mise. @type {string} */
  const toolName = toolMatch[1] ?? toolMatch[2];
  /** Точная версия инструмента, заданная в TOML. @type {string} */
  const toolVersion = toolMatch[3];
  /** Каноническое имя инструмента проекта для сравнения с package.json. @type {string} */
  const contractToolName = toolName === "npm:pnpm" ? "pnpm" : toolName;
  if (toolName !== "node" && toolName !== "npm:pnpm") {
    errors.push(`mise.toml, строка ${lineIndex + 1}: инструмент ${toolName} не входит в контракт проекта`);
  } else if (toolVersions[contractToolName]) {
    errors.push(`mise.toml: инструмент ${contractToolName} объявлен более одного раза`);
  } else {
    toolVersions[contractToolName] = toolVersion;
  }
}

if (!toolVersions.node) {
  errors.push("mise.toml: отсутствует версия node в секции [tools]");
}
if (!toolVersions.pnpm) {
  errors.push("mise.toml: отсутствует версия pnpm в секции [tools]");
}

/** Значение `engines.node` из манифеста либо undefined при ошибке структуры. @type {string | undefined} */
const engineNodeVersion =
  typeof packageManifest.engines === "object" && packageManifest.engines !== null
    ? packageManifest.engines.node
    : undefined;

/** Значение `packageManager` из манифеста либо undefined при ошибке структуры. @type {string | undefined} */
const packageManager =
  typeof packageManifest.packageManager === "string" ? packageManifest.packageManager : undefined;

/** Числовая версия pnpm после удаления имени менеджера и возможного digest-поля. @type {string | undefined} */
const packageManagerVersion = /^pnpm@([^+\s]+)(?:\+\S+)?$/.exec(packageManager ?? "")?.[1];

if (typeof engineNodeVersion !== "string") {
  errors.push("package.json: engines.node должен содержать точную версию Node.js");
} else if (toolVersions.node !== engineNodeVersion) {
  errors.push(`Node.js расходится: mise.toml=${toolVersions.node ?? "<нет>"}, package.json=${engineNodeVersion}`);
}

if (toolVersions.node !== nodeVersionFile) {
  errors.push(`Node.js расходится: mise.toml=${toolVersions.node ?? "<нет>"}, .node-version=${nodeVersionFile}`);
}

if (!packageManagerVersion) {
  errors.push("package.json: packageManager должен иметь вид pnpm@<точная версия>");
} else if (toolVersions.pnpm !== packageManagerVersion) {
  errors.push(`pnpm расходится: mise.toml=${toolVersions.pnpm ?? "<нет>"}, package.json=${packageManagerVersion}`);
}

if (errors.length > 0) {
  process.stderr.write(`${errors.map((error) => `- ${error}`).join("\n")}\n`);
  process.exitCode = 1;
} else {
  process.stdout.write("Версии mise.toml, .node-version и package.json согласованы.\n");
}
