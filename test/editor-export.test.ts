/** Проверки размещения экспортов редактора и сохранности уже существующих файлов. */
import { link, lstat, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import sample from "../examples/matte-enamel/passport-and-briefs.json" with { type: "json" };
import { startEditorServer } from "../src/editor-service.js";

/** Открывает редактор с отдельными каталогами приложения и контрольных файлов. */
async function openEditor() {
  /** Корень теста не содержит пользовательских данных. */
  const root = await mkdtemp(join(tmpdir(), "ebb-editor-export-"));
  /** Только в этой папке серверу разрешено хранить экспорты. */
  const dataDirectory = join(root, "data");
  /** Сервер реального HTTP API на свободном порту. */
  const server = await startEditorServer({ dataDirectory, port: 0 });
  onTestFinished(
    /** Освобождает локальную базу перед удалением временного каталога. */
    async () => {
      await server.close();
      await rm(root, { force: true, recursive: true });
    },
  );
  /** Адрес текущей сессии редактора. */
  const origin = `http://127.0.0.1:${server.port}`;
  /** Токен страницы для защищённых вызовов API. */
  const token = (await (await fetch(origin)).text()).match(/const token = "([a-f0-9]+)"/u)?.[1];
  if (!token) throw new Error("Сервер не выдал токен редактора");
  /** Выполняет чтение либо отправляет JSON относительно корня API паспортов. */
  const call = (path: string, input?: unknown) => fetch(origin + "/api/styles/" + path, {
    headers: { origin, "x-ebb-token": token, "content-type": "application/json" },
    ...(input === undefined ? {} : { method: "POST", body: JSON.stringify(input) }),
  });
  return { root, exports: join(dataDirectory, "exports"), call };
}

it("отклоняет экспорт при разделителях и управляющих символах в ID, оставляя паспорт читаемым",
  /** Совместимые со схемой импорта идентификаторы могут не подходить для имени файла. */
  async () => {
    /** Сессия с пустым каталогом данных. */
    const { call, exports } = await openEditor();
    for (const styleId of ["внешний/стиль", "объект\\пример", "стиль\nкопия", "название\u007f"]) {
      /** Клиент URL-кодирует идентификатор целиком при открытии и экспорте. */
      const path = encodeURIComponent(styleId);
      expect((await call("import", { ...sample, styleId })).status).toBe(201);
      /** Снимок для проверки неизменности черновика после отказа. */
      const before = await call(path);
      expect(before.status).toBe(200);
      for (const format of ["json", "md"]) {
        expect((await call(path + "/export?revision=1&format=" + format)).status).toBe(400);
      }
      expect(await (await call(path)).json()).toEqual(await before.json());
    }
    await expect(lstat(exports)).rejects.toMatchObject({ code: "ENOENT" });
  },
);

it("повторяет обычный экспорт с прежними именами и не пишет по ссылкам на отдельные файлы",
  /** Проверяет оба формата, ссылки на существующий файл и отсутствие временных остатков. */
  async () => {
    /** Внешний файл расположен рядом с каталогом приложения. */
    const { root, exports, call } = await openEditor();
    /** Пунктуация и пробелы по-прежнему заменяются подчёркиванием. */
    const styleId = "Тёплый свет.v2-1";
    expect((await call("import", { ...sample, styleId })).status).toBe(201);
    /** Исходное содержимое не должно измениться через символическую или жёсткую ссылку. */
    const original = join(root, "original");
    await writeFile(original, "контроль");
    for (const format of ["json", "md"]) {
      /** Обычное имя файла, которое использовал предыдущий редактор. */
      const filename = "Тёплый_свет.v2-1-r1." + format;
      /** Ожидаемое размещение файла редактора. */
      const path = join(exports, filename);
      /** Адрес экспорта открытой редакции. */
      const endpoint = encodeURIComponent(styleId) + "/export?revision=1&format=" + format;
      expect((await call(endpoint)).status).toBe(200);
      await writeFile(path, "предыдущее содержимое");
      /** Ответ и содержимое на диске должны совпасть после замены обычного файла. */
      const repeated = await call(endpoint);
      expect(repeated.status).toBe(200);
      expect(await repeated.json()).toEqual({ filename, content: await readFile(path, "utf8") });
      expect(await readFile(path, "utf8")).toContain(styleId);
      await rm(path);
      if (format === "json") await symlink(original, path);
      else await link(original, path);
      expect((await call(endpoint)).status).toBe(400);
      expect(await readFile(original, "utf8")).toBe("контроль");
      expect(await readFile(path, "utf8")).toBe("контроль");
    }
    expect(await readdir(exports)).toHaveLength(2);
  },
);

it("отказывается от экспорта паспорта и манифеста задания через ссылку вместо каталога exports",
  /** Ни один файл не создаётся во внешней папке. */
  async () => {
    /** Каталог экспорта будет заменён до первого обращения к нему. */
    const { root, exports, call } = await openEditor();
    /** Пустой внешний каталог, доступный на запись в тесте. */
    const external = join(root, "external");
    await mkdir(external);
    await symlink(external, exports, "dir");
    expect((await call("import", sample)).status).toBe(201);
    expect((await call(sample.styleId + "/approve", { revision: 1, baseVersion: 1 })).status).toBe(200);
    expect((await call(sample.styleId + "/export?revision=1&format=json")).status).toBe(400);
    expect((await call(sample.styleId + "/jobs", { revision: 1, briefId: sample.briefs[0]!.id, mode: "agent" })).status).toBe(400);
    expect(await (await call(sample.styleId)).json()).toMatchObject({ jobs: [], executionAttempts: [] });
    expect(await readdir(external)).toEqual([]);
  },
);
