/** Проверки локального разбора изображений через защищённые маршруты редактора. */
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import sharp from "sharp";
import { expect, it, onTestFinished, vi } from "vitest";
import { startEditorServer } from "../src/editor-service.js";
import { EditorStore, type EditorRevision } from "../src/editor-store.js";
import { sha256 } from "../src/execution.js";
import { validateAnalysisRecord } from "../src/operations.js";
import { importReferenceManifest } from "../src/reference-catalog.js";
import type { analyzeScreenshots } from "../src/reference-study.js";

/** Клиент теста обращается только к порту локального редактора даже при блокировке fetch в самом приложении. */
const localFetch = globalThis.fetch;

/** Формирует временный каталог для SQLite и исходного каталога референсов CLI. */
async function createDirectory() {
  /** Изолированный каталог конкретного сценария. */
  const directory = await mkdtemp(join(tmpdir(), "ebb-study-http-"));
  onTestFinished(
    /** Удаляет только данные, созданные этим тестом. */
    () => rm(directory, { recursive: true, force: true }),
  );
  return directory;
}

/**
 * Открывает редактор и получает токен текущей сессии из его страницы.
 * @param dataDirectory Новый или ранее созданный каталог приложения.
 * @returns Сервер и клиент для HTTP-вызовов на его локальном порту.
 */
async function connect(dataDirectory: string) {
  /** Новый порт и новый токен при каждом старте. */
  const server = await startEditorServer({ dataDirectory, port: 0 });
  /** Адрес текущего сервера в пределах loopback. */
  const origin = `http://127.0.0.1:${server.port}`;
  /** Токен страницы, обязательный для обоих маршрутов исследования. */
  const token = (await (await localFetch(origin)).text()).match(/const token = "([a-f0-9]+)"/u)?.[1];
  if (!token) {
    await server.close();
    throw new Error("Сервер не выдал токен редактора");
  }
  /** Читает данные или отправляет JSON вместе с указанным токеном сессии. */
  const call = (path: string, input?: unknown, session = token) => localFetch(origin + path, {
    headers: { origin, "x-ebb-token": session, "content-type": "application/json" },
    ...(input === undefined ? {} : { method: "POST", body: typeof input === "string" ? input : JSON.stringify(input) }),
  });
  return { server, call };
}

/** Создаёт два разных синтетических кадра с близкими цветами и разными предметами. */
async function makeStudy() {
  /** Формирует PNG в памяти, чтобы в запрос не попали имена файлов и пути. */
  const image = async (background: string) => (await sharp({
    create: { width: 8, height: 6, channels: 3, background },
  }).png().toBuffer()).toString("base64");
  return {
    category: "symbol", origin: "Синтетическая сцена 041", usageTerms: "Только локальная проверка 041", consent: true,
    references: [
      { subject: "Бронзовый кувшин", dataBase64: await image("#ac6020") },
      { subject: "Глиняная чаша", dataBase64: await image("#ac6021") },
    ],
  };
}

/** Поля, которые пользователь вводит при создании стиля после просмотра измерений. */
const choices = {
  styleId: "amber", title: "Янтарь", subject: "Настольная лампа",
  customRules: ["Сделай блик узким и изогнутым."], selectedRuleIds: [],
};

it("проверяет доступ и согласие на каждом этапе, при отказе не записывает стиль или изображения",
  /** Изменения в библиотеке недопустимы даже при прямом вызове создания без предварительного разбора. */
  async () => {
    /** Пустой каталог для проверки отсутствия новых файлов. */
    const directory = await createDirectory();
    /** Авторизованный клиент для испытания маршрутов редактора. */
    const { server, call } = await connect(directory);
    try {
      /** Оба маршрута получают одинаковые исходные изображения. */
      const study = await makeStudy();
      /** Начальный список файлов включает SQLite и служебную блокировку. */
      const before = (await readdir(directory, { recursive: true })).sort();
      for (const path of ["/api/reference-study", "/api/reference-study/create"]) {
        /** Полный набор допустимых полей конкретного запроса. */
        const body = path.endsWith("/create") ? { ...study, ...choices } : study;
        expect((await call(path, body, "invalid")).status).toBe(403);
        expect((await call(path, { ...body, consent: false })).status).toBe(400);
        expect((await call(path, { ...body, references: [study.references[0], study.references[0]] })).status).toBe(400);
      }
      /** Валидный JSON, дополненный пробелами до одного байта сверх лимита. */
      const json = JSON.stringify(study);
      expect((await call("/api/reference-study", json + " ".repeat(32 * 1024 * 1024 + 1 - Buffer.byteLength(json)))).status).toBe(400);
      expect((await call("/api/reference-study/create", { ...study, ...choices, selectedRuleIds: ["unknown"] })).status).toBe(400);
      expect(await (await call("/api/library")).json()).toMatchObject({ styles: [] });
      expect((await readdir(directory, { recursive: true })).sort()).toEqual(before);
    } finally { await server.close(); }
  },
);

it("сохраняет выбранные правила и основания отдельно от экспорта и задания, не меняет каталог CLI",
  /** Проводит обычный путь пользователя до создания задания после перезапуска. */
  async () => {
    /** Изолированные данные приложения с ранее зарегистрированными референсами. */
    const directory = await createDirectory();
    /** Отдельный набор проекта нужен для проверки независимости двух сценариев анализа. */
    const catalog = await importReferenceManifest(resolve("examples/plan-2/manifest.json"), directory);
    /** Файл, который должен остаться побайтно неизменным. */
    const catalogPath = join(directory, ".ebb-style-dna", "reference-catalog.json");
    /** Содержимое исходного каталога после штатной регистрации. */
    const original = await readFile(catalogPath);
    /** В установленном приложении CLI и локальный редактор читают каталог из общей рабочей папки. */
    const cwd = vi.spyOn(process, "cwd").mockReturnValue(directory);
    onTestFinished(/** Возвращает исходную папку процесса тестов. */ () => { cwd.mockRestore(); });
    /** Любые сетевые вызовы приложения при локальном анализе запрещены. */
    const external = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("Внешняя отправка запрещена"));
    onTestFinished(/** Возвращает стандартный fetch другим сценариям. */ () => { external.mockRestore(); });
    /** Набор для разбора без импорта файлов через CLI. */
    const study = await makeStudy();
    /** Первая сессия используется для сравнения и создания черновика. */
    const { server, call } = await connect(directory);
    /** Сохранённая публичная версия нужна для сверки после перезапуска. */
    let revision: EditorRevision;
    try {
      /** Подтверждает наличие исходного набора в реальном HTTP API библиотеки. */
      const before = await (await call("/api/library")).json();
      expect(before).toMatchObject({ styles: [], catalogs: [{ id: catalog.catalogId }] });
      /** Отдельных файлов с исходными изображениями не должно появиться даже при успешной записи. */
      const files = (await readdir(directory, { recursive: true })).sort();
      /** Снимок измерений и предложений до выбора правил. */
      const previewResponse = await call("/api/reference-study", study);
      expect(previewResponse.status).toBe(200);
      /** Проверяемый ответ содержит только рассчитанные значения. */
      const result = await previewResponse.json() as Awaited<ReturnType<typeof analyzeScreenshots>>;
      expect(Object.keys(result)).toEqual(["preview"]);
      expect(result.preview.images).toHaveLength(2);
      expect(result.preview.images[0]).toMatchObject({ width: 8, height: 6 });
      expect(JSON.stringify(result)).not.toContain(study.origin);
      expect(JSON.stringify(result)).not.toContain("dataBase64");
      expect(await (await call("/api/library")).json()).toEqual(before);
      /** Пользователь выбирает только одно из нескольких подтверждённых наблюдений. */
      const selected = result.preview.suggestions.find(
        /** Подходит любая повторяющаяся характеристика двух предметов. */
        (item) => item.status === "established",
      );
      if (!selected) throw new Error("Повторяющийся признак не найден");
      /** При создании исходные кадры повторно проверяются вместе с выбранным правилом. */
      const input = { ...study, ...choices, selectedRuleIds: [selected.id] };
      /** Результат явного создания паспорта. */
      const created = await call("/api/reference-study/create", input);
      expect(created.status).toBe(201);
      ({ revision } = await created.json() as {
        /** Черновик с очищенной для браузера записью оснований. */
        revision: EditorRevision;
      });
      expect(revision.status).toBe("draft");
      expect(revision.passport.rules).toHaveLength(2);
      expect(revision.passport.rules).toEqual(expect.arrayContaining([
        expect.objectContaining({ text: selected.text }), expect.objectContaining({ text: choices.customRules[0] }),
      ]));
      expect(revision.passport.briefs).toMatchObject([{ subject: choices.subject, category: study.category }]);
      expect(JSON.stringify(revision)).not.toContain(study.usageTerms);
      expect(JSON.stringify(revision)).not.toContain(study.origin);
      for (const reference of study.references) expect(JSON.stringify(revision)).not.toContain(reference.subject);
      expect(revision.analysis).toMatchObject({ observations: expect.arrayContaining([expect.objectContaining({ method: expect.any(String) })]) });
      /** Повторный ID не меняет существующее содержимое. */
      const conflict = await call("/api/reference-study/create", { ...input, subject: "Новый предмет" });
      expect(conflict.status).toBe(400);
      expect(await conflict.json()).toMatchObject({ error: expect.stringContaining("уже существует") });
      expect((await readdir(directory, { recursive: true })).sort()).toEqual(files);
    } finally { await server.close(); }

    /** Локальные основания проверяются до нового открытия редактора, когда база свободна. */
    const store = new EditorStore(directory);
    try {
      /** Приватная запись содержит происхождение и условия, без байтов скриншотов. */
      const analysis = store.getRevision(choices.styleId, revision.revision)?.analysis;
      expect(validateAnalysisRecord(analysis, revision.passport)).toEqual([]);
      expect(JSON.stringify(analysis)).not.toContain("dataBase64");
      for (const reference of study.references) {
        expect(JSON.stringify(analysis)).not.toContain(reference.dataBase64);
        expect(analysis).toMatchObject({ references: expect.arrayContaining([expect.objectContaining({
          subject: reference.subject, origin: study.origin, usageTerms: study.usageTerms,
          sha256: sha256(Buffer.from(reference.dataBase64, "base64")),
        })]) });
      }
    } finally { store.close(); }

    /** Вторая сессия читает существующий черновик с новым токеном. */
    const restarted = await connect(directory);
    try {
      /** Адрес стиля из результата импорта. */
      const path = "/api/styles/" + choices.styleId;
      expect(await (await restarted.call(path)).json()).toMatchObject({ revisions: [revision] });
      /** Сформированный экспорт должен совпадать с чистым паспортом. */
      const exported = await (await restarted.call(path + "/export?revision=1&format=json")).json() as {
        /** Строка JSON для передачи исполнителю. */
        content: string;
      };
      expect(JSON.parse(exported.content)).toEqual(revision.passport);
      expect((await restarted.call(path + "/approve", { revision: revision.revision, baseVersion: revision.version })).status).toBe(200);
      /** Генерация внешним агентом должна передавать только переносимые правила и новый объект. */
      const job = await restarted.call(path + "/jobs", {
        revision: revision.revision, briefId: revision.passport.briefs[0]!.id, operation: "generation", mode: "agent",
      });
      expect(job.status).toBe(201);
      /** Проверка всех отправляемых полей задания и экспорта. */
      const text = exported.content + await job.text();
      for (const reference of study.references) {
        for (const privateValue of [reference.subject, study.origin, study.usageTerms, reference.dataBase64, sha256(Buffer.from(reference.dataBase64, "base64"))]) {
          expect(text).not.toContain(privateValue);
        }
      }
      expect(await readFile(catalogPath)).toEqual(original);
      expect(external).not.toHaveBeenCalled();
    } finally { await restarted.server.close(); }
  },
);
