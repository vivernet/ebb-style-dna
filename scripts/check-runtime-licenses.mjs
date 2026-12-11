import { execFileSync } from "node:child_process";
import { access, readFile, realpath } from "node:fs/promises";

/** Читает полное дерево установленных production зависимостей через pinned pnpm. */
const listProductionPackages = () => JSON.parse(execFileSync("pnpm", ["list", "--prod", "--depth", "Infinity", "--json"], { encoding: "utf8" }))[0];

/** Возвращает список установленных runtime пакетов с идентификаторами лицензий. */
const collectLicenses = async (tree) => {
  /** Сопоставляет канонический путь пакета с найденной лицензией. */
  const packages = new Map();
  /** Рекурсивно обходит runtime-зависимости дерева pnpm и собирает лицензии. */
  const visit = async (dependencies = {}) => {
    for (const [name, entry] of Object.entries(dependencies)) {
      if (!entry.path) continue;
      try { await access(entry.path); } catch (error) {
        if (error instanceof Error && "code" in error && error.code === "ENOENT") continue;
        throw error;
      }
      /** Канонический путь к фактически установленному пакету. */
      const actualPath = await realpath(entry.path);
      if (packages.has(actualPath)) continue;
      /** Метаданные опубликованного package.json. */
      const metadata = JSON.parse(await readFile(`${actualPath}/package.json`, "utf8"));
      /** SPDX или исходная строка лицензии из метаданных. */
      const license = typeof metadata.license === "string"
        ? metadata.license
        : metadata.license?.type ?? metadata.licenses?.map(
          /** Возвращает тип очередной лицензии из массива метаданных. */
          (item) => item.type,
        ).join(" OR ");
      if (!license) throw new Error(`У production package ${name}@${entry.version} отсутствует license field`);
      packages.set(actualPath, { name: metadata.name ?? name, version: metadata.version ?? entry.version, license });
      await visit(entry.dependencies);
    }
  };
  await visit(tree?.dependencies);
  return [...packages.values()].sort(
    /** Сортирует перечень по имени пакета для стабильного release manifest. */
    (left, right) => left.name.localeCompare(right.name),
  );
};

/** Проверяет обязательные arm64 платформенные пакеты sharp и выводит весь manifest лицензий. */
const main = async () => {
  /** Полное production dependency дерево, полученное от pnpm. */
  const tree = listProductionPackages();
  /** Уникальные production packages и сведения об их лицензиях. */
  const packages = await collectLicenses(tree);
  /** Обязательные runtime packages и arm64 бинарные зависимости целевого Mac. */
  const required = ["sharp", "three", "zod", ...(process.platform === "darwin" && process.arch === "arm64" ? ["@img/sharp-darwin-arm64", "@img/sharp-libvips-darwin-arm64"] : [])];
  /** Имена пакетов, фактически найденных в production runtime. */
  const present = new Set(packages.map(
    /** Извлекает имя установленного пакета для сравнения с обязательным списком. */
    (item) => item.name,
  ));
  /** Обязательные пакеты, отсутствующие в runtime manifest. */
  const missing = required.filter(
    /** Оставляет имя пакета, которого нет в установленном дереве. */
    (name) => !present.has(name),
  );
  if (missing.length) throw new Error(`Production runtime package отсутствует: ${missing.join(", ")}`);
  process.stdout.write(`${packages.map(
    /** Форматирует одну строку инвентаризации для release build log. */
    (item) => `${item.name}@${item.version}\t${item.license}`,
  ).join("\n")}\nTOTAL ${packages.length}\n`);
};

await main();
