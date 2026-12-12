import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, readFile, readdir, rm, rmdir, type FileHandle } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { z } from "zod";
import { EditorStore, type ExecutionAttempt, type ExecutionStatus } from "./editor-store.js";
import { inspectRaster, validateRaster, type RasterMetrics } from "./image-assets.js";
import { readReferenceCatalog } from "./reference-catalog.js";
import { inspectSvg, type SvgMetrics } from "./svg-assets.js";

/**
 * Привязывает сохранённый путь принятого ассета к текущему каталогу данных.
 * @param dataDirectory Текущий каталог SQLite и результатов.
 * @param attemptId ID попытки, которому принадлежит файл.
 * @param asset Ссылка с именем файла и сохранённым абсолютным путём.
 * @returns Путь внутри текущего каталога для перенесённого результата.
 */
export const resolveExecutionAssetPath = (
  dataDirectory: string,
  attemptId: string,
  asset: ExecutionAssetPathReference,
): string => {
  const root = resolve(dataDirectory);
  const storedPath = asset.path ? resolve(asset.path) : "";
  if (storedPath) {
    const pathFromRoot = relative(root, storedPath);
    if (pathFromRoot !== ".." && !pathFromRoot.startsWith(`..${sep}`) && !isAbsolute(pathFromRoot)) return storedPath;
  }
  if (!asset.filename || asset.filename.includes("/") || asset.filename.includes("\\") || asset.filename === "." || asset.filename === "..") {
    throw new Error("У сохранённого результата недопустимое имя файла");
  }
  return resolve(root, "results", attemptId, asset.filename);
};

/** Ссылка на файл принятого результата, используемая при переносе каталога. */
interface ExecutionAssetPathReference {
  /** Имя файла внутри каталога попытки. */
  filename?: string;
  /** Сохранённый абсолютный путь до возможного переноса. */
  path?: string;
}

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

/** Ограничения ожидаемого растрового или векторного результата. */
const executionExpectedSchema = z.object({
  /** MIME-тип графического результата. */
  format: z.enum(["image/png", "image/webp", "image/svg+xml"]),
  /** Ожидаемая ширина холста или изображения. */
  width: z.number().int().positive().optional(),
  /** Ожидаемая высота холста или изображения. */
  height: z.number().int().positive().optional(),
  /** Требуется ли альфа-канал растровому результату. */
  alpha: z.boolean().optional(),
  /** Ожидаемый логический холст SVG. */
  viewBox: z.string().regex(/^-?\d+(?:\.\d+)?[ ,]+-?\d+(?:\.\d+)?[ ,]+\d+(?:\.\d+)?[ ,]+\d+(?:\.\d+)?$/u).optional(),
  /** Группы, обязательные для векторного результата. */
  requiredGroups: z.array(z.string().regex(/^[\w.-]{1,120}$/u)).optional(),
  /** Группа, видимая при первом открытии SVG. */
  defaultVisibleGroup: z.string().regex(/^[\w.-]{1,120}$/u).optional(),
}).strict().superRefine(
  /** Проверяет согласованность полей ожидаемого результата. */
  (expected, context) => {
    const vectorFieldsPresent = expected.viewBox !== undefined || expected.requiredGroups !== undefined || expected.defaultVisibleGroup !== undefined;
    if (expected.format === "image/svg+xml") {
      if (!expected.width || !expected.height) context.addIssue({ code: "custom", path: ["width"], message: "SVG-профилю нужны ширина и высота холста" });
      if (expected.alpha !== undefined) context.addIssue({ code: "custom", path: ["alpha"], message: "SVG не использует растровый alpha-профиль" });
      if (expected.requiredGroups && new Set(expected.requiredGroups).size !== expected.requiredGroups.length) {
        context.addIssue({ code: "custom", path: ["requiredGroups"], message: "Имена обязательных групп не должны повторяться" });
      }
      if (expected.defaultVisibleGroup && !expected.requiredGroups?.includes(expected.defaultVisibleGroup)) {
        context.addIssue({ code: "custom", path: ["defaultVisibleGroup"], message: "Начальная группа должна входить в requiredGroups" });
      }
    } else if (vectorFieldsPresent) {
      context.addIssue({ code: "custom", path: ["viewBox"], message: "Векторные поля допустимы только для SVG" });
    }
  },
);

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
  expected: executionExpectedSchema,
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
  /** Графические результаты в формате брифа. */
  assets: z.array(z.object({
    /** Безопасное имя PNG, WebP или SVG. */
    filename: z.string().regex(/^[\w.-]+\.(?:png|webp|svg)$/u),
    /** Байты результата в base64. */
    dataBase64: z.string().min(1),
    /** SHA-256 байтов результата. */
    sha256: z.string().regex(/^[a-f0-9]{64}$/u),
    /** MIME-тип файла. */
    mimeType: z.enum(["image/png", "image/webp", "image/svg+xml"]),
  })).default([]),
  /** Исходные PNG-ответы, преобразованные в принятый формат. */
  sourceAssets: z.array(z.object({
    /** Безопасное имя исходного PNG, JPEG или WebP. */
    filename: z.string().regex(/^[\w.-]+\.(?:png|jpe?g|webp)$/u),
    /** Исходные байты в base64. */
    dataBase64: z.string().min(1),
    /** SHA-256 исходных байтов. */
    sha256: z.string().regex(/^[a-f0-9]{64}$/u),
    /** MIME-тип исходного файла. */
    mimeType: z.enum(["image/png", "image/jpeg", "image/webp"]),
  })).default([]),
  /** Описание локального нормализующего преобразования. */
  transformations: z.array(z.object({
    /** Имя исходного файла. */
    sourceFilename: z.string().regex(/^[\w.-]+\.png$/u),
    /** Имя принятого результата. */
    outputFilename: z.string().regex(/^[\w.-]+\.(?:png|webp)$/u),
    /** Операции перекодирования. */
    description: z.string().min(1),
    /** Число изменённых alpha-пикселей. */
    alphaMismatchPixels: z.number().int().nonnegative(),
    /** Максимальное смещение alpha-границы в пикселях. */
    alphaBoundsDeltaPx: z.number().int().nonnegative(),
  })).default([]),
  /** Фактическая модель и безсекретные параметры внешнего запуска. */
  executionMetadata: z.object({
    /** Идентификатор модели, если он передан каналом. */
    model: z.string().optional(),
    /** Публичные параметры запроса без секретов и исходных байтов. */
    parameters: z.record(z.string(), z.unknown()).default({}),
  }).optional(),
  /** Исходный зарегистрированный ассет, если результат создан правкой. */
  parentAsset: z.object({
    /** ID исходника в доверенном каталоге. */
    id: z.string().min(1),
    /** Безопасное имя файла, сохранённое рядом с результатом. */
    filename: z.string().regex(/^[\w.-]+\.(?:png|jpe?g|webp)$/u),
    /** MIME-тип оригинала. */
    mimeType: z.enum(["image/png", "image/jpeg", "image/webp"]),
    /** SHA-256 исходных байтов. */
    sha256: z.string().regex(/^[a-f0-9]{64}$/u),
  }).optional(),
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
    if (filenames.has(asset.filename)) context.addIssue({ code: "custom", path: ["assets", index, "filename"], message: "Имя ассета повторяется" });
    filenames.add(asset.filename);
  }
  },
);

/** Типизированный манифест. */
export type ExecutionManifest = z.infer<typeof executionManifestSchema>;
/** Типизированный ответ. */
export type ExecutionResponse = z.infer<typeof executionResponseSchema>;

/** Сохранённое описание графического файла. */
interface SavedExecutionAsset {
  /** Безопасное имя файла, сохранённое вместе с результатом. */
  filename?: string;
  /** Путь файла внутри каталога результатов. */
  path?: string;
  /** SHA-256 исходных байтов. */
  sha256?: string;
}

/** Сохранённая копия исходника для направленной правки. */
interface SavedParentAsset extends SavedExecutionAsset {
  /** Безопасное имя исходного файла. */
  filename: string;
  /** MIME-тип оригинала. */
  mimeType: string;
}

/** Результат попытки, прочитанный перед проверкой идемпотентности. */
interface SavedExecutionResult {
  /** Ранее принятые файлы. */
  assets?: SavedExecutionAsset[];
  /** Оригинальные файлы до локального преобразования. */
  sourceAssets?: SavedExecutionAsset[];
  /** Исходный зарегистрированный файл, если результат создан правкой. */
  parentAsset?: SavedParentAsset;
}

/** Проверенный файл и его фактические метаданные перед записью. */
interface PendingRasterAsset {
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
  /** Число кадров или страниц. */
  pages: number;
  /** MIME-тип сохранённого файла. */
  mimeType: "image/png" | "image/jpeg" | "image/webp";
  /** Проверенные alpha-метрики. */
  rasterMetrics: RasterMetrics;
  /** Проверенные исходные байты. */
  bytes: Buffer;
}

/** Проверенный SVG и его структурные метрики перед записью. */
interface PendingSvgAsset {
  /** Безопасное имя файла внутри каталога попытки. */
  filename: string;
  /** Полный путь к файлу в каталоге данных. */
  path: string;
  /** SHA-256 исходных байтов. */
  sha256: string;
  /** Фактическая ширина холста. */
  width: number;
  /** Фактическая высота холста. */
  height: number;
  /** MIME-тип векторного файла. */
  mimeType: "image/svg+xml";
  /** Структурные метрики проверенного SVG. */
  svgMetrics: SvgMetrics;
  /** Байты исходного файла без преобразования. */
  bytes: Buffer;
}

/** Проверенный графический файл в любом поддерживаемом формате. */
type PendingExecutionAsset = PendingRasterAsset | PendingSvgAsset;

/** Проекция файла без бинарных данных для базы и API. */
interface PublicRasterAsset {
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
  /** Количество кадров или страниц. */
  pages: number;
  /** MIME-тип сохранённого файла. */
  mimeType: "image/png" | "image/jpeg" | "image/webp";
  /** Проверенные alpha-метрики. */
  rasterMetrics: RasterMetrics;
}

/** Публичные метаданные сохранённого векторного файла. */
interface PublicSvgAsset {
  /** Имя файла. */
  filename: string;
  /** Полный путь в каталоге данных. */
  path: string;
  /** SHA-256 исходных байтов. */
  sha256: string;
  /** Ширина холста. */
  width: number;
  /** Высота холста. */
  height: number;
  /** MIME-тип результата. */
  mimeType: "image/svg+xml";
  /** Проверенные XML-метрики. */
  svgMetrics: SvgMetrics;
}

/** Публичная проекция принятого графического файла. */
type PublicExecutionAsset = PublicRasterAsset | PublicSvgAsset;

/** Необработанный графический файл из конверта ответа. */
interface ExecutionResponseAssetInput {
  /** Безопасное имя PNG, WebP или SVG. */
  filename: string;
  /** Байты файла в base64. */
  dataBase64: string;
  /** Заявленный SHA-256 исходных байтов. */
  sha256: string;
  /** Заявленный MIME-тип файла. */
  mimeType: "image/png" | "image/jpeg" | "image/webp" | "image/svg+xml";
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

/** Последний ожидаемый импорт для каждого ID. Разные попытки выполняются независимо. */
const pendingImports = new Map<string, Promise<void>>();

/**
 * Последовательно принимает ответы одной попытки, включая откат неудачной записи.
 * @param store Хранилище с единственным владельцем каталога данных.
 * @param dataDirectory Каталог базы и файлов исполнения.
 * @param input Полученный конверт ответа.
 * @returns Принятый результат или сохранённый результат совпадающего повтора.
 * @throws При неверном ответе, конфликте или ошибке сохранения.
 */
export const importExecutionResponse = async (
  store: EditorStore,
  dataDirectory: string,
  input: unknown,
): Promise<ExecutionAttempt> => {
  /** Снимок входных данных до ожидания очереди. */
  const response = executionResponseSchema.parse(input);
  /** Завершение предыдущего импорта, включая очистку его файлов. */
  const previous = pendingImports.get(response.attemptId);
  /** Следующий запрос ждёт освобождения очереди независимо от успеха текущего. */
  const { promise, resolve: release } = Promise.withResolvers<void>();
  pendingImports.set(response.attemptId, promise);
  try {
    await previous;
    return await acceptExecutionResponse(store, dataDirectory, response);
  } finally {
    if (pendingImports.get(response.attemptId) === promise) pendingImports.delete(response.attemptId);
    release();
  }
};

/**
 * Проверяет ответ относительно актуального состояния попытки после ожидания очереди.
 * @param store Хранилище редактора.
 * @param dataDirectory Родитель каталога результатов.
 * @param response Ответ, прошедший проверку схемы.
 * @returns Результат после проверки файлов и фиксации в SQLite.
 * @throws При расхождении с манифестом или ошибке сохранения.
 */
const acceptExecutionResponse = async (
  store: EditorStore,
  dataDirectory: string,
  response: ExecutionResponse,
): Promise<ExecutionAttempt> => {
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
  if (attempt.mode === "openai" && response.assets.some(
    /** Проверяет, что raster-адаптер не принимает SVG-ответ. */
    (asset) => asset.mimeType === "image/svg+xml",
  )) {
    throw new Error("Адаптер OpenAI поддерживает только PNG и WebP, но не SVG");
  }
  const responseHash = sha256(canonicalJson(response));
  if (attempt.status === "succeeded" && attempt.responseSha256 !== responseHash) throw new Error("Для этой попытки уже принят другой ответ");
  if (attempt.status === "succeeded" && attempt.responseSha256 === responseHash) {
    const savedResult = attempt.result as SavedExecutionResult | undefined;
    let filesPresent = true;
    for (const asset of [...(savedResult?.assets ?? []), ...(savedResult?.sourceAssets ?? [])]) {
      try {
        const savedBytes = await readFile(resolveExecutionAssetPath(dataDirectory, response.attemptId, asset));
        if (sha256(savedBytes) !== asset.sha256) filesPresent = false;
      } catch { filesPresent = false; }
    }
    if (filesPresent) return attempt;
  }
  const manifest = executionManifestSchema.parse(attempt.manifest);
  if (manifest.operation !== "analysis" && response.assets.length === 0) throw new Error("Для генерации или правки требуется графический результат");
  if (manifest.operation === "analysis" && !response.text) throw new Error("Для анализа требуется текстовый результат наблюдений");
  if (manifest.jobId !== response.jobId) throw new Error("ID задания не совпадает с манифестом");
  if (sha256(canonicalJson(manifest)) !== response.manifestSha256) throw new Error("Хэш манифеста в ответе не совпадает");
  const expectedMime = manifest.expected.format;
  if (response.assets.some(
    /** Проверяет согласованность MIME каждого принятого файла с профилем. */
    (asset) => asset.mimeType !== expectedMime,
  )) throw new Error("MIME-типы ассетов не совпадают с форматом брифа");
  const filenames = new Set<string>();
  const directory = resolve(dataDirectory, "results", response.attemptId);
  /** Проверяет байты файла и собирает путь локального результата.
   * @param asset Файл из ответа исполнителя.
   * @param source Истинно, когда это оригинал до конвертации.
   * @returns Проверенный файл с метаданными, готовый к сохранению.
   */
  const prepareAsset = async (
    asset: ExecutionResponseAssetInput,
    source = false,
  ): Promise<PendingExecutionAsset> => {
    const bytes = Buffer.from(asset.dataBase64, "base64");
    if (sha256(bytes) !== asset.sha256) throw new Error(`SHA-256 файла ${asset.filename} не совпадает`);
    if (filenames.has(asset.filename)) throw new Error(`Имя файла ${asset.filename} повторяется в ответе`);
    const extensionMatchesMime = asset.mimeType === "image/png"
      ? asset.filename.endsWith(".png")
      : asset.mimeType === "image/jpeg"
        ? /\.jpe?g$/u.test(asset.filename)
        : asset.mimeType === "image/webp"
          ? asset.filename.endsWith(".webp")
          : asset.filename.endsWith(".svg");
    if (!extensionMatchesMime) throw new Error(`Расширение файла ${asset.filename} не совпадает с MIME-типом ${asset.mimeType}`);
    filenames.add(asset.filename);
    if (asset.mimeType === "image/svg+xml") {
      if (source || manifest.expected.format !== "image/svg+xml" || manifest.expected.width === undefined || manifest.expected.height === undefined) {
        throw new Error("SVG допустим только как результат задания с полным векторным профилем");
      }
      const svgMetrics = inspectSvg(bytes, {
        width: manifest.expected.width,
        height: manifest.expected.height,
        ...(manifest.expected.viewBox ? { viewBox: manifest.expected.viewBox } : {}),
        ...(manifest.expected.requiredGroups ? { requiredGroups: manifest.expected.requiredGroups } : {}),
        ...(manifest.expected.defaultVisibleGroup ? { defaultVisibleGroup: manifest.expected.defaultVisibleGroup } : {}),
      });
      return {
        filename: asset.filename, path: resolve(directory, asset.filename), sha256: asset.sha256,
        width: svgMetrics.width, height: svgMetrics.height, mimeType: "image/svg+xml", svgMetrics, bytes,
      };
    }
    const metrics = await (source || manifest.expected.width === undefined || manifest.expected.height === undefined
      ? inspectRaster(bytes)
      : validateRaster(bytes, {
        format: manifest.expected.format === "image/png" ? "PNG" : "WebP",
        width: manifest.expected.width,
        height: manifest.expected.height,
        alpha: manifest.expected.alpha ?? false,
      }));
    const expectedFormat = asset.mimeType === "image/png" ? "png" : asset.mimeType === "image/jpeg" ? "jpeg" : "webp";
    if (metrics.format !== expectedFormat) throw new Error(`Файл ${asset.filename} не соответствует MIME-типу`);
    if (manifest.expected.width && !source && metrics.width !== manifest.expected.width) throw new Error("Ширина растра не совпадает с брифом");
    if (manifest.expected.height && !source && metrics.height !== manifest.expected.height) throw new Error("Высота растра не совпадает с брифом");
    if (!source && manifest.expected.alpha === true && (!metrics.hasAlpha || metrics.cornerAlpha.some(
      /** Проверяет прозрачность каждого угла целевого файла. */
      (alpha) => alpha !== 0,
    ))) throw new Error("Профиль требует прозрачные углы и alpha-канал");
    if (!source && manifest.expected.alpha === false && metrics.nonOpaquePixels !== 0) throw new Error("Непрозрачный профиль содержит прозрачные пиксели");
    const path = resolve(directory, asset.filename);
    return {
      filename: asset.filename, path, sha256: asset.sha256, width: metrics.width, height: metrics.height,
      hasAlpha: metrics.hasAlpha, pages: metrics.pages, mimeType: asset.mimeType,
      rasterMetrics: metrics, bytes,
    };
  };
  const assets = await Promise.all(response.assets.map(
    /** Подготавливает каждый принятый файл. */
    (asset) => prepareAsset(asset),
  ));
  const responseSourceAssets = [...response.sourceAssets];
  if (manifest.operation === "edit" && manifest.inputs[0] && !response.parentAsset) {
    const parent = manifest.inputs[0];
    const extension = parent.mimeType === "image/jpeg" ? "jpg" : parent.mimeType === "image/webp" ? "webp" : "png";
    response.parentAsset = { id: parent.id, filename: `parent-original.${extension}`, mimeType: parent.mimeType, sha256: parent.sha256 };
  }
  if (response.parentAsset && manifest.operation === "edit") {
    const parent = manifest.inputs.find(
      /** Сверяет ссылку с исходником из манифеста. */
      (input) => input.id === response.parentAsset?.id,
    );
    if (!parent || parent.sha256 !== response.parentAsset.sha256 || parent.mimeType !== response.parentAsset.mimeType) {
      throw new Error("Исходник результата правки не совпадает с зарегистрированным входом");
    }
    if (!responseSourceAssets.some(
      /** Проверяет, что оригинал ещё не приложен поставщиком. */
      (asset) => asset.filename === response.parentAsset?.filename,
    )) {
      responseSourceAssets.push({
        filename: response.parentAsset.filename,
        dataBase64: parent.dataBase64,
        sha256: parent.sha256,
        mimeType: parent.mimeType,
      });
    }
  }
  const sourceAssets = await Promise.all(responseSourceAssets.map(
    /** Подготавливает исходник до нормализации. */
    (asset) => prepareAsset(asset, true),
  ));
  for (const transform of response.transformations) {
    if (!sourceAssets.some(
      /** Проверяет сохранение исходного файла, на который ссылается преобразование. */
      (asset) => asset.filename === transform.sourceFilename,
    ) || !assets.some(
      /** Проверяет сохранение целевого файла, на который ссылается преобразование. */
      (asset) => asset.filename === transform.outputFilename,
    )) {
      throw new Error("Запись преобразования не ссылается на сохранённые исходный и принятый файлы");
    }
    if (transform.alphaMismatchPixels !== 0 || transform.alphaBoundsDeltaPx !== 0) throw new Error("Преобразование изменило альфа-границу");
  }
  const publicAssets: PublicExecutionAsset[] = assets.map(function omitBinaryBytes(asset) {
    const { bytes: _bytes, ...metadata } = asset;
    return metadata;
  });
  const publicSourceAssets: PublicRasterAsset[] = sourceAssets.map(function omitSourceBytes(asset) {
    if (asset.mimeType === "image/svg+xml") throw new Error("SVG не может быть исходным raster-файлом направленной правки");
    const { bytes: _bytes, ...metadata } = asset;
    return metadata;
  });
  /** Записываем проверенные исходники и результаты только после подготовки метаданных. */
  const pendingFiles = [...sourceAssets, ...assets];
  if (pendingFiles.length) await mkdir(directory, { recursive: true });
  /** Откат вправе удалить только файлы, созданные этим импортом. */
  const createdFiles: string[] = [];
  try {
    for (const asset of pendingFiles) {
      /** Эксклюзивное создание отличает новый файл от существующего с тем же именем. */
      let file: FileHandle;
      try {
        file = await open(asset.path, "wx");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        /** Ранее сохранённый файл можно использовать только при совпадении байтов. */
        const saved = await readFile(asset.path);
        if (sha256(saved) !== asset.sha256) throw new Error(`В каталоге результата уже есть другой файл ${asset.filename}`);
        continue;
      }
      // При нехватке места на диске даже первая запись может оставить неполный файл.
      createdFiles.push(asset.path);
      try {
        await file.writeFile(asset.bytes);
      } finally {
        await file.close();
      }
    }
    return store.acceptExecutionResult(response.attemptId, responseHash, {
      ...response, assets: publicAssets, sourceAssets: publicSourceAssets,
      ...(response.parentAsset ? { parentAsset: {
        ...response.parentAsset,
        path: resolve(directory, response.parentAsset.filename),
      } } : {}),
    });
  } catch (error) {
    /** Дожидаемся всех удалений до запуска следующего импорта в этой очереди. */
    const cleanup = await Promise.allSettled(createdFiles.map(
      /** Удаляет новый файл после ошибки записи или отказа базы данных. */
      (path) => rm(path, { force: true }),
    ));
    for (const result of cleanup) {
      if (result.status === "rejected") {
        throw new AggregateError([error, result.reason], "Не удалось полностью удалить файлы отклонённого импорта");
      }
    }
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
  const referenced = store.listAcceptedExecutionAssetPaths(dataDirectory);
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
