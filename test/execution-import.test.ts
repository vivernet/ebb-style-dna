/** Регрессии локального импорта ответов агента на уровне HTTP, SQLite и файлов. */
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import sharp from "sharp";
import { expect, it, onTestFinished } from "vitest";
import sample from "../examples/matte-enamel/passport-and-briefs.json" with { type: "json" };
import { startEditorServer } from "../src/editor-service.js";
import { EditorStore } from "../src/editor-store.js";
import { canonicalJson, createExecutionManifest, enqueueExecution, importExecutionResponse, sha256 } from "../src/execution.js";

/** Создаёт каталог тестовой базы и удаляет его после завершения сценария. */
const temporaryDirectory = async (): Promise<string> => {
  /** Уникальный каталог для одной проверки. */
  const directory = await mkdtemp(join(tmpdir(), "ebb-import-"));
  onTestFinished(
    /** Удаляет только созданные в этом сценарии данные. */
    () => rm(directory, { recursive: true, force: true }),
  );
  return directory;
};

/**
 * Создаёт задание и запускает его от имени внешнего агента.
 * @param store Локальная база сценария.
 * @returns Валидный ответ с двумя синтетическими изображениями.
 */
const prepareResponse = async (store: EditorStore) => {
  /** Стиль с уникальным ID для независимых попыток. */
  const styleId = randomUUID();
  /** Начальная редакция с единственным непрозрачным PNG-профилем. */
  const draft = store.createStyle(styleId, {
    ...sample, styleId, briefs: [{ ...sample.briefs[0], profile: { format: "PNG", width: 8, height: 8, background: "opaque" } }],
  });
  /** Утверждённая редакция, к которой привязана попытка. */
  const approved = store.approveRevision(styleId, draft.revision, draft.version);
  /** Задание на создание двух файлов одного профиля. */
  const job = store.createJob(styleId, approved.revision, approved.passport.briefs[0]!.id);
  /** Вход попытки, фиксирующий размер тестовых PNG. */
  const manifest = createExecutionManifest({
    jobId: job.id, styleId: job.styleId, revision: job.revision, passportVersion: approved.version,
    operation: "generation", prompt: job.content, briefId: job.briefId, inputs: [],
    expected: { format: "image/png", width: 8, height: 8, alpha: false },
  });
  await enqueueExecution(store, manifest, "agent");
  expect(store.claimAgentAttempt(manifest.attemptId)).toBe(true);
  /** Одинаковые байты упрощают проверку совпадающих файлов нескольких импортов. */
  const png = await sharp({ create: { width: 8, height: 8, channels: 4, background: "#123456" } }).png().toBuffer();
  /** Проверяемые поля общего изображения без имени файла. */
  const asset = { dataBase64: png.toString("base64"), sha256: sha256(png), mimeType: "image/png" };
  return {
    attemptId: manifest.attemptId, jobId: job.id, manifestSha256: sha256(canonicalJson(manifest)),
    provider: "fixture:import", completedAt: new Date().toISOString(),
    assets: [{ ...asset, filename: "first.png" }, { ...asset, filename: "second.png" }],
  };
};

it("отклоняет HTTP-ответ другой попытки до изменения базы и файлов",
  /** Адрес А и валидный ответ Б не должны изменить ни одну попытку. */
  async () => {
    /** База со стилями и заданиями для двух разных попыток. */
    const dataDirectory = await temporaryDirectory();
    /** Подготовка данных заканчивается до запуска HTTP-сервера. */
    const store = new EditorStore(dataDirectory);
    /** Попытка из адреса запроса и попытка из тела. */
    const [first, second] = await Promise.all([prepareResponse(store), prepareResponse(store)]).finally(
      /** Передаёт базу локальному редактору. */
      () => store.close(),
    );
    /** Редактор привязан к свободному loopback-порту. */
    const server = await startEditorServer({ dataDirectory, port: 0 });
    try {
      /** Адрес текущей сессии редактора. */
      const origin = `http://127.0.0.1:${server.port}`;
      /** Токен защищённых запросов из стартовой страницы. */
      const token = (await (await fetch(origin)).text()).match(/const token = "([a-f0-9]+)";/u)?.[1];
      if (!token) throw new Error("Редактор не выдал токен сессии");
      /** Заголовки для чтения и приёма ответов в одной сессии. */
      const headers = { origin, "x-ebb-token": token, "content-type": "application/json" };
      /** Посылает ответ второй попытки на указанный адрес. */
      const send = (id: string) => fetch(`${origin}/api/executions/${id}/import`, {
        method: "POST", headers, body: JSON.stringify(second),
      });
      /** Снимок попытки уже после восстановления очереди при запуске сервера. */
      const readAttempt = async (id: string) => {
        /** Полное состояние, включая время обновления и возможный результат. */
        const current = await fetch(`${origin}/api/executions/${id}`, { headers });
        expect(current.status).toBe(200);
        return current.json();
      };
      /** Обе попытки должны остаться в исходном состоянии. */
      const before = await Promise.all([readAttempt(first.attemptId), readAttempt(second.attemptId)]);
      /** Перепутанный адрес должен быть причиной отказа. */
      const mismatch = await send(first.attemptId);
      expect(mismatch.status).toBe(400);
      expect(await mismatch.json()).toMatchObject({ error: expect.stringContaining("ID попытки") });
      expect(await Promise.all([readAttempt(first.attemptId), readAttempt(second.attemptId)])).toEqual(before);
      for (const { attemptId } of [first, second]) {
        await expect(readdir(join(dataDirectory, "results", attemptId))).rejects.toMatchObject({ code: "ENOENT" });
      }
      /** После исправления адреса результат принимается и остаётся доступен при повторе. */
      const imported = await send(second.attemptId);
      expect(imported.status).toBe(200);
      /** Повторный запрос возвращает тот же снимок, включая время фиксации. */
      const repeated = await send(second.attemptId);
      expect(repeated.status).toBe(200);
      expect(await repeated.json()).toEqual(await imported.json());
    } finally {
      await server.close();
    }
  },
);

it("откатывает первый файл при конфликте второго и принимает исправленный ответ без перезапуска",
  /** Проверяет, что прежний чужой файл не заменяется и не удаляется. */
  async () => {
    /** Локальный каталог и его открытая база. */
    const dataDirectory = await temporaryDirectory();
    /** Хранилище попытки. */
    const store = new EditorStore(dataDirectory);
    try {
      /** Ответ с двумя результатами. */
      const response = await prepareResponse(store);
      /** Подготовленный каталог с занятым вторым именем. */
      const directory = join(dataDirectory, "results", response.attemptId);
      await mkdir(directory, { recursive: true });
      await writeFile(join(directory, "second.png"), "чужие байты");
      await expect(importExecutionResponse(store, dataDirectory, response)).rejects.toThrow("другой файл");
      expect(await readdir(directory)).toEqual(["second.png"]);
      expect(store.getExecutionAttempt(response.attemptId)?.status).toBe("running");
      response.assets[1]!.filename = "other.png";
      expect((await importExecutionResponse(store, dataDirectory, response)).status).toBe("succeeded");
      expect(await readFile(join(directory, "second.png"), "utf8")).toBe("чужие байты");
    } finally {
      store.close();
    }
  },
);

it("возвращает прежний набор файлов при отказе SQLite и допускает повтор",
  /** Реальная ошибка записи в БД должна удалить только новый файл. */
  async () => {
    /** Изолированный каталог проверки фиксации. */
    const dataDirectory = await temporaryDirectory();
    /** Сервисное соединение с базой. */
    const store = new EditorStore(dataDirectory);
    /** Второе соединение управляет временным условием отказа. */
    const db = new DatabaseSync(join(dataDirectory, "editor.sqlite"));
    try {
      /** Один файл уже существует с корректными байтами. */
      const response = await prepareResponse(store);
      /** Каталог текущей попытки. */
      const directory = join(dataDirectory, "results", response.attemptId);
      await mkdir(directory, { recursive: true });
      await writeFile(join(directory, "first.png"), Buffer.from(response.assets[0]!.dataBase64, "base64"));
      db.exec(`CREATE TRIGGER reject_result BEFORE UPDATE OF result_json ON execution_attempts
        BEGIN SELECT RAISE(ABORT, 'сбой фиксации'); END`);
      await expect(importExecutionResponse(store, dataDirectory, response)).rejects.toThrow("сбой фиксации");
      expect(await readdir(directory)).toEqual(["first.png"]);
      expect(store.getExecutionAttempt(response.attemptId)?.status).toBe("running");
      db.exec("DROP TRIGGER reject_result");
      expect((await importExecutionResponse(store, dataDirectory, response)).status).toBe("succeeded");
    } finally {
      db.close();
      store.close();
    }
  },
);

it("при параллельном импорте сохраняет один результат с файлами и возвращает его при повторе",
  /** Разные ответы имеют общий первый файл, поэтому запоздавший откат мог бы повредить победителя. */
  async () => {
    /** Временный каталог проверки конкурентных запросов. */
    const dataDirectory = await temporaryDirectory();
    /** Одна база и одна попытка на три запроса. */
    const store = new EditorStore(dataDirectory);
    try {
      /** Полный ответ занимает первое место в очереди. */
      const response = await prepareResponse(store);
      /** Отличающийся ответ претендует на тот же файл. */
      const different = { ...response, assets: response.assets.slice(0, 1) };
      /** Одновременная отправка оригинала, его копии и конфликтующего варианта. */
      const [accepted, repeated] = await Promise.all([
        importExecutionResponse(store, dataDirectory, response),
        importExecutionResponse(store, dataDirectory, response),
        expect(importExecutionResponse(store, dataDirectory, different)).rejects.toThrow("уже принят другой ответ"),
      ]);
      expect(accepted.status).toBe("succeeded");
      expect(repeated).toEqual(accepted);
      expect(store.getExecutionAttempt(response.attemptId)).toEqual(accepted);
      for (const asset of response.assets) {
        expect(sha256(await readFile(join(dataDirectory, "results", response.attemptId, asset.filename)))).toBe(asset.sha256);
      }
    } finally {
      store.close();
    }
  },
);
