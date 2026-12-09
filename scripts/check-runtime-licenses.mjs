import { execFileSync } from "node:child_process";
import { access, readFile, realpath } from "node:fs/promises";

/** Читает полное дерево установленных production зависимостей через pinned pnpm. */
const listProductionPackages = () => JSON.parse(execFileSync("pnpm", ["list", "--prod", "--depth", "Infinity", "--json"], { encoding: "utf8" }))[0];

/** Возвращает список установленных runtime пакетов с идентификаторами лицензий. */
const collectLicenses = async (tree) => {
  const packages = new Map();
  const visit = async (dependencies = {}) => {
    for (const [name, entry] of Object.entries(dependencies)) {
      if (!entry.path) continue;
      try { await access(entry.path); } catch (error) {
        if (error instanceof Error && "code" in error && error.code === "ENOENT") continue;
        throw error;
      }
      const actualPath = await realpath(entry.path);
      if (packages.has(actualPath)) continue;
      const metadata = JSON.parse(await readFile(`${actualPath}/package.json`, "utf8"));
      const license = typeof metadata.license === "string"
        ? metadata.license
        : metadata.license?.type ?? metadata.licenses?.map((item) => item.type).join(" OR ");
      if (!license) throw new Error(`У production package ${name}@${entry.version} отсутствует license field`);
      packages.set(actualPath, { name: metadata.name ?? name, version: metadata.version ?? entry.version, license });
      await visit(entry.dependencies);
    }
  };
  await visit(tree?.dependencies);
  return [...packages.values()].sort((left, right) => left.name.localeCompare(right.name));
};

/** Проверяет обязательные arm64 платформенные пакеты sharp и выводит весь manifest лицензий. */
const main = async () => {
  const tree = listProductionPackages();
  const packages = await collectLicenses(tree);
  const required = ["sharp", "three", "zod", ...(process.platform === "darwin" && process.arch === "arm64" ? ["@img/sharp-darwin-arm64", "@img/sharp-libvips-darwin-arm64"] : [])];
  const present = new Set(packages.map((item) => item.name));
  const missing = required.filter((name) => !present.has(name));
  if (missing.length) throw new Error(`Production runtime package отсутствует: ${missing.join(", ")}`);
  process.stdout.write(`${packages.map((item) => `${item.name}@${item.version}\t${item.license}`).join("\n")}\nTOTAL ${packages.length}\n`);
};

await main();
