/**
 * Проверяет сценарий двух паспортов в изолированной копии поставки.
 * Запускается её собственным Node с путём к runtime и ожидаемой версией.
 * @module check-studio-runtime
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

/** Абсолютный путь к runtime внутри копии приложения. */
const runtime = resolve(process.argv[2]);
/** Ожидаемая версия из проверенного package.json исходной сборки. */
const version = process.argv[3];
/** Поставляемый CLI для резервирования и проверки MCP. */
const cli = join(runtime, "dist/cli.js");
/** Загружаем нативную зависимость именно из проверяемой поставки. */
const sharp = createRequire(cli)("sharp");
/** Единственный временный каталог для тестовых данных и блокировок. */
const root = await mkdtemp(join(tmpdir(), "ebb-studio-test-"));
/** Рабочую папку восстанавливаем перед очисткой. */
const original = process.cwd();

/**
 * Открывает базу на свободном порту и закрывает до следующего этапа.
 * @param {string} folder Имя подкаталога данных в тестовой папке.
 * @param {Function} scenario Действия через HTTP только на локальном сервере.
 * @returns {Promise<unknown>} Результат проверки сценария.
 */
async function session(folder, scenario) {
  /** Только код из runtime приложения. */
  const { startEditorServer } = await import(pathToFileURL(join(runtime, "dist/editor-service.js")));
  /** Реальный сервер со своим хранилищем и ключом сессии. */
  const server = await startEditorServer({ port: 0, dataDirectory: join(root, folder) });
  try {
    /** Адрес текущего процесса. */
    const origin = "http://127.0.0.1:" + server.port;
    /** Проверяем актуальную страницу студии без внешних запросов. */
    const html = await (await fetch(origin)).text();
    assert.match(html, /Добавить скриншоты/u);
    /** Токен действует до закрытия сервера. */
    const token = html.match(/const token = "([a-f0-9]+)";/u)?.[1];
    assert.ok(token);
    return await scenario(/** Отправляет запрос только в локальный API текущей сессии. */ async (path, body) => {
      /** Ошибочный ответ должен остановить сборку. */
      const response = await fetch(origin + path, {
        method: body ? "POST" : "GET",
        headers: { origin, "x-ebb-token": token, "content-type": "application/json" },
        body: JSON.stringify(body),
        redirect: "error",
        signal: AbortSignal.timeout(10000),
      });
      assert.ok(response.ok, path + " HTTP " + response.status);
      return response.json();
    });
  } finally {
    await server.close();
  }
}

/** Проверяет независимые игры и выбор объекта без генерации в сети. */
async function checkStudio(api) {
  /** Только синтетические байты двух разных PNG. */
  const references = [];
  for (const background of ["#263c4e", "#253a4d"]) {
    /** Тестовый кадр без внешнего источника. */
    const png = await sharp({ create: { width: 8, height: 6, channels: 3, background } }).png().toBuffer();
    references.push({ dataBase64: png.toString("base64") });
  }
  /** Сравнение без записи в библиотеку и без внешнего разрешения. */
  const preview = await api("/api/studio/inspect", { origin: "private-fixture", usageTerms: "local", consent: true, references });
  assert.equal(preview.external, false);
  assert.deepEqual((await api("/api/library")).styles, []);
  /** Общий эталон. */
  const base = await api("/api/studio/base", { id: preview.id, title: "Эталон", approve: true, visual: false });
  /** Два независимых проекта на одной основе. */
  const games = [];
  for (const title of ["Почта", "Острова"]) {
    /** Игра наследует все утверждённые общие правила. */
    const game = await api("/api/studio/game", {
      styleId: base.styleId, revision: 1, title, world: "Лес " + title, mood: "cozy", accent: "#ffee88", approve: true,
    });
    games.push(game.styleId);
  }
  /** Проверяем, что два разных задания используют только свой объект. */
  let revision = 1;
  for (const [category, subject] of [["ui", "Компас"], ["environment", "Заповедник"]]) {
    /** Новая утверждённая редакция второй игры. */
    const list = await api("/api/studio/images", { styleId: games[1], revision, category, objects: [subject], approve: true });
    revision++;
    assert.equal(list.revision, revision);
    /** Создаём только локальный пакет внешнего исполнителя. */
    const { manifest } = await api("/api/styles/" + games[1] + "/jobs", { revision, briefId: list.first, mode: "agent", operation: "generation" });
    assert.ok(manifest.prompt.includes(subject) && manifest.prompt.includes("Лес Острова"));
    assert.deepEqual(manifest.inputs, []);
    assert.doesNotMatch(manifest.prompt, /private-fixture/u);
    if (revision === 3) assert.doesNotMatch(manifest.prompt, /Компас/u);
  }
  assert.deepEqual((await api("/api/styles/" + games[0])).revisions[0].passport.briefs, []);
  /** Храним снимок до перезапуска. */
  const path = "/api/styles/" + games[1];
  /** Сравниваем версии и задания при повторных открытиях. */
  const { revisions, jobs } = await api(path);
  assert.equal(revisions[0].studio.parent, base.styleId);
  assert.equal(revisions[0].status, "approved");
  assert.equal(jobs.length, 2);
  return { path, revisions, jobs };
}

try {
  process.chdir(root);
  process.env.HOME = root;
  process.env.NODE_ENV = "test";
  process.env.EBB_STYLE_DNA_TEST_GUARD_HOME = root;
  delete process.env.OPENAI_API_KEY;
  /** Подтверждённое состояние до перезапуска. */
  const saved = await session("data", checkStudio);
  /** Сверяет историю и экспорт после открытия исходной базы или копии. */
  const reopen = async (api) => {
    /** Содержимое открытой библиотеки. */
    const detail = await api(saved.path);
    assert.deepEqual(detail.revisions, saved.revisions);
    assert.deepEqual(detail.jobs, saved.jobs);
    /** Экспортируем только переносимый паспорт. */
    const { content } = await api(saved.path + "/export?revision=3&format=json");
    assert.deepEqual(JSON.parse(content), saved.revisions[0].passport);
    assert.doesNotMatch(content, /private-fixture/u);
    return content;
  };
  /** Контрольная строка для побайтной сверки. */
  const exported = await session("data", reopen);
  for (const args of [["create", "data", "backup"], ["restore", "backup", "restored"]]) {
    execFileSync(process.execPath, [cli, "backup", ...args], { timeout: 15000 });
  }
  assert.equal(await session("restored", reopen), exported);
  /** Версия MCP считывается из комплекта приложения. */
  const output = execFileSync(process.execPath, [cli, "mcp", "--data-dir", "restored"], {
    input: JSON.stringify({ jsonrpc: "2.0", method: "initialize", params: {}, id: 1 }) + "\n",
    encoding: "utf8", timeout: 15000,
  });
  assert.equal(JSON.parse(output).result.serverInfo.version, version);
  console.log("STUDIO-DMG OK", version, process.platform, process.arch, "экспорт SHA-256", createHash("sha256").update(exported).digest("hex"));
} finally {
  process.chdir(original);
  await rm(root, { recursive: true, force: true });
}
