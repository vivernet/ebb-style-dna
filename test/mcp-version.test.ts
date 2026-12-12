/** Проверяет версию кандидата в ответе MCP и в заметках для образа macOS. */
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

/** Манифест поставляемого приложения служит источником имени и версии. */
const manifest = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));

it("MCP сообщает версию приложения независимо от каталога запуска",
  /** Запускает реальный CLI из чужого проекта и освобождает временную базу после ответа. */
  async () => {
    /** Изолированный рабочий каталог MCP-клиента со своим манифестом. */
    const cwd = await mkdtemp(join(tmpdir(), "ebb-mcp-version-"));
    try {
      await writeFile(join(cwd, "package.json"), JSON.stringify({ name: "test-client", version: "9.9.9" }));
      /** Абсолютный путь к точке входа сервера не зависит от рабочего каталога клиента. */
      const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
      /** Один запрос инициализации, за которым следует закрытие стандартного ввода. */
      const input = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }) + "\n";
      /** Одноразовая сессия сервера использует только синтетические данные. */
      const child = spawnSync(process.execPath, ["--import", import.meta.resolve("tsx"), cli, "mcp", "--data-dir", join(cwd, "data")], {
        cwd, input, encoding: "utf8", timeout: 10_000,
      });
      expect(child.status, child.error?.message ?? child.stderr).toBe(0);
      expect(JSON.parse(child.stdout)).toMatchObject({
        id: 1,
        result: { serverInfo: { name: manifest.name, version: manifest.version } },
      });
    } finally {
      await rm(cwd, { force: true, recursive: true });
    }
  },
);

it("заметки содержат номер пакета и имена соответствующих DMG и контрольной суммы",
  /** Сверяет источники до запуска сборки на целевом Mac. */
  async () => {
    expect(manifest.private).toBe(true);
    expect(manifest.version).toMatch(/^(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){2}$/u);
    /** Файл, который сборщик поместит в образ диска. */
    const notes = await readFile(new URL(`../docs/releases/${manifest.version}.md`, import.meta.url), "utf8");
    /** Ожидаемое имя установщика текущей версии для Apple Silicon. */
    const dmg = `Ebb-Style-DNA-${manifest.version}-macos-arm64.dmg`;
    expect(notes.split(/\r?\n/u, 1)[0]).toBe(`# Ebb Style DNA ${manifest.version}`);
    expect(notes).toContain(`\`${dmg}\``);
    expect(notes).toContain(`shasum -a 256 -c ${dmg}.sha256`);
  },
);
