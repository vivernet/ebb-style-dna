import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rm, rmdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import sharp from "sharp";
import { z } from "zod";
import { EditorStore, type ExecutionAttempt, type ExecutionStatus } from "./editor-store.js";
import { readReferenceCatalog } from "./reference-catalog.js";

/** Источник, который явно разрешено передавать получателю. */
export const executionInputSchema = z.object({
  /** Безопасный ID референса без локального пути. */
  id: z.string().min(1),
  /** Поддерживаемый тип визуального входа. */
  mimeType: z.enum(["image/png", "image/jpeg", "image/webp"]),
  /** Байты изображения в base64. */
  dataBase64: z.string().min(1),
  /** SHA-256 исходных байтов. */
  sha256: z.string().regex(/^[a-f0-9]{64}$/u),
  /** Получатель, которому разрешена передача. */
  recipient: z.string().min(1),
  /** Явное согласие на передачу. */
  transferAllowed: z.literal(true),
});

/** Проверяемый манифест одного запуска. */
export const executionManifestSchema = z.object({
  /** Версия переносимого контракта. */
  manifestVersion: z.literal(1),
  /** ID задания редактора. */
  jobId: z.string().uuid(),
  /** ID попытки. */
  attemptId: z.string().uuid(),
  /** ID стиля. */
  styleId: z.string().min(1),
  /** Утверждённая редакция паспорта. */
  revision: z.number().int().positive(),
  /** Версия формы паспорта. */
  passportVersion: z.number().int().positive(),
  /** Тип операции. */
  operation: z.enum(["analysis", "generation", "edit"]),
  /** ID выбранного брифа. */
  briefId: z.string().min(1),
  /** Текст задания без локальных закрытых данных. */
  prompt: z.string().min(1),
  /** Только разрешённые для передачи визуальные входы. */
  inputs: z.array(executionInputSchema).default([]),
  /** Ожидаемые ограничения результата. */
  expected: z.object({
    /** Формат графического результата. */
    format: z.literal("image/png"),
    /** Ожидаемая ширина в пикселях. */
    width: z.number().int().positive().optional(),
    /** Ожидаемая высота в пикселях. */
    height: z.number().int().positive().optional(),
    /** Требуемое наличие альфа-канала. */
    alpha: z.boolean().optional(),
  }),
  /** Время создания манифеста. */
  createdAt: z.string().datetime(),
});

/** Проверяемый конверт ответа агента или модели. */
export const executionResponseSchema = z.object({
  /** ID задания. */
  jobId: z.string().uuid(),
  /** ID попытки. */
  attemptId: z.string().uuid(),
  /** SHA-256 манифеста. */
  manifestSha256: z.string().regex(/^[a-f0-9]{64}$/u),
  /** Название способа исполнения. */
  provider: z.string().min(1),
  /** Внешний ID ответа, если он имеется. */
  providerResponseId: z.string().optional(),
  /** Текстовый ответ, если он создан. */
  text: z.string().optional(),
  /** Графические результаты PNG. */
  assets: z.array(z.object({
    /** Безопасное имя PNG. */
    filename: z.string().regex(/^[\w.-]+\.png$/u),
    /** PNG-байты в base64. */
    dataBase64: z.string().min(1),
    /** SHA-256 PNG-байтов. */
    sha256: z.string().regex(/^[a-f0-9]{64}$/u),
    /** MIME-тип файла. */
    mimeType: z.literal("image/png"),
  })).default([]),
  /** Время завершения. */
  completedAt: z.string().datetime(),
}).refine(
  /** Отклоняет пустые конверты ответа. */
  (value) => Boolean(value.text) || value.assets.length > 0,
  "Ответ должен содержать текст или файл",
).superRefine(
  /** Отклоняет повторяющиеся имена файлов внутри одного ответа. */
  (value, context) => {
  const filenames = new Set<string>();
  for (const [index, asset] of value.assets.entries()) {
    if (filenames.has(asset.filename)) context.addIssue({ code: "custom", path: ["assets", index, "filename"], message: "Имя PNG повторяется" });
    filenames.add(asset.filename);
  }
  },
);

/** Типизированный манифест. */
export type ExecutionManifest = z.infer<typeof executionManifestSchema>;
/** Типизированный ответ. */
export type ExecutionResponse = z.infer<typeof executionResponseSchema>;

/** Сохранённое описание PNG в принятом ответе. */
interface SavedPngAsset {
  /** Путь файла внутри каталога результатов. */
  path?: string;
  /** SHA-256 исходных байтов. */
  sha256?: string;
}

/** Результат попытки, прочитанный перед проверкой идемпотентности. */
interface SavedExecutionResult {
  /** Ранее принятые PNG файлы. */
  assets?: SavedPngAsset[];
}

/** Проверенный PNG и его фактические метаданные перед записью. */
interface PendingPngAsset {
  /** Имя файла внутри каталога попытки. */
  filename: string;
  /** Полный путь в каталоге данных. */
  path: string;
  /** SHA-256 содержимого. */
  sha256: string;
  /** Ширина файла в пикселях. */
  width: number;
  /** Высота файла в пикселях. */
  height: number;
  /** Признак альфа-канала. */
  hasAlpha: boolean;
  /** Проверенные исходные байты. */
  bytes: Buffer;
}

/** Проекция PNG без бинарных данных для базы и API. */
interface PublicPngAsset {
  /** Имя файла. */
  filename: string;
  /** Полный путь в каталоге данных. */
  path: string;
  /** SHA-256 исходных байтов. */
  sha256: string;
  /** Фактическая ширина. */
  width: number;
  /** Фактическая высота. */
  height: number;
  /** Фактическое наличие альфа-канала. */
  hasAlpha: boolean;
}

/** Вычисляет SHA-256 строки или буфера. */
export const sha256 = (value: string | Buffer): string => createHash("sha256").update(value).digest("hex");

/** Сериализует JSON с сортировкой ключей для воспроизводимых хэшей. */
export const canonicalJson = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort().map(
      /** Сортирует поля объекта перед сериализацией. */
      (key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`,
    ).join(",")}}`;
  }
  return JSON.stringify(value);
};

/** Вычисляет хэш манифеста и конфигурации канала перед отправкой. */
export const executionRequestSha256 = (manifest: ExecutionManifest, mode: "agent" | "openai"): string =>
  sha256(canonicalJson({ mode, model: mode === "openai" ? process.env.OPENAI_MODEL || "gpt-4.1" : "external-agent", manifest }));

/** Сверяет входы попытки с утверждёнными разрешениями и байтами локального каталога. */
export const verifyExecutionInputs = async (
  manifest: ExecutionManifest,
  revision: NonNullable<ReturnType<EditorStore["getRevision"]>>,
  mode: "agent" | "openai",
  confirmedRecipient?: string,
  projectRoot = process.cwd(),
): Promise<void> => {
  if (manifest.operation === "generation" && manifest.inputs.length > 0) throw new Error("Генерация не должна передавать исходные референсы");
  if (manifest.operation === "edit" && revision.passport.briefs.find(
    /** Ищет разрешение только в утверждённом брифе задания. */
    (brief) => brief.id === manifest.briefId,
  )?.sourceEditAllowed !== true) throw new Error("Утверждённый бриф не разрешает передачу исходника для правки");
  if (manifest.inputs.length === 0) {
    if (manifest.operation !== "generation") throw new Error("Для анализа или правки нужны проверенные источники из каталога");
    return;
  }
  const recipient = confirmedRecipient?.trim();
  if (mode === "openai" && recipient !== "openai:responses") throw new Error("Для OpenAI подтвердите получателя openai:responses");
  if (!recipient || manifest.inputs.some(
    /** Отклоняет пакет, если хотя бы один источник адресован другому получателю. */
    (inputItem) => inputItem.recipient !== recipient,
  )) throw new Error("Перед отправкой подтвердите конкретного получателя изображений");
  const catalog = await readReferenceCatalog(projectRoot);
  if (catalog.styleId !== manifest.styleId) throw new Error("Каталог источников не относится к выбранному стилю");
  for (const inputItem of manifest.inputs) {
    const registered = catalog.references.find(
      /** Сопоставляет ID и хэш с доверенным реестром, а не с самоописанием пакета. */
      (entry) => entry.id === inputItem.id && entry.sha256 === inputItem.sha256,
    );
    if (!registered) throw new Error(`Источник ${inputItem.id} не найден в доверенном каталоге`);
    if (manifest.operation === "analysis" && !registered.externalAnalysisAllowed) throw new Error(`Источник ${inputItem.id} запрещено передавать на анализ`);
    const bytes = await readFile(registered.sourcePath);
    if (sha256(bytes) !== registered.sha256 || bytes.toString("base64") !== inputItem.dataBase64) throw new Error(`Байты источника ${inputItem.id} не совпадают с локальным каталогом`);
    if (registered.mimeType !== inputItem.mimeType) throw new Error(`MIME-тип источника ${inputItem.id} не совпадает с каталогом`);
  }
};

/** Собирает и проверяет манифест новой попытки. */
export const createExecutionManifest = (
  input: Omit<ExecutionManifest, "manifestVersion" | "attemptId" | "createdAt">,
): ExecutionManifest => {
  const manifest = executionManifestSchema.parse({ ...input, manifestVersion: 1, attemptId: randomUUID(), createdAt: new Date().toISOString() });
  for (const source of manifest.inputs) {
    if (sha256(Buffer.from(source.dataBase64, "base64")) !== source.sha256) throw new Error(`Контрольная сумма источника ${source.id} не совпадает`);
  }
  if (manifest.operation === "analysis" && !manifest.inputs.length) throw new Error("Для анализа укажите разрешённые референсы");
  if (manifest.operation === "edit" && !manifest.inputs.length) throw new Error("Для правки требуется разрешённый исходник");
  return manifest;
};

/** Создаёт попытку в очереди до любого внешнего вызова. */
export const enqueueExecution = async (
  store: EditorStore,
  input: unknown,
  mode: "agent" | "openai",
  confirmedRecipient?: string,
  projectRoot = process.cwd(),
): Promise<ExecutionAttempt> => {
  const manifest = executionManifestSchema.parse(input);
  const job = store.getJob(manifest.jobId);
  if (!job) throw new Error("Задание не найдено");
  const revision = store.getRevision(job.styleId, job.revision);
  if (!revision || revision.status !== "approved") throw new Error("Попытка ссылается на неутверждённую редакцию паспорта");
  if (manifest.styleId !== job.styleId || manifest.revision !== job.revision || manifest.briefId !== job.briefId) {
    throw new Error("Манифест не совпадает с сохранённым заданием");
  }
  if (manifest.passportVersion !== revision.version) throw new Error("Версия паспорта не совпадает с сохранённым заданием");
  await verifyExecutionInputs(manifest, revision, mode, confirmedRecipient, projectRoot);
  const requestSha256 = executionRequestSha256(manifest, mode);
  const existing = store.getExecutionAttempt(manifest.attemptId);
  if (existing) {
    if (existing.jobId !== manifest.jobId || existing.mode !== mode || existing.requestSha256 !== requestSha256 || canonicalJson(existing.manifest) !== canonicalJson(manifest)) {
      throw new Error("ID попытки уже занят другим манифестом");
    }
    return existing;
  }
  store.createExecutionAttempt(manifest.attemptId, manifest.jobId, mode, manifest, requestSha256);
  const result = store.getExecutionAttempt(manifest.attemptId);
  if (!result) throw new Error("Попытка не сохранилась");
  return result;
};

/** Проверяет и принимает ответ, сохраняя PNG рядом с базой. */
export const importExecutionResponse = async (
  store: EditorStore,
  dataDirectory: string,
  input: unknown,
): Promise<ExecutionAttempt> => {
  const response = executionResponseSchema.parse(input);
  const attempt = store.getExecutionAttempt(response.attemptId);
  if (!attempt) throw new Error("Попытка не найдена");
  if (attempt.mode === "openai" && (response.provider !== "openai:responses" || !response.providerResponseId)) {
    throw new Error("Попытка OpenAI принимает только ответ с ID из Responses API");
  }
  if (attempt.mode === "openai" && attempt.providerResponseId !== response.providerResponseId) {
    throw new Error("ID ответа OpenAI не совпадает с сохранённым внешним вызовом");
  }
  if (attempt.mode === "agent" && response.provider === "openai:responses") {
    throw new Error("Ответ Responses API нельзя импортировать как результат внешнего агента");
  }
  const responseHash = sha256(canonicalJson(response));
  if (attempt.status === "succeeded" && attempt.responseSha256 !== responseHash) throw new Error("Для этой попытки уже принят другой ответ");
  if (attempt.status === "succeeded" && attempt.responseSha256 === responseHash) {
    const savedResult = attempt.result as SavedExecutionResult | undefined;
    let filesPresent = true;
    for (const asset of savedResult?.assets ?? []) {
      try {
        const savedBytes = await readFile(asset.path ?? "");
        if (sha256(savedBytes) !== asset.sha256) filesPresent = false;
      } catch { filesPresent = false; }
    }
    if (filesPresent) return attempt;
  }
  const manifest = executionManifestSchema.parse(attempt.manifest);
  if (manifest.operation !== "analysis" && response.assets.length === 0) throw new Error("Для генерации или правки требуется графический PNG результат");
  if (manifest.operation === "analysis" && !response.text) throw new Error("Для анализа требуется текстовый результат наблюдений");
  if (manifest.jobId !== response.jobId) throw new Error("ID задания не совпадает с манифестом");
  if (sha256(canonicalJson(manifest)) !== response.manifestSha256) throw new Error("Хэш манифеста в ответе не совпадает");
  const assets: PendingPngAsset[] = [];
  for (const asset of response.assets) {
    const bytes = Buffer.from(asset.dataBase64, "base64");
    if (sha256(bytes) !== asset.sha256) throw new Error(`SHA-256 файла ${asset.filename} не совпадает`);
    const metadata = await sharp(bytes, { failOn: "error" }).metadata();
    if (metadata.format !== "png" || metadata.width === undefined || metadata.height === undefined) throw new Error(`Файл ${asset.filename} не является корректным PNG`);
    if (manifest.expected.width && metadata.width !== manifest.expected.width) throw new Error("Ширина PNG не совпадает с брифом");
    if (manifest.expected.height && metadata.height !== manifest.expected.height) throw new Error("Высота PNG не совпадает с брифом");
    if (manifest.expected.alpha !== undefined && Boolean(metadata.hasAlpha) !== manifest.expected.alpha) throw new Error("Альфа-канал PNG не совпадает с брифом");
    const directory = resolve(dataDirectory, "results", response.attemptId);
    const path = resolve(directory, asset.filename);
    assets.push({ filename: asset.filename, path, sha256: asset.sha256, width: metadata.width, height: metadata.height, hasAlpha: Boolean(metadata.hasAlpha), bytes });
  }
  const createdFiles: string[] = [];
  for (const asset of assets) {
    await mkdir(resolve(dataDirectory, "results", response.attemptId), { recursive: true });
    try {
      await writeFile(asset.path, asset.bytes, { flag: "wx" });
      createdFiles.push(asset.path);
    }
    catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
      const saved = await readFile(asset.path);
      if (sha256(saved) !== asset.sha256) throw new Error(`В каталоге результата уже есть другой файл ${asset.filename}`);
    }
  }
  const publicAssets: PublicPngAsset[] = assets.map(function omitBinaryBytes(asset) {
    const { bytes: _bytes, ...metadata } = asset;
    return metadata;
  });
  try {
    return store.acceptExecutionResult(response.attemptId, responseHash, { ...response, assets: publicAssets });
  } catch (error) {
    await Promise.all(createdFiles.map(
      /** Удаляет файл, если база данных отклонила результат. */
      (path) => rm(path, { force: true }),
    ));
    throw error;
  }
};

/** Переводит незавершённые попытки в состояние ручной сверки при старте. */
export const recoverInterruptedExecutions = async (store: EditorStore, dataDirectory?: string): Promise<void> => {
  for (const attempt of store.listInterruptedExecutionAttempts()) {
    store.updateExecutionAttempt(attempt.attemptId, "needs-reconciliation", {
      errorMessage: "Вызов прерван перезапуском; проверьте внешний статус перед новым запуском",
    });
  }
  if (dataDirectory) await removeOrphanedExecutionAssets(store, dataDirectory);
};

/** Удаляет файлы результатов, которые не вошли в зафиксированный ответ. */
export async function removeOrphanedExecutionAssets(store: EditorStore, dataDirectory: string): Promise<void> {
  const resultDirectory = resolve(dataDirectory, "results");
  const referenced = store.listAcceptedExecutionAssetPaths();
  let attempts: string[];
  try { attempts = await readdir(resultDirectory); }
  catch { return; }
  for (const attemptId of attempts) {
    const attemptDirectory = resolve(resultDirectory, attemptId);
    let files: string[];
    try { files = await readdir(attemptDirectory); }
    catch { continue; }
    for (const filename of files) {
      const path = resolve(attemptDirectory, filename);
      if (!referenced.has(path)) await rm(path, { force: true });
    }
    try { await rmdir(attemptDirectory); } catch { /* Каталог содержит принятые результаты. */ }
  }
}

/** Проверяет допустимость полученного статуса очереди. */
export const parseExecutionStatus = (value: unknown): ExecutionStatus => {
  const statuses: ExecutionStatus[] = ["queued", "running", "succeeded", "failed", "cancelled", "needs-reconciliation"];
  if (typeof value !== "string" || !statuses.includes(value as ExecutionStatus)) throw new Error("Неизвестный статус исполнения");
  return value as ExecutionStatus;
};
