import sharp from "sharp";
import { EditorStore, type ExecutionAttempt } from "./editor-store.js";
import { canonicalJson, executionManifestSchema, executionRequestSha256, importExecutionResponse, sha256, verifyExecutionInputs, type ExecutionResponse } from "./execution.js";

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

/** Подготовленный PNG для конверта результата. */
interface GeneratedAsset {
  /** Безопасное имя PNG-файла. */
  filename: string;
  /** Кодированные PNG-байты. */
  dataBase64: string;
  /** SHA-256 PNG-байтов. */
  sha256: string;
  /** MIME-тип файла. */
  mimeType: "image/png";
}

/** Извлекает изображения, созданные инструментом OpenAI, и нормализует их в брифовый PNG. */
const collectGeneratedAssets = async (
  output: OpenAiOutputItem[],
  manifest: ReturnType<typeof executionManifestSchema.parse>,
): Promise<GeneratedAsset[]> => {
  const assets: GeneratedAsset[] = [];
  for (const item of output) {
    if (item.type !== "image_generation_call" || !item.result) continue;
    let image = sharp(Buffer.from(item.result, "base64"));
    if (manifest.expected.width && manifest.expected.height) image = image.resize(manifest.expected.width, manifest.expected.height, { fit: "fill" });
    if (manifest.expected.alpha === false) image = image.flatten({ background: "#ffffff" });
    const bytes = await image.png().toBuffer();
    assets.push({ filename: `result-${assets.length + 1}.png`, dataBase64: bytes.toString("base64"), sha256: sha256(bytes), mimeType: "image/png" });
  }
  return assets;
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
  signal?: AbortSignal,
): Promise<ExecutionAttempt> => {
  const manifest = executionManifestSchema.parse(attempt.manifest);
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
  const apiKey = process.env.OPENAI_API_KEY;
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
    const assets = await collectGeneratedAssets(body.output ?? [], manifest);
    const text = extractResponseText(body);
    const result: ExecutionResponse = {
      jobId: manifest.jobId,
      attemptId: manifest.attemptId,
      manifestSha256: sha256(canonicalJson(manifest)),
      provider: "openai:responses",
      providerResponseId: body.id,
      ...(text ? { text } : {}),
      assets,
      completedAt: new Date().toISOString(),
    };
    return await importExecutionResponse(store, dataDirectory, result);
  } catch (error) {
    store.updateExecutionAttempt(attempt.attemptId, "failed", { providerResponseId: body.id, errorMessage: error instanceof Error ? error.message : "Ответ OpenAI не прошёл проверку" });
    throw error;
  }
};

/** Сверяет сохранённый ID через Responses API без повторной отправки. */
export const reconcileOpenAiAttempt = async (
  store: EditorStore,
  dataDirectory: string,
  attempt: ExecutionAttempt,
): Promise<ExecutionAttempt> => {
  const id = attempt.providerResponseId;
  if (!id) throw new Error("У попытки нет внешнего ID; её нельзя автоматически отправить повторно");
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) throw new Error("Не задан OPENAI_API_KEY для сверки");
  const response = await fetch(`${responsesUrl}/${encodeURIComponent(id)}`, { headers: { authorization: `Bearer ${apiKey}` } });
  if (!response.ok) throw new Error(`OpenAI вернул HTTP ${response.status} при сверке`);
  let body: OpenAiResponseBody;
  try {
    body = await response.json() as OpenAiResponseBody;
  } catch {
    const message = "Ответ сверки OpenAI не удалось разобрать; требуется повторная сверка";
    store.updateExecutionAttempt(attempt.attemptId, "needs-reconciliation", { providerResponseId: id, errorMessage: message });
    throw new Error(message);
  }
  if (body.id !== id || body.status !== "completed") throw new Error("Внешний вызов ещё не завершён; повторная отправка запрещена");
  const manifest = executionManifestSchema.parse(attempt.manifest);
  try {
    const assets = await collectGeneratedAssets(body.output ?? [], manifest);
    const text = extractResponseText(body);
    return await importExecutionResponse(store, dataDirectory, {
      jobId: manifest.jobId, attemptId: manifest.attemptId, manifestSha256: sha256(canonicalJson(manifest)),
      provider: "openai:responses", providerResponseId: id, ...(text ? { text } : {}),
      assets, completedAt: new Date().toISOString(),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Сверенный ответ OpenAI не прошёл проверку";
    store.updateExecutionAttempt(attempt.attemptId, "failed", { providerResponseId: id, errorMessage: message });
    throw error;
  }
};
