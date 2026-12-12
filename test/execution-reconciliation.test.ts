/** Проверки повторной сверки по локальной базе и синтетическим ответам провайдера. */
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { afterEach, expect, it, vi } from "vitest";
import sample from "../examples/matte-enamel/passport-and-briefs.json" with { type: "json" };
import { EditorStore, type ExecutionAttempt } from "../src/editor-store.js";
import { createExecutionManifest, enqueueExecution, recoverInterruptedExecutions, sha256 } from "../src/execution.js";
import { reconcileOpenAiAttempt } from "../src/openai-adapter.js";

/** Временные каталоги тестовых баз и файлов принятых результатов. */
const directories: string[] = [];

afterEach(/** Возвращает исходный fetch и освобождает временные каталоги после закрытия SQLite. */ async () => {
  vi.unstubAllGlobals();
  for (const directory of directories.splice(0)) await rm(directory, { recursive: true, force: true });
});

/**
 * Создаёт задание с непрозрачным PNG и попыткой, ожидающей запуска.
 * @returns Временный каталог, открытую базу и снимок созданной попытки.
 */
async function createAttempt() {
  /** Отдельный каталог позволяет проверить восстановление с очисткой файлов при старте. */
  const directory = await mkdtemp(join(tmpdir(), "ebb-reconciliation-"));
  directories.push(directory);
  /** База до имитации перезапуска редактора. */
  const store = new EditorStore(directory);
  /** Черновик с небольшим синтетическим растром для быстрой проверки байтов. */
  const draft = store.createStyle(sample.styleId, {
    ...sample, briefs: [{ ...sample.briefs[0], profile: { format: "PNG", width: 8, height: 8, background: "opaque" } }],
  });
  /** Зафиксированная редакция, по которой разрешено создать задание. */
  const approved = store.approveRevision(draft.styleId, draft.revision, draft.version);
  /** Задание единственного брифа тестового паспорта. */
  const job = store.createJob(approved.styleId, approved.revision, approved.passport.briefs[0]!.id);
  /** Манифест без исходных изображений и обращений к внешнему каталогу. */
  const manifest = createExecutionManifest({
    jobId: job.id, styleId: approved.styleId, revision: approved.revision, passportVersion: approved.version,
    operation: "generation", briefId: job.briefId, prompt: job.content, inputs: [],
    expected: { format: "image/png", width: 8, height: 8, alpha: false },
  });
  /** Исходное состояние очереди, сохранённое до смены статуса. */
  const attempt = await enqueueExecution(store, manifest, "openai");
  return { directory, store, attempt };
}

it("проверяет актуальный статус и внешний ID до обращения к провайдеру",
  /** Подменяет старый снимок и проверяет отказ по данным SQLite. */
  async () => {
    /** Реальная база и попытка до начала запроса. */
    const { directory, store, attempt } = await createAttempt();
    /** Сетевой вызов недопустим даже при передаче устаревшего снимка с ID. */
    const provider = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", provider);
    try {
      /** Снимок вызывающей стороны не определяет, можно ли сверять эту попытку. */
      const stale = { ...attempt, status: "needs-reconciliation" as const, providerResponseId: "resp_stale" };
      expect(store.claimOpenAiAttempt(attempt.attemptId)).toBe(true);
      store.updateExecutionAttempt(attempt.attemptId, "needs-reconciliation");
      await expect(reconcileOpenAiAttempt(store, directory, stale, "fixture")).rejects.toThrow("нет внешнего ID");
      store.updateExecutionAttempt(attempt.attemptId, "failed", { providerResponseId: "resp_failed" });
      await expect(reconcileOpenAiAttempt(store, directory, stale, "fixture")).rejects.toThrow("сверки");
      expect(provider).not.toHaveBeenCalled();
    } finally { store.close(); }
  },
);

it.each(["повреждённый JSON", "невалидный PNG", "иной ответ"])(
  "сохраняет принятый PNG после перезапуска, когда запоздавшая сверка вернула %s",
  /** Второй запрос завершается раньше первого без задержек по таймеру. */
  async (kind) => {
    /** Рабочее состояние и каталог, открываемый повторно после сверок. */
    const { directory, store, attempt } = await createAttempt();
    /** Точные байты ожидаемого файла без изменения размера и перекодирования. */
    const image = await sharp({ create: { width: 8, height: 8, channels: 3, background: "#147a89" } }).png().toBuffer();
    /** Валидный локальный ответ, общий для обоих обращений к сохранённому ID. */
    const body = {
      id: "resp_saved", status: "completed", output: [{ type: "image_generation_call", result: image.toString("base64") }],
    };
    /** Первый запрос останется незавершённым до фиксации второго ответа. */
    const delayed = Promise.withResolvers<Response>();
    /** Вся сеть заменена двумя управляемыми ответами. */
    const provider = vi.fn<typeof fetch>().mockReturnValueOnce(delayed.promise).mockResolvedValueOnce(Response.json(body));
    vi.stubGlobal("fetch", provider);
    /** Эталон принятой попытки с хэшем, временем записи и метаданными. */
    let accepted: ExecutionAttempt;
    try {
      store.updateExecutionAttempt(attempt.attemptId, "running", { providerResponseId: body.id });
      await recoverInterruptedExecutions(store, directory);
      /** Один снимок попадает в два окна до завершения сверки. */
      const pending = store.getExecutionAttempt(attempt.attemptId)!;
      /** Долгая сверка будет проигравшей при записи результата. */
      const late = reconcileOpenAiAttempt(store, directory, pending, "fixture");
      accepted = await reconcileOpenAiAttempt(store, directory, pending, "fixture");
      expect(accepted.status).toBe("succeeded");
      expect(accepted.responseSha256).toMatch(/^[a-f0-9]{64}$/u);
      expect(accepted.result).toMatchObject({ assets: [{ filename: "result-1.png", sha256: sha256(image) }] });
      if (kind === "повреждённый JSON") delayed.resolve(new Response("{"));
      else if (kind === "невалидный PNG") delayed.resolve(Response.json({ ...body, output: [{ type: "image_generation_call", result: "YmFk" }] }));
      else delayed.resolve(Response.json({ ...body, output_text: "Другое содержимое ответа" }));
      await expect(late).rejects.toThrow();
      expect(store.getExecutionAttempt(attempt.attemptId)).toEqual(accepted);
      await expect(reconcileOpenAiAttempt(store, directory, pending, "fixture")).resolves.toEqual(accepted);
      expect(provider).toHaveBeenCalledTimes(2);
      for (const [url, options] of provider.mock.calls) {
        expect(url).toBe("https://api.openai.com/v1/responses/resp_saved");
        expect(options?.method ?? "GET").toBe("GET");
      }
    } finally { store.close(); }
    /** При открытии повторяется удаление файлов, на которые нет ссылок у успешных попыток. */
    const reopened = new EditorStore(directory);
    try {
      await recoverInterruptedExecutions(reopened, directory);
      expect(reopened.getExecutionAttempt(attempt.attemptId)).toEqual(accepted);
      expect(await readFile(join(directory, "results", attempt.attemptId, "result-1.png"))).toEqual(image);
    } finally { reopened.close(); }
  },
);
