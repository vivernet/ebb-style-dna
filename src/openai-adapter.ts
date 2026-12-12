import { EditorStore, type ExecutionAttempt } from "./editor-store.js";
import { canonicalJson, executionManifestSchema, executionRequestSha256, importExecutionResponse, sha256, verifyExecutionInputs, type ExecutionResponse } from "./execution.js";
import { inspectRaster, normalizeProviderPng } from "./image-assets.js";

/** Конечная точка OpenAI Responses API. */
const responsesUrl = "https://api.openai.com/v1/responses";

/** Один элемент структурированного ответа OpenAI Responses API. */
interface OpenAiOutputItem {
  /** Тип элемента ответа. */
  type?: string;
  /** Текстовое содержимое элемента. */
  text?: string;
  /** Графический результат инструмента в base64. */
  result?: string;
  /** Части содержимого message output. */
  content?: OpenAiOutputContent[];
}

/** Текстовая часть сообщения Responses API. */
interface OpenAiOutputContent {
  /** Тип части содержимого, например output_text. */
  type?: string;
  /** Текст части. */
  text?: string;
}

/** Корневой объект успешного ответа Responses API. */
interface OpenAiResponseBody {
  /** Идентификатор вызова. */
  id?: string;
  /** Состояние вызова при чтении сохранённого ответа. */
  status?: string;
  /** Элементы вывода модели или инструмента. */
  output?: OpenAiOutputItem[];
  /** Сводный текстовый результат SDK/REST ответа. */
  output_text?: string;
}

/** Подготовленный графический выход и сохранённые оригиналы провайдера. */
interface CollectedGeneratedAssets {
  /** Ассеты утверждённого формата брифа. */
  assets: ExecutionResponse["assets"];
  /** Исходные PNG, которые были преобразованы. */
  sourceAssets: ExecutionResponse["sourceAssets"];
  /** Метаданные пути нормализации. */
  transformations: ExecutionResponse["transformations"];
}

/** Извлекает изображения OpenAI, проверяет их и подготавливает формат брифа. */
const collectGeneratedAssets = async (
  output: OpenAiOutputItem[],
  manifest: ReturnType<typeof executionManifestSchema.parse>,
): Promise<CollectedGeneratedAssets> => {
  const assets: ExecutionResponse["assets"] = [];
  const sourceAssets: NonNullable<ExecutionResponse["sourceAssets"]> = [];
  const transformations: NonNullable<ExecutionResponse["transformations"]> = [];
  for (const item of output) {
    if (item.type !== "image_generation_call" || !item.result) continue;
    const sourceBytes = Buffer.from(item.result, "base64");
    const sourceMetrics = await inspectRaster(sourceBytes);
    const expected = {
      format: manifest.expected.format === "image/png" ? "PNG" as const : "WebP" as const,
      width: manifest.expected.width ?? sourceMetrics.width,
      height: manifest.expected.height ?? sourceMetrics.height,
      alpha: manifest.expected.alpha ?? sourceMetrics.hasAlpha,
    };
    const normalized = await normalizeProviderPng(sourceBytes, expected);
    const acceptedIndex = assets.length + 1;
    const sourceFilename = `source-${acceptedIndex}.png`;
    const outputFilename = expected.format === "PNG" ? `result-${acceptedIndex}.png` : `result-${acceptedIndex}.webp`;
    assets.push({
      filename: outputFilename,
      dataBase64: normalized.accepted.bytes.toString("base64"),
      sha256: sha256(normalized.accepted.bytes),
      mimeType: expected.format === "PNG" ? "image/png" : "image/webp",
    });
    if (normalized.transformation !== "identity") {
      sourceAssets.push({
        filename: sourceFilename,
        dataBase64: sourceBytes.toString("base64"),
        sha256: sha256(sourceBytes),
        mimeType: "image/png",
      });
      transformations.push({
        sourceFilename,
        outputFilename,
        description: normalized.transformation,
        alphaMismatchPixels: normalized.alphaMismatchPixels,
        alphaBoundsDeltaPx: normalized.alphaBoundsDeltaPx,
      });
    }
  }
  return { assets, sourceAssets, transformations };
};

/** Извлекает output_text или текстовые части вложенного message.content. */
export const extractResponseText = (body: OpenAiResponseBody): string => {
  if (body.output_text) return body.output_text;
  const chunks: string[] = [];
  for (const item of body.output ?? []) {
    if (item.type !== "message") continue;
    for (const part of item.content ?? []) {
      if (part.type === "output_text" && part.text) chunks.push(part.text);
    }
  }
  return chunks.join("\n");
};

/** Выполняет одну сохранённую попытку через OpenAI Responses API. */
export const runOpenAiAttempt = async (
  store: EditorStore,
  dataDirectory: string,
  attempt: ExecutionAttempt,
  apiKey = "",
  signal?: AbortSignal,
): Promise<ExecutionAttempt> => {
  if (!store.isStudyExecutionRunnable(attempt.attemptId)) throw new Error("Попытка исследования не разрешена владельцем или заблокирована");
  const manifest = executionManifestSchema.parse(attempt.manifest);
  if (manifest.expected.format === "image/svg+xml") {
    store.updateExecutionAttempt(attempt.attemptId, "failed", { errorMessage: "OpenAI-адаптер не поддерживает SVG; выберите внешнего исполнителя" });
    throw new Error("OpenAI-адаптер не поддерживает SVG; выберите внешнего исполнителя");
  }
  const revision = store.getRevision(manifest.styleId, manifest.revision);
  if (!revision || revision.status !== "approved") throw new Error("Утверждённая редакция для попытки больше недоступна");
  await verifyExecutionInputs(manifest, revision, "openai", manifest.inputs[0]?.recipient, process.cwd());
  const model = process.env.OPENAI_MODEL || "gpt-4.1";
  const content: Array<Record<string, string>> = [{ type: "input_text", text: manifest.prompt }];
  for (const image of manifest.inputs) {
    content.push({ type: "input_image", image_url: `data:${image.mimeType};base64,${image.dataBase64}` });
  }
  const imageTask = manifest.operation !== "analysis";
  const safeManifest = { ...manifest, inputs: manifest.inputs.map(function stripInputData(input) {
    const { dataBase64: _data, ...safeInput } = input;
    return safeInput;
  }) };
  const payload = {
    model,
    input: [{ role: "user", content: [{ type: "input_text", text: canonicalJson(safeManifest) }, ...content] }],
    ...(imageTask ? { tools: [{ type: "image_generation", size: "auto", quality: "medium", output_format: "png", background: manifest.expected.alpha ? "transparent" : "opaque" }] } : {}),
    ...(imageTask ? { tool_choice: { type: "image_generation" } } : {}),
    metadata: { job_id: manifest.jobId, attempt_id: manifest.attemptId },
  };
  const requestSha = executionRequestSha256(manifest, "openai");
  if (requestSha !== attempt.requestSha256) {
    store.updateExecutionAttempt(attempt.attemptId, "failed", { errorMessage: "Хэш сохранённого запроса не совпадает" });
    throw new Error("Хэш сохранённого запроса не совпадает");
  }
  if (!store.claimOpenAiAttempt(attempt.attemptId)) throw new Error("Попытка уже запущена, завершена или требует сверки; повторный вызов запрещён");
  if (!apiKey) {
    store.updateExecutionAttempt(attempt.attemptId, "failed", { errorMessage: "Не задан OPENAI_API_KEY" });
    throw new Error("Не задан OPENAI_API_KEY");
  }
  let response: Response;
  try {
    response = await fetch(responsesUrl, {
      method: "POST",
      headers: {
        authorization: `Bearer ${apiKey}`,
        "content-type": "application/json",
        "Idempotency-Key": attempt.attemptId,
      },
      body: JSON.stringify(payload),
      ...(signal ? { signal } : {}),
    });
  } catch (error) {
    const message = error instanceof Error && error.name === "AbortError"
      ? "Запрос отменён после отправки; требуется сверка"
      : "Связь с OpenAI оборвалась; требуется сверка внешнего вызова";
    store.updateExecutionAttempt(attempt.attemptId, "needs-reconciliation", { errorMessage: message });
    throw new Error(message);
  }
  if (!response.ok) {
    const safeMessage = `OpenAI вернул HTTP ${response.status}`;
    store.updateExecutionAttempt(attempt.attemptId, "failed", { errorMessage: safeMessage });
    throw new Error(safeMessage);
  }
  let body: OpenAiResponseBody;
  try {
    body = await response.json() as OpenAiResponseBody;
  } catch {
    const message = "Ответ OpenAI не удалось разобрать; требуется сверка внешнего вызова";
    store.updateExecutionAttempt(attempt.attemptId, "needs-reconciliation", { errorMessage: message });
    throw new Error(message);
  }
  if (!body.id) {
    store.updateExecutionAttempt(attempt.attemptId, "needs-reconciliation", { errorMessage: "OpenAI не вернул ID ответа" });
    throw new Error("OpenAI не вернул ID ответа; требуется сверка");
  }
  store.updateExecutionAttempt(attempt.attemptId, "running", { providerResponseId: body.id });
  try {
    const collected = await collectGeneratedAssets(body.output ?? [], manifest);
    const text = extractResponseText(body);
    const result: ExecutionResponse = {
      jobId: manifest.jobId,
      attemptId: manifest.attemptId,
      manifestSha256: sha256(canonicalJson(manifest)),
      provider: "openai:responses",
      providerResponseId: body.id,
      ...(text ? { text } : {}),
      ...collected,
      executionMetadata: {
        model,
        parameters: {
          operation: manifest.operation,
          ...(imageTask ? {
            imageGeneration: {
              size: "auto", quality: "medium", output_format: "png",
              background: manifest.expected.alpha ? "transparent" : "opaque",
            },
          } : {}),
        },
      },
      completedAt: new Date().toISOString(),
    };
    return await importExecutionResponse(store, dataDirectory, result);
  } catch (error) {
    store.updateExecutionAttempt(attempt.attemptId, "failed", { providerResponseId: body.id, errorMessage: error instanceof Error ? error.message : "Ответ OpenAI не прошёл проверку" });
    throw error;
  }
};

/**
 * Читает результат по сохранённому ID без повторной генерации.
 * @param store Хранилище попыток, включая итог конкурирующей сверки.
 * @param dataDirectory Корневой каталог для проверенных файлов результата.
 * @param snapshot Снимок вызывающей стороны, из которого нужен только ID попытки.
 * @param apiKey Разрешённый ключ для чтения ещё не принятого ответа.
 * @returns Уже принятая попытка либо результат импорта после сверки.
 * @throws Ошибка состояния, отсутствия ID или ключа, запроса либо проверки ответа.
 */
export const reconcileOpenAiAttempt = async (
  store: EditorStore,
  dataDirectory: string,
  snapshot: ExecutionAttempt,
  apiKey = "",
): Promise<ExecutionAttempt> => {
  /** Статус и ID ответа могли измениться после открытия истории в браузере. */
  const attempt = store.getExecutionAttempt(snapshot.attemptId);
  if (!attempt || attempt.mode !== "openai") throw new Error("Попытка OpenAI не найдена");
  if (attempt.status === "succeeded") return attempt;
  if (attempt.status !== "needs-reconciliation") throw new Error("Попытка OpenAI не ожидает сверки");
  /** Только сохранённый внешний ID разрешает запрос результата. */
  const id = attempt.providerResponseId;
  if (!id) throw new Error("У попытки нет внешнего ID; её нельзя автоматически отправить повторно");
  if (!apiKey) throw new Error("Не задан OPENAI_API_KEY для сверки");
  /** Чтение существующего ответа не запускает повторную генерацию. */
  const response = await fetch(`${responsesUrl}/${encodeURIComponent(id)}`, { headers: { authorization: `Bearer ${apiKey}` } });
  if (!response.ok) throw new Error(`OpenAI вернул HTTP ${response.status} при сверке`);
  /** Состояние и результат ранее созданного вызова. */
  let body: OpenAiResponseBody;
  try {
    body = await response.json() as OpenAiResponseBody;
  } catch {
    /** Повреждённый JSON допускает повторную сверку с тем же внешним ID. */
    const message = "Ответ сверки OpenAI не удалось разобрать; требуется повторная сверка";
    store.updateExecutionAttempt(attempt.attemptId, "needs-reconciliation", { providerResponseId: id, errorMessage: message });
    throw new Error(message);
  }
  if (body.id !== id || body.status !== "completed") throw new Error("Внешний вызов ещё не завершён; повторная отправка запрещена");
  /** Исходное задание из SQLite определяет ожидаемый профиль и контрольную сумму. */
  const manifest = executionManifestSchema.parse(attempt.manifest);
  try {
    /** Проверенные изображения, оригиналы и сведения о преобразовании формата. */
    const collected = await collectGeneratedAssets(body.output ?? [], manifest);
    /** Наблюдения анализа или текстовое сопровождение графического результата. */
    const text = extractResponseText(body);
    return await importExecutionResponse(store, dataDirectory, {
      jobId: manifest.jobId, attemptId: manifest.attemptId, manifestSha256: sha256(canonicalJson(manifest)),
      provider: "openai:responses", providerResponseId: id, ...(text ? { text } : {}),
      ...collected,
      executionMetadata: {
        model: process.env.OPENAI_MODEL || "gpt-4.1",
        parameters: {
          operation: manifest.operation,
          imageGeneration: {
            size: "auto", quality: "medium", output_format: "png",
            background: manifest.expected.alpha ? "transparent" : "opaque",
          },
        },
      },
      completedAt: new Date().toISOString(),
    });
  } catch (error) {
    /** Диагностика сохраняется, только пока другая сверка не завершила попытку. */
    const message = error instanceof Error ? error.message : "Сверенный ответ OpenAI не прошёл проверку";
    store.updateExecutionAttempt(attempt.attemptId, "failed", { providerResponseId: id, errorMessage: message });
    throw error;
  }
};
