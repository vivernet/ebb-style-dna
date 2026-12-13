import { createStudio, studioInfo } from "./studio.js";
import { randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { lstat, mkdir, open, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { analyzeReferenceCatalog, createReferenceDraft } from "./reference-analysis.js";
import { getReferenceCatalogId, readReferenceCatalog, referenceCatalogSchema } from "./reference-catalog.js";
import { analyzeScreenshots } from "./reference-study.js";
import { EditorStore, type EditorRevision, type SaveRevisionResult } from "./editor-store.js";
import { acquireDataDirectoryLock } from "./data-directory-lock.js";
import { editorPage } from "./editor-page.js";
import { assetStudyPage } from "./asset-study-page.js";
import { assetStudyRatingSchema, authorizeAndStartAssetStudy, prepareAssetStudy } from "./asset-study.js";
import { describePassport } from "./operations.js";
import { stylePassportSchema, type StylePassport } from "./style.js";
import { createExecutionManifest, enqueueExecution, importExecutionResponse, recoverInterruptedExecutions, resolveExecutionAssetPath, sha256, type ExecutionManifest } from "./execution.js";
import { runOpenAiAttempt, reconcileOpenAiAttempt } from "./openai-adapter.js";
import { openAiCredentials, type OpenAiCredentialManager } from "./openai-credentials.js";
import { recolorSvgElement, renderSvgGroup, type SvgExpectation } from "./svg-assets.js";

/** Параметры локального браузерного сервиса. */
export interface EditorServerOptions {
  /** Каталог SQLite, экспортов и локальных черновиков. */
  dataDirectory: string;
  /** TCP порт, доступный только на loopback. */
  port: number;
  /** Менеджер секретов; подмена нужна изолированным тестам. */
  credentials?: OpenAiCredentialManager;
}

/** Сервер редактора и метод его безопасного завершения. */
export interface EditorServerHandle {
  /** Фактический порт, на котором слушает сервер. */
  port: number;
  /** Закрывает HTTP сервер и SQLite соединение. */
  close: () => Promise<void>;
}

/** Поля браузерной формы создания пустого паспорта. */
interface CreateStyleRequest {
  /** Отображаемое имя стиля. */
  title?: string;
  /** Устойчивый идентификатор стиля. */
  styleId?: string;
  /** Категория создаваемого брифа. */
  category?: string;
  /** Новый объект, к которому относится бриф. */
  subject?: string;
}

/** Поля запуска анализа выбранного набора plan-2. */
interface AnalyzeRequest {
  /** Идентификатор импортированного каталога. */
  catalogId?: string;
  /** Локальный анализ, фикстура либо внешний HTTP-анализатор. */
  mode?: "local" | "fixture" | "http";
  /** Получатель внешней передачи изображений. */
  recipient?: string;
  /** Явное согласие на отправку этому получателю. */
  confirmTransfer?: boolean;
}

/** Форма сохранения паспорта с номером исходной редакции. */
interface SavePassportRequest {
  /** Редакция, которую читал пользователь перед вводом правки. */
  baseRevision?: number;
  /** Версия формы, которую читал пользователь перед вводом правки. */
  baseVersion?: number;
  /** Паспорт после изменения формы. */
  passport?: unknown;
  /** Неизменяемый снимок паспорта, который редактировал пользователь. */
  basePassport?: unknown;
}

/** Запрос утверждения черновой редакции. */
interface ApproveRequest {
  /** Редакция для утверждения. */
  revision?: number;
  /** Версия формы, которую пользователь просмотрел перед утверждением. */
  baseVersion?: number;
}

/** Поля создания задания из утверждённого паспорта. */
interface CreateJobRequest {
  /** Утверждённая редакция паспорта. */
  revision?: number;
  /** ID брифа в выбранном паспорте. */
  briefId?: string;
  /** Канал выполнения после создания задания. */
  mode?: "agent" | "openai";
  /** Тип операции над источниками. */
  operation?: "analysis" | "generation" | "edit";
  /** ID локального исходника для правки. */
  sourceId?: string;
  /** Конкретное изменение выбранного исходника. */
  editInstruction?: string;
  /** Получатель, которому пользователь разрешает передачу. */
  recipient?: string;
  /** Явное подтверждение передачи выбранных изображений. */
  confirmTransfer?: boolean;
}

/** Запрос на добавление манифеста в очередь исполнения. */
interface CreateExecutionRequest {
  /** Проверяемый манифест попытки. */
  manifest?: unknown;
  /** Канал выполнения. */
  mode?: "agent" | "openai";
  /** Получатель, явно подтверждённый пользователем. */
  confirmedRecipient?: string;
}

/** Запрос на сохранение ошибки внешнего агента. */
interface FailExecutionRequest {
  /** Безопасная диагностическая формулировка без секретов. */
  errorMessage?: string;
}

/** Запрос на изменение цвета одной именованной детали SVG. */
interface RecolorSvgRequest {
  /** ID детали, объявленный в проверенном SVG. */
  elementId?: string;
  /** SVG-атрибут цвета, который нужно изменить. */
  attribute?: "fill" | "stroke";
  /** Новый непрозрачный цвет в формате `#RRGGBB`. */
  color?: string;
}

/** Список структурных полей проверенного SVG. */
interface StoredSvgMetrics {
  /** Ширина холста. */
  width: number;
  /** Высота холста. */
  height: number;
  /** viewBox исходного документа. */
  viewBox: string;
  /** Все уникальные ID элементов. */
  ids: string[];
  /** ID именованных групп. */
  groups: string[];
  /** Цветовые свойства, которые редактор может менять. */
  editableElements: StoredSvgEditableElement[];
}

/** Редактируемые свойства одного элемента SVG. */
interface StoredSvgEditableElement {
  /** ID элемента. */
  id: string;
  /** Поддерживает ли элемент перекраску fill. */
  fill: boolean;
  /** Поддерживает ли элемент перекраску stroke. */
  stroke: boolean;
}

/** Идентификатор и хэш исходного SVG для производной версии. */
interface StoredSvgParent {
  /** Имя исходного файла. */
  filename: string;
  /** SHA-256 исходных байтов. */
  sha256: string;
}

/** Цветовая операция, применённая к производной версии SVG. */
interface StoredSvgEditOperation {
  /** ID изменённого элемента. */
  elementId: string;
  /** Изменённый атрибут цвета. */
  attribute: "fill" | "stroke";
  /** Сохранённое значение цвета. */
  color: string;
}

/** Сохранённый файл результата, доступный через защищённый локальный маршрут. */
interface StoredResultAsset {
  /** Безопасное имя локального растрового или векторного файла. */
  filename?: string;
  /** Абсолютный путь файла в каталоге данных. */
  path?: string;
  /** SHA-256 исходных байтов. */
  sha256?: string;
  /** Фактическая ширина в пикселях. */
  width?: number;
  /** Фактическая высота в пикселях. */
  height?: number;
  /** Наличие альфа-канала. */
  hasAlpha?: boolean;
  /** MIME-тип фактического файла результата. */
  mimeType?: "image/png" | "image/jpeg" | "image/webp" | "image/svg+xml";
  /** Количество кадров или страниц. */
  pages?: number;
  /** Измеренные метрики растровых каналов. */
  rasterMetrics?: unknown;
  /** Проверенные структурные метрики векторного файла. */
  svgMetrics?: StoredSvgMetrics;
  /** Ссылка на исходный SVG для производной версии. */
  derivedFrom?: StoredSvgParent;
  /** Направленная операция, создавшая эту версию. */
  editOperation?: StoredSvgEditOperation;
}

/** Сохранённая копия исходника, зарегистрированного для правки. */
interface StoredParentAsset extends StoredResultAsset {
  /** ID доверенного исходника в каталоге референсов. */
  id?: string;
}

/** Файлы, связанные с принятым ответом. */
interface StoredExecutionResult {
  /** Графические ассеты исполнителя. */
  assets?: StoredResultAsset[];
  /** Исходные ассеты, преобразованные в принятый формат. */
  sourceAssets?: StoredResultAsset[];
  /** Проверенная копия исходника, переданного для правки. */
  parentAsset?: StoredParentAsset;
  /** Описание перекодирования от ответа провайдера к принятому файлу. */
  transformations?: StoredResultTransformation[];
}

/** Безопасные технические метрики растрового преобразования. */
interface StoredResultTransformation {
  /** Имя исходного ответа. */
  sourceFilename: string;
  /** Имя принятого результата. */
  outputFilename: string;
  /** Описание локальных операций. */
  description: string;
  /** Число изменённых alpha-пикселей. */
  alphaMismatchPixels: number;
  /** Максимальный сдвиг alpha-границы. */
  alphaBoundsDeltaPx: number;
}

/** Публичные параметры исполнения, доступные в отчёте после раскрытия. */
interface StoredExecutionResultWithMetadata extends StoredExecutionResult {
  /** Модель и параметры без секретов или исходных байтов. */
  executionMetadata?: unknown;
}

/** Отдельное подтверждение владельца для запуска внешнего пилота. */
interface StudyAuthorizationRequest {
  /** Подтверждает осознанный запуск серии из 48 генераций. */
  confirm48ImageRun?: boolean;
}

/** Отдельное подтверждение владельца для раскрытия условий. */
interface StudyRevealRequest {
  /** Разрешает показать закрытое соответствие после оценок. */
  confirmReveal?: boolean;
}

/** Подтверждение вручную закрыть сломанную попытку как заблокированную. */
interface StudyBlockRequest {
  /** Явное решение владельца прекратить сверку попытки. */
  confirmBlock?: boolean;
  /** Причина блокировки без закрытых полей исследования. */
  reason?: string;
}

/** Источник каталога после явного выбора для новой попытки. */
interface ExecutionSourceInput {
  /** Стабильный ID референса. */
  id: string;
  /** Проверенный MIME-тип. */
  mimeType: "image/png" | "image/jpeg" | "image/webp";
  /** Проверенные байты в base64. */
  dataBase64: string;
  /** SHA-256 исходных байтов. */
  sha256: string;
  /** Получатель, указанный пользователем. */
  recipient: string;
  /** Подтверждённое разрешение передачи. */
  transferAllowed: true;
}

/** Делит текст приёмки на оцениваемые предложения или строки. */
const splitBriefAcceptance = (acceptance?: string): string[] => (acceptance ?? "").split(/\n+|;\s*|(?<=[.!?])\s+/u).map(
  /** Обрезает пробелы вокруг одного условия приёмки. */
  (item) => item.trim(),
).filter(
  /** Исключает пустые строки и разделители. */
  Boolean,
);

/** Подготавливает безопасную браузерную проекцию попытки без исходных байтов. */
const sanitizeExecutionAttempt = (attempt: import("./editor-store.js").ExecutionAttempt): import("./editor-store.js").ExecutionAttempt => {
  const manifest = attempt.manifest as ExecutionManifest;
  const safeManifest = { ...manifest, inputs: manifest.inputs.map(function removeImageBytes(input) {
    const { dataBase64: _data, ...safeInput } = input;
    return safeInput;
  }) };
  const result = attempt.result as StoredExecutionResult | undefined;
  /** Убирает локальный путь из сериализуемой ссылки на исходник. */
  const safeParentAsset = (asset: StoredParentAsset): Omit<StoredParentAsset, "path"> => {
    const { path: _path, ...safeAsset } = asset;
    return safeAsset;
  };
  const safeResult = result ? {
    ...result,
    assets: result.assets?.map(function removeLocalPath(asset) {
      const { path: _path, ...safeAsset } = asset;
      return safeAsset;
    }),
    sourceAssets: result.sourceAssets?.map(function removeSourcePath(asset) {
      const { path: _path, ...safeAsset } = asset;
      return safeAsset;
    }),
    ...(result.parentAsset ? { parentAsset: safeParentAsset(result.parentAsset) } : {}),
  } : undefined;
  return { ...attempt, manifest: safeManifest, ...(safeResult ? { result: safeResult } : {}) };
};

/** Форма разрешения конфликта редактирования. */
interface ResolveConflictRequest {
  /** Выбранная или объединённая пользователем модель паспорта. */
  passport?: unknown;
  /** Редакция, показанная пользователю при открытии конфликта. */
  baseRevision?: number;
  /** Версия формы, показанная пользователю при открытии конфликта. */
  baseVersion?: number;
}

/** Безопасные данные референса, которые допускается показывать в браузере. */
interface BrowserReference {
  /** Локальный стабильный ID референса. */
  id: string;
  /** SHA-256 исходных байтов. */
  sha256: string;
  /** Категория источника. */
  category?: string;
}

/** Наблюдение анализа без исходного пути и лицензионных метаданных. */
interface BrowserObservation {
  /** ID правила, если наблюдение было сопоставлено с ним. */
  ruleId?: string;
  /** Текст интерпретации. */
  text: string;
  /** Состояние достаточности наблюдения. */
  status: string;
  /** Тип наблюдения студии. */
  kind?: string;
  /** ID связанных референсов. */
  referenceIds: string[];
  /** ID наблюдения для сопоставления противоречий. */
  id?: string;
  /** Название нормализованного признака. */
  feature?: string;
  /** Значение признака. */
  value?: string;
  /** Метод анализа. */
  method?: string;
  /** Противоречащие ID наблюдений. */
  conflictIds?: string[];
  /** Область применения правила. */
  scope?: string;
}

/** Локальная evidence-проекция без абсолютных путей и разрешений. */
interface BrowserAnalysis {
  /** Версия контракта локальной записи. */
  analysisVersion?: number;
  /** Идентификатор стиля. */
  styleId: string;
  /** Безопасная проекция референсов. */
  references: BrowserReference[];
  /** Наблюдения, нужные редактору. */
  observations: BrowserObservation[];
  /** Объект, зарезервированный до анализа. */
  reservedSubject: string;
  /** Результат визуальной интерпретации. */
  analysisStatus?: string;
  /** Причина отсутствия визуального анализа. */
  analysisNote?: string;
}

/** Условия одного референса для показа перед внешней передачей. */
interface BrowserConsentReference {
  /** Стабильный ID изображения. */
  id: string;
  /** Разрешает ли владелец условий внешнюю передачу. */
  externalAnalysisAllowed: boolean;
  /** Текст условий использования без локального абсолютного пути. */
  usageTerms: string;
}

/** Каталог с данными, необходимыми для браузерного выбора и согласия. */
interface BrowserCatalog {
  /** Стабильный ID набора. */
  id: string;
  /** ID стиля каталога. */
  styleId: string;
  /** Объект, зарезервированный при импорте. */
  reservedSubject: string;
  /** Количество изображений набора. */
  count: number;
  /** Категории объектов в наборе. */
  categories: string[];
  /** Условия передачи для каждого изображения. */
  references: BrowserConsentReference[];
}

/** Максимальный размер JSON запроса от формы редактора. */
const MAX_BODY_BYTES = 2 * 1024 * 1024;
/** Максимальное число байтов исходного JSON-паспорта при импорте. */
const MAX_PASSPORT_IMPORT_BYTES = 1024 * 1024;
/** Предел локального запроса, который может содержать явно разрешённые изображения. */
const MAX_IMAGE_BODY_BYTES = 32 * 1024 * 1024;

/**
 * Подготавливает папку экспорта до создания задания или записи паспорта.
 * @param dataDirectory Корневой каталог локальной базы редактора.
 * @returns Путь к собственной папке экспорта, без перехода по ссылке.
 * @throws Ошибка, если каталог недоступен либо вместо него обнаружена ссылка.
 */
async function prepareExportDirectory(dataDirectory: string): Promise<string> {
  /** Папка для паспортов, описаний и манифестов заданий. */
  const directory = resolve(dataDirectory, "exports");
  await mkdir(directory, { recursive: true });
  if (!(await lstat(directory)).isDirectory()) throw new Error("Папка exports не должна быть ссылкой");
  return directory;
}

/**
 * Заменяет обычный файл целиком, не открывая прежний путь на запись.
 * @param directory Проверенный каталог экспорта.
 * @param filename Имя файла без каталогов.
 * @param content Текст экспорта в UTF-8.
 * @throws Ошибка при недопустимом назначении или сбое записи.
 */
async function writeExport(directory: string, filename: string, content: string): Promise<void> {
  /** Экспорт разрешён только непосредственно в папку приложения. */
  const target = resolve(directory, filename);
  if (dirname(target) !== directory) throw new Error("Недопустимое имя файла экспорта");
  /** Отсутствие файла нормально при первом экспорте. Иные ошибки оставляем вызывающему коду. */
  const existing = await lstat(target).catch(
    /** Сама ссылка, включая ссылку на удалённый файл, видна через lstat. */
    (error: NodeJS.ErrnoException) => { if (error.code !== "ENOENT") throw error; },
  );
  if (existing && (!existing.isFile() || existing.nlink > 1)) throw new Error("Файл экспорта не должен быть ссылкой");
  /** Для параллельных скачиваний используются независимые временные файлы. */
  const temporary = resolve(directory, `.export-${randomBytes(16).toString("hex")}.tmp`);
  /** Эксклюзивное создание исключает запись в чужой файл при совпадении временных имён. */
  const file = await open(temporary, "wx", 0o600);
  try {
    try { await file.writeFile(content, "utf8"); }
    finally { await file.close(); }
    await rename(temporary, target);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

/** Возвращает JSON-ответ с явно указанным UTF-8 типом. */
const sendJson = (response: ServerResponse, status: number, value: unknown): void => {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  response.end(`${JSON.stringify(value)}\n`);
};

/** Удаляет абсолютные пути пользователя из ошибок, показываемых в браузере. */
const redactLocalPaths = (message: string): string => message
  .replace(/(['"])(?:[A-Za-z]:\\|\/)[^'"]+\1/gu, "'[локальный путь]'")
  .replace(/(?:[A-Za-z]:\\|\/)[^\s'"]+/gu, "[локальный путь]");

/** Читает ограниченное по размеру JSON тело запроса. */
const readJsonBody = async (request: IncomingMessage, maxBytes = MAX_BODY_BYTES): Promise<unknown> => {
  /** Буферы в пределах ограниченного размера тела. */
  const chunks: Buffer[] = [];
  /** Общее число полученных байтов, включая отброшенный избыток. */
  let bytes = 0;
  for await (const chunk of request) {
    /** Очередная порция данных локального запроса. */
    const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    bytes += data.length;
    if (bytes <= maxBytes) chunks.push(data);
  }
  if (bytes > maxBytes) throw new Error(`Тело запроса превышает ${Math.round(maxBytes / (1024 * 1024))} МБ`);
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  } catch (error) {
    throw new Error(`Некорректный JSON запроса: ${error instanceof Error ? error.message : String(error)}`);
  }
};

/** Проверяет заголовки браузера и временный токен от DNS rebinding и чужих страниц. */
const isSameLocalOrigin = (request: IncomingMessage, token: string, port: number): boolean => {
  const host = request.headers.host;
  if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) return false;
  const origin = request.headers.origin;
  if (origin && origin !== `http://${host}`) return false;
  return request.headers["x-ebb-token"] === token;
};

/** Требует точный loopback Host, обязательный same-origin Origin и токен. */
const isStrictLocalOrigin = (request: IncomingMessage, token: string, port: number): boolean => {
  /** Host браузерного запроса должен указывать на ожидаемый loopback-порт. */
  const credentialsHost = request.headers.host;
  return (credentialsHost === `127.0.0.1:${port}` || credentialsHost === `localhost:${port}`)
    && request.headers.origin === `http://${credentialsHost}`
    && request.headers["x-ebb-token"] === token;
};

/** Создаёт минимальный допустимый паспорт для выбранного стиля и категории. */
const makeEmptyPassport = (styleId: string, category: "symbol" | "character" | "environment" | "ui", subject: string): StylePassport => stylePassportSchema.parse({
  schemaVersion: "0.1-draft",
  styleId,
  revision: 1,
  rules: [],
  briefs: [{
    id: `brief-${randomBytes(6).toString("hex")}`,
    category,
    subject,
    profile: { format: "PNG", width: 512, height: 512, background: "transparent" },
  }],
});

/** Удаляет локальные пути, происхождение, лицензии и разрешения передачи из ответа браузеру. */
const sanitizeAnalysis = (input: unknown): BrowserAnalysis | null => {
  if (!input || typeof input !== "object") return null;
  const analysis = input as Record<string, unknown>;
  const references = Array.isArray(analysis.references) ? analysis.references as Array<Record<string, unknown>> : [];
  const observations = Array.isArray(analysis.observations) ? analysis.observations as Array<Record<string, unknown>> : [];
  return {
    ...(typeof analysis.analysisVersion === "number" ? { analysisVersion: analysis.analysisVersion } : {}),
    styleId: typeof analysis.styleId === "string" ? redactLocalPaths(analysis.styleId) : "",
    references: references.flatMap(
      /** Оставляет только идентификатор, checksum и отображаемые метаданные. */
      (reference) => typeof reference.id === "string" && typeof reference.sha256 === "string"
      ? [{
          id: reference.id,
          sha256: reference.sha256,
          ...(typeof reference.category === "string" ? { category: reference.category } : {}),
        }]
      : [],
    ),
    observations: observations.flatMap(
      /** Оставляет поля наблюдения, нужные для связи основания с правилом. */
      (observation) => typeof observation.text === "string" && typeof observation.status === "string"
      ? [{
          text: redactLocalPaths(observation.text),
          status: observation.status,
          ...(typeof observation.kind === "string" && ["visual","metric","hypothesis","unknown","conflict"].includes(observation.kind) ? { kind: observation.kind } : {}),
          referenceIds: Array.isArray(observation.referenceIds) ? observation.referenceIds.filter(
            /** Убирает некорректные значения из массива ID. */
            (id): id is string => typeof id === "string",
          ) : [],
          ...(typeof observation.ruleId === "string" ? { ruleId: observation.ruleId } : {}),
          ...(typeof observation.id === "string" ? { id: observation.id } : {}),
          ...(typeof observation.feature === "string" ? { feature: redactLocalPaths(observation.feature) } : {}),
          ...(typeof observation.value === "string" ? { value: redactLocalPaths(observation.value) } : {}),
          ...(typeof observation.method === "string" ? { method: redactLocalPaths(observation.method) } : {}),
          ...(Array.isArray(observation.conflictIds) ? { conflictIds: observation.conflictIds.filter(
            /** Сохраняет только строковые идентификаторы связанных противоречий. */
            (id): id is string => typeof id === "string",
          ) } : {}),
          ...(typeof observation.scope === "string" ? { scope: observation.scope } : {}),
        }]
      : [],
    ),
    reservedSubject: typeof analysis.reservedSubject === "string" ? redactLocalPaths(analysis.reservedSubject) : "",
    ...(typeof analysis.analysisStatus === "string" ? { analysisStatus: analysis.analysisStatus } : {}),
    ...(typeof analysis.analysisNote === "string" ? { analysisNote: redactLocalPaths(analysis.analysisNote) } : {}),
  };
};

/** Формирует безопасный для браузера снимок редакции. */
const sanitizeRevision = (revision: EditorRevision): EditorRevision => ({
  ...revision,
  analysis: sanitizeAnalysis(revision.analysis),
  ...(studioInfo(revision.analysis) ? { studio: studioInfo(revision.analysis) } : {}),
});

/** Убирает локальные пути из результата сохранения и актуальной редакции конфликта. */
const sanitizeSaveResult = (result: SaveRevisionResult): SaveRevisionResult => result.kind === "saved"
  ? { kind: "saved", revision: sanitizeRevision(result.revision) }
  : { ...result, current: sanitizeRevision(result.current) };

/**
 * Запускает локальный HTTP сервер с API редактора и безопасным доступом к данным.
 * @param options Каталог данных и порт сервера.
 * @returns Адрес локального сервера и функцию завершения работы.
 * @throws Ошибка файловой системы или занятый порт.
 */
export const startEditorServer = async (options: EditorServerOptions): Promise<EditorServerHandle> => {
  const dataDirectory = resolve(options.dataDirectory);
  await mkdir(dataDirectory, { recursive: true });
  const dataLock = await acquireDataDirectoryLock(dataDirectory, "локальный редактор");
  let store: EditorStore;
  try {
    store = new EditorStore(dataDirectory);
    await recoverInterruptedExecutions(store, dataDirectory);
  } catch (error) {
    await dataLock.release();
    throw error;
  }
  const token = randomBytes(24).toString("hex");
  /** Выбранный менеджер ключей; тесты могут передать изолированное хранилище. */
  const credentials = options.credentials ?? openAiCredentials;
  /** Явное согласие на ключ процесса действует только в рамках этой сессии. */
  let environmentKeyConsent = false;
  /** Состояние мастера изолировано внутри сессии локального приложения. */
  const studio = createStudio(store, /** Получает ключ только при согласии. */ async () => (await credentials.resolve(environmentKeyConsent)).key);
  let boundPort = options.port;
  const server: Server = createServer(
    /** Проверяет маршрут и выполняет локальную операцию интерфейса. */
    async (request, response) => {
    const address = request.url ?? "/";
    const url = new URL(address, `http://${request.headers.host ?? "127.0.0.1"}`);
    try {
      if (request.method === "GET" && url.pathname === "/health") {
        sendJson(response, 200, { status: "ok" });
        return;
      }
      if (request.method === "GET" && url.pathname === "/") {
        response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
        response.end(editorPage(token));
        return;
      }
      if (request.method === "GET" && url.pathname === "/studies") {
        response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
        response.end(assetStudyPage(token));
        return;
      }
      if (url.pathname.startsWith("/api/credentials/")) {
        if (request.method !== "POST" || !isStrictLocalOrigin(request, token, boundPort)) {
          sendJson(response, 403, { error: "Управление ключом разрешено только из этой локальной сессии" });
          return;
        }
        /** Операция из ограниченного набора маршрутов учётных данных. */
        const action = url.pathname.slice("/api/credentials/".length);
        if (action === "status") {
          sendJson(response, 200, { ...(await credentials.status()), environmentKeyConsent });
          return;
        }
        if (action === "save") {
          /** Тело запроса на сохранение ключа, без его записи в журнал. */
          const body = await readJsonBody(request, 8192) as {
            /** Секрет, который будет передан в macOS Keychain. */
            key?: unknown;
          };
          if (typeof body.key !== "string") throw new Error("Укажите API key");
          await credentials.save(body.key);
          environmentKeyConsent = false;
          sendJson(response, 200, { ...(await credentials.status()), environmentKeyConsent });
          return;
        }
        if (action === "delete") {
          await credentials.delete();
          sendJson(response, 200, { ...(await credentials.status()), environmentKeyConsent });
          return;
        }
        if (action === "environment-consent") {
          /** Тело с явным подтверждением использования ключа из окружения. */
          const body = await readJsonBody(request, 1024) as {
            /** Явный ответ пользователя на применение переменной окружения. */
            confirm?: unknown;
          };
          if (body.confirm === true) {
            /** Проверка наличия ключа до фиксации согласия на его использование. */
            const status = await credentials.status();
            if (!status.environmentKeyAvailable) throw new Error("OPENAI_API_KEY отсутствует в окружении этого процесса");
            environmentKeyConsent = true;
          } else {
            environmentKeyConsent = false;
          }
          sendJson(response, 200, { ...(await credentials.status()), environmentKeyConsent });
          return;
        }
        sendJson(response, 404, { error: "Неизвестная операция с учётными данными" });
        return;
      }
      if (!isSameLocalOrigin(request, token, boundPort)) {
        sendJson(response, 403, { error: "Локальная сессия истекла или запрос пришёл с другого источника" });
        return;
      }
      if (request.method === "POST" && url.pathname.startsWith("/api/studio/")) {
        if (!isStrictLocalOrigin(request, token, boundPort)) {
          sendJson(response, 403, { error: "Откройте мастер в локальном приложении" });
          return;
        }
        /** Анализ и явная передача принимают вложения, подтверждение паспорта — только параметры. */
        const action = url.pathname.slice("/api/studio/".length);
        const body = await readJsonBody(request, ["inspect", "vision"].includes(action) ? MAX_IMAGE_BODY_BYTES : MAX_BODY_BYTES);
        sendJson(response, 200, await studio(action, body));
        return;
      }
      const executionMatch = url.pathname.match(/^\/api\/executions\/([^/]+)(?:\/(import|run|cancel|reconcile|start|fail))?$/u);
      const studiesMatch = url.pathname.match(/^\/api\/studies(?:\/([^/]+)(?:\/(.*))?)?$/u);
      const assetMatch = url.pathname.match(/^\/api\/executions\/([^/]+)\/assets\/([\w.-]+\.(?:png|jpe?g|webp|svg))$/u);
      const svgRecolorMatch = url.pathname.match(/^\/api\/executions\/([^/]+)\/assets\/([\w.-]+\.svg)\/recolor$/u);
      if (request.method === "GET" && assetMatch) {
        const assetAttemptId = decodeURIComponent(assetMatch[1] ?? "");
        if (store.isExecutionAttemptHidden(assetAttemptId)) { sendJson(response, 404, { error: "Файл результата не найден" }); return; }
        const attempt = store.getExecutionAttempt(assetAttemptId);
        const filename = assetMatch[2] ?? "";
        const result = attempt?.result as StoredExecutionResult | undefined;
        const asset = [...(result?.assets ?? []), ...(result?.sourceAssets ?? []), ...(result?.parentAsset ? [result.parentAsset] : [])].find(
          /** Ищет файл, перечисленный в принятом результате этой попытки. */
          (item) => item.filename === filename && item.path,
        );
        if (!asset?.path) { sendJson(response, 404, { error: "Файл результата не найден" }); return; }
        const sourceBytes = await readFile(resolveExecutionAssetPath(dataDirectory, assetAttemptId, asset));
        let outputBytes = sourceBytes;
        const isSvg = asset.mimeType === "image/svg+xml" || filename.endsWith(".svg");
        const visibleGroup = url.searchParams.get("visibleGroup");
        if (visibleGroup) {
          if (!isSvg || !attempt) { sendJson(response, 400, { error: "Переключение групп доступно только для SVG" }); return; }
          const manifest = attempt.manifest as ExecutionManifest;
          const expectation: SvgExpectation = {
            width: manifest.expected.width ?? asset.width ?? 0,
            height: manifest.expected.height ?? asset.height ?? 0,
            ...(manifest.expected.viewBox ? { viewBox: manifest.expected.viewBox } : {}),
            ...(manifest.expected.requiredGroups ? { requiredGroups: manifest.expected.requiredGroups } : {}),
            ...(manifest.expected.defaultVisibleGroup ? { defaultVisibleGroup: manifest.expected.defaultVisibleGroup } : {}),
          };
          outputBytes = Buffer.from(renderSvgGroup(sourceBytes, expectation, visibleGroup));
        }
        response.writeHead(200, {
          "content-type": asset.mimeType ?? (filename.endsWith(".webp") ? "image/webp" : isSvg ? "image/svg+xml" : "image/png"),
          "cache-control": "no-store",
          "x-content-type-options": "nosniff",
          ...(isSvg ? { "content-security-policy": "default-src 'none'; script-src 'none'; style-src 'none'; sandbox" } : {}),
        });
        response.end(outputBytes);
        return;
      }
      if (request.method === "POST" && svgRecolorMatch) {
        const attemptId = decodeURIComponent(svgRecolorMatch[1] ?? "");
        if (store.isExecutionAttemptHidden(attemptId)) { sendJson(response, 404, { error: "Файл результата не найден" }); return; }
        const attempt = store.getExecutionAttempt(attemptId);
        const filename = decodeURIComponent(svgRecolorMatch[2] ?? "");
        const result = attempt?.result as StoredExecutionResult | undefined;
        const original = result?.assets?.find(
          /** Разрешает редактирование только принятого SVG-файла этой попытки. */
          (asset) => asset.filename === filename && asset.mimeType === "image/svg+xml" && asset.path,
        );
        if (!attempt || attempt.status !== "succeeded" || !original?.path || !original.sha256) {
          sendJson(response, 404, { error: "Исходный SVG не найден" }); return;
        }
        const body = await readJsonBody(request) as RecolorSvgRequest;
        if (typeof body.elementId !== "string" || !body.elementId || (body.attribute !== "fill" && body.attribute !== "stroke") || typeof body.color !== "string" || !body.color) {
          throw new Error("Укажите ID, атрибут fill/stroke и цвет #RRGGBB");
        }
        const manifest = attempt.manifest as ExecutionManifest;
        if (manifest.expected.format !== "image/svg+xml" || manifest.expected.width === undefined || manifest.expected.height === undefined) {
          throw new Error("Для результата не сохранён полный SVG-профиль");
        }
        const expectation: SvgExpectation = {
          width: manifest.expected.width,
          height: manifest.expected.height,
          ...(manifest.expected.viewBox ? { viewBox: manifest.expected.viewBox } : {}),
          ...(manifest.expected.requiredGroups ? { requiredGroups: manifest.expected.requiredGroups } : {}),
          ...(manifest.expected.defaultVisibleGroup ? { defaultVisibleGroup: manifest.expected.defaultVisibleGroup } : {}),
        };
        const originalBytes = await readFile(resolveExecutionAssetPath(dataDirectory, attemptId, original));
        if (sha256(originalBytes) !== original.sha256) throw new Error("Контрольная сумма исходного SVG не совпадает");
        const derivedBytes = recolorSvgElement(originalBytes, expectation, body.elementId, body.attribute, body.color);
        const derivedFilename = `${filename.slice(0, -4)}-edited-${randomBytes(5).toString("hex")}.svg`;
        const derivedPath = resolve(dataDirectory, "results", attemptId, derivedFilename);
        await writeFile(derivedPath, derivedBytes, { flag: "wx" });
        try {
          const updated = store.appendDerivedExecutionAsset(attemptId, filename, original.sha256, {
            filename: derivedFilename,
            path: derivedPath,
            sha256: sha256(derivedBytes),
            width: manifest.expected.width,
            height: manifest.expected.height,
            mimeType: "image/svg+xml",
            ...(original.svgMetrics ? { svgMetrics: original.svgMetrics } : {}),
            derivedFrom: { filename, sha256: original.sha256 },
            editOperation: { elementId: body.elementId, attribute: body.attribute, color: body.color.toLowerCase() },
          });
          sendJson(response, 201, { attempt: sanitizeExecutionAttempt(updated), asset: { filename: derivedFilename, sha256: sha256(derivedBytes) } });
        } catch (error) {
          await rm(derivedPath, { force: true });
          throw error;
        }
        return;
      }
      if (studiesMatch) {
        const studyId = studiesMatch[1] ? decodeURIComponent(studiesMatch[1]) : "";
        const action = studiesMatch[2] ?? "";
        if (request.method === "GET" && !studyId) {
          const styleId = url.searchParams.get("styleId");
          if (!styleId) throw new Error("Укажите styleId для списка исследований");
          sendJson(response, 200, { studies: store.listAssetStudies(styleId) });
          return;
        }
        if (request.method === "POST" && !studyId) {
          const result = await prepareAssetStudy(store, await readJsonBody(request));
          sendJson(response, 201, result);
          return;
        }
        const study = store.getAssetStudy(studyId);
        if (!study) { sendJson(response, 404, { error: "Исследование не найдено" }); return; }
        const slots = store.listAssetStudySlots(studyId);
        const revision = store.getRevision(study.styleId, study.revision);
        if (!revision) throw new Error("Редакция исследования не найдена");
        /** Проецирует принятые файлы без локальных путей и служебных ID попытки.
         * @param slot Внутренний слот исследования.
         * @returns Метаданные файла и закрытый маршрут выдачи через случайный ID.
         */
        const safeAssets = (slot: typeof slots[number]) => {
          const result = slot.result as StoredExecutionResultWithMetadata | undefined;
          return (result?.assets ?? []).filter(
            /** Исключает файлы без проверяемого имени или SHA-256. */
            (asset) => asset.filename && asset.sha256,
          ).map(
            /** Возвращает безопасные метаданные и маршрут по случайному ID. */
            (asset) => ({
            filename: asset.filename,
            mimeType: asset.mimeType ?? (asset.filename?.endsWith(".webp") ? "image/webp" : "image/png"),
            width: asset.width,
            height: asset.height,
            sha256: asset.sha256,
            rasterMetrics: asset.rasterMetrics,
            url: `/api/studies/${encodeURIComponent(studyId)}/assets/${encodeURIComponent(slot.blindId)}/${encodeURIComponent(asset.filename ?? "")}`,
          }),
          );
        };
        if (request.method === "GET" && action === "blind") {
          const publicStudy = { id: study.id, createdAt: study.createdAt, authorizedAt: study.authorizedAt, revealedAt: study.revealedAt };
          const blindSlots = slots.map(
            /** Формирует безопасный пакет карточки, не включая условие и промпт. */
            (slot) => {
            const brief = revision.passport.briefs.find(
              /** Находит бриф, чтобы показать общие для всех условий критерии. */
              (item) => item.id === slot.briefId,
            );
            if (!brief) throw new Error("Бриф слота исследования больше недоступен");
            return {
              blindId: slot.blindId,
              category: slot.category,
              subject: slot.subject,
              acceptance: brief.acceptance,
              acceptanceCriteria: splitBriefAcceptance(brief.acceptance),
              profile: brief.profile,
              transformations: (slot.result as StoredExecutionResultWithMetadata | undefined)?.transformations ?? [],
              rules: revision.passport.rules.filter(
                /** Оставляет общие и применимые к категории правила. */
                (rule) => rule.scope === "all" || rule.scope === slot.category,
              ).map(
                /** Убирает из оценочного пакета поля правила, не нужные оценщику. */
                (rule) => ({ id: rule.id, text: rule.text }),
              ),
              status: slot.status,
              statusNote: slot.statusNote,
              assets: safeAssets(slot),
              rating: slot.rating,
            };
          });
          sendJson(response, 200, { study: publicStudy, slots: blindSlots });
          return;
        }
        if (request.method === "GET" && action.startsWith("assets/")) {
          const [, blindId, filename] = action.split("/");
          const slot = slots.find(
            /** Сопоставляет случайный публичный ID с закрытой строкой базы. */
            (item) => item.blindId === decodeURIComponent(blindId ?? ""),
          );
          if (!slot || !filename || !/^[\w.-]+\.(?:png|webp)$/u.test(decodeURIComponent(filename))) {
            sendJson(response, 404, { error: "Слепой файл не найден" });
            return;
          }
          const result = slot.result as StoredExecutionResult | undefined;
          const asset = result?.assets?.find(
            /** Выбирает только принятый файл этого слота. */
            (item) => item.filename === decodeURIComponent(filename) && item.path,
          );
          if (!asset?.path) { sendJson(response, 404, { error: "Результат слота ещё недоступен" }); return; }
          const bytes = await readFile(resolveExecutionAssetPath(dataDirectory, slot.attemptId, asset));
          response.writeHead(200, { "content-type": asset.mimeType ?? (filename.endsWith(".webp") ? "image/webp" : "image/png"), "cache-control": "no-store" });
          response.end(bytes);
          return;
        }
        if (request.method === "POST" && action === "authorize") {
          const body = await readJsonBody(request) as StudyAuthorizationRequest;
          if (body.confirm48ImageRun !== true) throw new Error("Подтвердите отдельно запуск внешней серии из 48 изображений");
          /** Ключ разрешается только после отдельного подтверждения серии. */
          const apiKey = (await credentials.resolve(environmentKeyConsent)).key;
          const result = authorizeAndStartAssetStudy(store, dataDirectory, studyId, apiKey);
          sendJson(response, 200, result);
          return;
        }
        if (request.method === "POST" && action.startsWith("reconcile/")) {
          if (!study.authorizedAt || study.revealedAt) throw new Error("Сверка доступна только для разрешённого исследования до раскрытия");
          const blindId = decodeURIComponent(action.slice("reconcile/".length));
          const slot = slots.find(
            /** Находит слот только по случайному ID оценщика. */
            (item) => item.blindId === blindId,
          );
          if (!slot || slot.status !== "needs-reconciliation") throw new Error("Для этого слепого слота нет внешнего ответа для сверки");
          const attempt = store.getExecutionAttempt(slot.attemptId);
          if (!attempt || attempt.mode !== "openai") throw new Error("Сверка недоступна для слота");
          /** Ключ нужен для сверки уже созданной внешней попытки. */
          const apiKey = (await credentials.resolve(environmentKeyConsent)).key;
          const reconciled = await reconcileOpenAiAttempt(store, dataDirectory, attempt, apiKey);
          sendJson(response, 200, { status: reconciled.status });
          return;
        }
        if (request.method === "POST" && action.startsWith("block/")) {
          if (study.revealedAt) throw new Error("Исследование уже раскрыто");
          const blindId = decodeURIComponent(action.slice("block/".length));
          const slot = slots.find(
            /** Находит слот по случайному ID для явного ручного закрытия. */
            (item) => item.blindId === blindId,
          );
          const body = await readJsonBody(request) as StudyBlockRequest;
          if (!slot || slot.status !== "needs-reconciliation" || body.confirmBlock !== true) {
            throw new Error("Подтвердите ручное закрытие только слота, ожидающего сверки");
          }
          store.blockAssetStudySlot(slot.id, body.reason?.trim() || "BLOCKED: владелец прекратил сверку внешнего вызова");
          sendJson(response, 200, { status: "blocked" });
          return;
        }
        if (request.method === "POST" && action.startsWith("ratings/")) {
          const blindId = decodeURIComponent(action.slice("ratings/".length));
          const slot = slots.find(
            /** Находит внутренний слот по случайному ID оценщика. */
            (item) => item.blindId === blindId,
          );
          if (!slot) throw new Error("Слепой слот не найден");
          const brief = revision.passport.briefs.find(
            /** Загружает критерии того же утверждённого брифа. */
            (item) => item.id === slot.briefId,
          );
          if (!brief) throw new Error("Бриф слота исследования не найден");
          const rating = assetStudyRatingSchema.parse(await readJsonBody(request));
          const expectedBrief = ["subject", ...splitBriefAcceptance(brief.acceptance).map(
            /** Создаёт стабильный ID условия для оценки этого брифа. */
            (_criterion, index) => `acceptance-${index + 1}`,
          )].sort();
          const receivedBrief = rating.briefScores.map(
            /** Собирает ID критериев из оценки клиента. */
            (item) => item.criterionId,
          ).sort();
          const expectedRules = revision.passport.rules.filter(
            /** Находит применимые ID правил паспорта. */
            (rule) => rule.scope === "all" || rule.scope === slot.category,
          ).map(
            /** Собирает стабильные ID правил для проверки полноты оценки. */
            (rule) => rule.id,
          ).sort();
          const receivedRules = rating.ruleScores.map(
            /** Собирает ID правил из оценки клиента. */
            (item) => item.ruleId,
          ).sort();
          if (JSON.stringify(expectedBrief) !== JSON.stringify(receivedBrief) || JSON.stringify(expectedRules) !== JSON.stringify(receivedRules)) {
            throw new Error("Оценка должна включать каждый пункт брифа и все применимые ID правил ровно один раз");
          }
          store.saveAssetStudyRating(slot.id, rating);
          sendJson(response, 200, { saved: true });
          return;
        }
        if (request.method === "POST" && action === "reveal") {
          const body = await readJsonBody(request) as StudyRevealRequest;
          if (body.confirmReveal !== true) throw new Error("Подтвердите раскрытие условий исследования");
          sendJson(response, 200, { study: store.revealAssetStudy(studyId) });
          return;
        }
        if (request.method === "GET" && action === "report") {
          if (!study.revealedAt) throw new Error("Условия остаются скрытыми до фиксации оценок и решения владельца");
          const reportSlots = slots.map(
            /** Формирует отчёт, раскрываемый только после завершения оценки. */
            (slot) => {
            const result = slot.result as StoredExecutionResultWithMetadata | undefined;
            return {
              blindId: slot.blindId, condition: slot.condition, category: slot.category, subject: slot.subject,
              briefId: slot.briefId, replicate: slot.replicate, prompt: slot.prompt, status: slot.status,
              statusNote: slot.statusNote, rating: slot.rating, assets: safeAssets(slot),
              executionMetadata: result?.executionMetadata,
            };
          });
          sendJson(response, 200, { study, slots: reportSlots });
          return;
        }
      }
      if (request.method === "POST" && url.pathname === "/api/executions") {
        const body = await readJsonBody(request, MAX_IMAGE_BODY_BYTES) as CreateExecutionRequest;
        if (!body.manifest || !["agent", "openai"].includes(String(body.mode))) throw new Error("Укажите манифест и способ исполнения agent или openai");
        const attempt = await enqueueExecution(store, body.manifest, body.mode as "agent" | "openai", body.confirmedRecipient, process.cwd());
        sendJson(response, 201, { attempt });
        return;
      }
      if (executionMatch) {
        const attemptId = decodeURIComponent(executionMatch[1] ?? "");
        if (store.isExecutionAttemptHidden(attemptId)) { sendJson(response, 404, { error: "Попытка не найдена" }); return; }
        const action = executionMatch[2] ?? "";
        if (request.method === "GET" && !action) {
          const attempt = store.getExecutionAttempt(attemptId);
          if (!attempt) { sendJson(response, 404, { error: "Попытка не найдена" }); return; }
          sendJson(response, 200, { attempt });
          return;
        }
        if (request.method === "POST" && action === "import") {
          /** Ответ должен относиться к той же видимой попытке, что и адрес запроса. */
          const body = await readJsonBody(request, MAX_IMAGE_BODY_BYTES);
          if (!body || typeof body !== "object" || !("attemptId" in body) || body.attemptId !== attemptId) {
            throw new Error("ID попытки в ответе не совпадает с адресом импорта");
          }
          /** Общий импорт проверяет остальные поля и сохраняет результат. */
          const result = await importExecutionResponse(store, dataDirectory, body);
          sendJson(response, 200, { attempt: result });
          return;
        }
        if (request.method === "POST" && action === "run") {
          const attempt = store.getExecutionAttempt(attemptId);
          if (!attempt || attempt.mode !== "openai") throw new Error("Попытка OpenAI не найдена");
          /** Ключ разрешается перед запуском конкретной попытки. */
          const apiKey = (await credentials.resolve(environmentKeyConsent)).key;
          const result = await runOpenAiAttempt(store, dataDirectory, attempt, apiKey);
          sendJson(response, 200, { attempt: result });
          return;
        }
        if (request.method === "POST" && action === "reconcile") {
          const attempt = store.getExecutionAttempt(attemptId);
          if (!attempt || attempt.mode !== "openai") throw new Error("Попытка OpenAI не найдена");
          /** Ключ разрешается перед сверкой результата конкретной попытки. */
          const apiKey = (await credentials.resolve(environmentKeyConsent)).key;
          const result = await reconcileOpenAiAttempt(store, dataDirectory, attempt, apiKey);
          sendJson(response, 200, { attempt: result });
          return;
        }
        if (request.method === "POST" && action === "start") {
          const attempt = store.getExecutionAttempt(attemptId);
          if (!attempt || attempt.mode !== "agent" || !store.claimAgentAttempt(attemptId)) throw new Error("Внешняя попытка уже запущена или закрыта");
          sendJson(response, 200, { attempt: store.getExecutionAttempt(attemptId) });
          return;
        }
        if (request.method === "POST" && action === "fail") {
          const body = await readJsonBody(request) as FailExecutionRequest;
          if (!body.errorMessage || !store.failExecutionAttempt(attemptId, body.errorMessage)) throw new Error("Нельзя завершить попытку с этой ошибкой");
          sendJson(response, 200, { attempt: store.getExecutionAttempt(attemptId) });
          return;
        }
        if (request.method === "POST" && action === "cancel") {
          const attempt = store.getExecutionAttempt(attemptId);
          if (!attempt) { sendJson(response, 404, { error: "Попытка не найдена" }); return; }
          if (!store.cancelQueuedExecutionAttempt(attemptId)) throw new Error("Отменить можно только ожидающую попытку");
          sendJson(response, 200, { attempt: store.getExecutionAttempt(attemptId) });
          return;
        }
      }
      if (request.method === "GET" && url.pathname === "/api/library") {
        const catalog = await readReferenceCatalog(process.cwd());
        const references: BrowserCatalog[] = catalog.references.length ? [{
          id: getReferenceCatalogId(catalog),
          styleId: catalog.styleId,
          reservedSubject: catalog.reservedSubject,
          count: catalog.references.length,
          categories: [...new Set(catalog.references.map(
            /** Собирает категории, представленные в выбранном наборе. */
            (reference) => reference.category,
          ))],
          references: catalog.references.map(
            /** Добавляет условия внешней передачи без исходного пути. */
            (reference) => ({
              id: reference.id,
              externalAnalysisAllowed: reference.externalAnalysisAllowed,
              usageTerms: redactLocalPaths(reference.usageTerms),
            }),
          ),
        }] : [];
        sendJson(response, 200, {
          styles: store.listStyles().map(
            /** Удаляет локальные пути анализа из карточек библиотеки. */
            (style) => ({ ...style, latest: sanitizeRevision(style.latest) }),
          ),
          catalogs: references,
        });
        return;
      }
      if (request.method === "POST" && (url.pathname === "/api/reference-study" || url.pathname === "/api/reference-study/create")) {
        /** Только отдельный маршрут создания разрешает запись нового паспорта. */
        const create = url.pathname === "/api/reference-study/create";
        /** Повторный расчёт по исходным кадрам исключает подмену предложений из предварительного просмотра. */
        const { preview, draft } = await analyzeScreenshots(await readJsonBody(request, MAX_IMAGE_BODY_BYTES), create);
        if (!create) {
          sendJson(response, 200, { preview });
          return;
        }
        if (!draft) throw new Error("Не удалось подготовить черновик по скриншотам");
        if (store.listRevisions(draft.passport.styleId).length) throw new Error("Стиль с таким ID уже существует");
        /** Хранилище записывает паспорт и локальные основания одной транзакцией. */
        const revision = store.createStyle(draft.title, draft.passport, draft.analysis);
        sendJson(response, 201, { revision: sanitizeRevision(revision) });
        return;
      }
      if (request.method === "POST" && url.pathname === "/api/styles/import") {
        /** Проверенный паспорт из выбранного файла без передачи пути. */
        const passport = stylePassportSchema.parse(await readJsonBody(request, MAX_PASSPORT_IMPORT_BYTES));
        if (store.listStyles().some(
          /** Не допускает перезапись существующего стиля с тем же ID. */
          (style) => style.styleId === passport.styleId,
        )) throw new Error("Стиль с таким ID уже существует");
        sendJson(response, 201, { revision: sanitizeRevision(store.createStyle(passport.styleId, passport)) });
        return;
      }
      if (request.method === "POST" && url.pathname === "/api/styles") {
        const body = await readJsonBody(request) as CreateStyleRequest;
        if (!body.styleId || !body.category || !["symbol", "character", "environment", "ui"].includes(body.category)) {
          sendJson(response, 400, { error: "Укажите ID стиля и допустимую категорию" });
          return;
        }
        const title = body.title?.trim() || body.styleId;
        const passport = makeEmptyPassport(body.styleId, body.category as "symbol" | "character" | "environment" | "ui", body.subject?.trim() || "Новый объект");
        sendJson(response, 201, { revision: store.createStyle(title, passport) });
        return;
      }
      if (request.method === "POST" && url.pathname === "/api/analyze") {
        const body = await readJsonBody(request) as AnalyzeRequest;
        if (!body.catalogId) {
          sendJson(response, 400, { error: "Выберите импортированный набор изображений" });
          return;
        }
        const importedCatalog = referenceCatalogSchema.parse(await readReferenceCatalog(process.cwd()));
        if (getReferenceCatalogId(importedCatalog) !== body.catalogId) throw new Error("Выбранный набор изменился или больше недоступен");
        const localStorage = resolve(dataDirectory, ".ebb-style-dna");
        await mkdir(localStorage, { recursive: true });
        await writeFile(resolve(localStorage, "reference-catalog.json"), `${JSON.stringify(importedCatalog, null, 2)}\n`, "utf8");
        const category = importedCatalog.references[0]?.category ?? "symbol";
        const existing = store.listStyles().find(
          /** Ищет паспорт, которому принадлежит импортированный набор. */
          (style) => style.styleId === importedCatalog.styleId,
        );
        if (!existing) {
          store.createStyle(importedCatalog.styleId, makeEmptyPassport(importedCatalog.styleId, category, importedCatalog.reservedSubject));
        }
        const analysis = await analyzeReferenceCatalog(body.catalogId, body.mode === "local"
          ? { localOnly: true }
          : body.mode === "fixture"
            ? { analyzer: "fixture:plan-2" }
            : { analyzer: "http", ...(body.recipient ? { recipient: body.recipient } : {}), confirmTransfer: body.confirmTransfer === true }, dataDirectory);
        const current = store.listRevisions(importedCatalog.styleId)[0];
        if (!current) throw new Error("Не удалось создать начальную редакцию стиля");
        const manualPath = resolve(localStorage, "editor-base-passport.json");
        const draftPath = resolve(manualPath);
        await writeFile(draftPath, `${JSON.stringify(current.passport, null, 2)}\n`, "utf8");
        const result = await createReferenceDraft(body.catalogId, ".ebb-style-dna/editor-base-passport.json", "editor-drafts", dataDirectory);
        const draftPassport = stylePassportSchema.parse(JSON.parse(await readFile(resolve(dataDirectory, result.passportPath), "utf8")));
        const save = store.saveRevision(importedCatalog.styleId, current.revision, current.version, draftPassport, current.passport, analysis);
        if (save.kind === "conflict") throw new Error("Пока выполнялся анализ, другая форма изменила этот стиль; черновик анализа сохранён отдельно в каталоге данных");
        sendJson(response, 200, { revision: sanitizeRevision(save.revision), analysis: sanitizeAnalysis(analysis) });
        return;
      }
      const styleMatch = url.pathname.match(/^\/api\/styles\/([^/]+)(?:\/(.*))?$/u);
      if (styleMatch) {
        const styleId = decodeURIComponent(styleMatch[1] ?? "");
        const action = styleMatch[2] ?? "";
        const revisionMatch = action.match(/^revision\/(\d+)$/u);
        if (request.method === "GET" && revisionMatch) {
          const revision = store.getRevision(styleId, Number(revisionMatch[1]));
          if (!revision) {
            sendJson(response, 404, { error: "Редакция не найдена" });
            return;
          }
          sendJson(response, 200, { revision: sanitizeRevision(revision) });
          return;
        }
        if (request.method === "GET" && action === "export") {
          const revisionNumber = Number(url.searchParams.get("revision"));
          const format = url.searchParams.get("format");
          const revision = store.getRevision(styleId, revisionNumber);
          if (!revision || (format !== "json" && format !== "md")) {
            sendJson(response, 400, { error: "Укажите существующую редакцию и формат json или md" });
            return;
          }
          if (/[/\\\p{Cc}]/u.test(styleId)) {
            throw new Error("ID стиля для экспорта не должен содержать разделители пути или управляющие символы");
          }
          /** JSON и Markdown строятся из одной сохранённой редакции без локальных оснований. */
          const content = format === "json"
            ? `${JSON.stringify(revision.passport, null, 2)}\n`
            : describePassport(revision.passport);
          /** Проверка папки общая с манифестами и выполняется до записи файла. */
          const exportDirectory = await prepareExportDirectory(dataDirectory);
          /** Для допустимых ID сохраняем привычную замену пробелов и пунктуации. */
          const safeStyleId = styleId.replace(/[^\p{L}\p{N}_.-]+/gu, "_");
          /** Имя включает номер открытой редакции и проверенное выше расширение. */
          const filename = `${safeStyleId}-r${revisionNumber}.${format === "json" ? "json" : "md"}`;
          await writeExport(exportDirectory, filename, content);
          sendJson(response, 200, { content, filename });
          return;
        }
        if (request.method === "GET" && action === "") {
          const revisions = store.listRevisions(styleId);
          if (!revisions.length) {
            sendJson(response, 404, { error: "Стиль не найден" });
            return;
          }
          sendJson(response, 200, {
            revisions: revisions.map(
              /** Проецирует только безопасные поля анализа в ответ браузера. */
              (revision) => sanitizeRevision(revision),
            ),
            jobs: store.listJobs(styleId),
            executionAttempts: store.listJobs(styleId).flatMap(
              /** Собирает историю попыток для заданий открытого стиля. */
              (job) => store.listExecutionAttempts(job.id),
            ).filter(
              /** Не раскрывает попытки слепого исследования через общий API стиля. */
              (attempt) => !store.isExecutionAttemptHidden(attempt.attemptId),
            ).map(
              /** Убирает байты референсов и системные пути из браузерного ответа. */
              (attempt) => sanitizeExecutionAttempt(attempt),
            ),
            conflicts: store.listConflicts(styleId),
          });
          return;
        }
        if (request.method === "PUT" && action === "") {
          const body = await readJsonBody(request) as SavePassportRequest;
          if (!Number.isInteger(body.baseRevision) || !Number.isInteger(body.baseVersion) || !body.basePassport) throw new Error("Не указана базовая версия формы");
          const result = store.saveRevision(styleId, body.baseRevision as number, body.baseVersion as number, body.passport, body.basePassport);
          sendJson(response, 200, sanitizeSaveResult(result));
          return;
        }
        if (request.method === "POST" && action === "approve") {
          const body = await readJsonBody(request) as ApproveRequest;
          if (!Number.isInteger(body.revision) || !Number.isInteger(body.baseVersion)) throw new Error("Укажите редакцию и версию паспорта");
          sendJson(response, 200, { revision: sanitizeRevision(store.approveRevision(styleId, body.revision as number, body.baseVersion as number)) });
          return;
        }
        if (request.method === "POST" && action === "jobs") {
          const body = await readJsonBody(request) as CreateJobRequest;
          if (!Number.isInteger(body.revision) || !body.briefId) throw new Error("Укажите утверждённую редакцию и бриф");
          const revision = store.getRevision(styleId, body.revision as number);
          const brief = revision?.passport.briefs.find(
            /** Находит бриф, сохранённый в утверждённой редакции. */
            (item) => item.id === body.briefId,
          );
          if (!revision || !brief) throw new Error("Утверждённая редакция или бриф не найдены");
          if (brief.profile.format === "SVG" && body.mode === "openai") throw new Error("Прямой OpenAI-адаптер поддерживает PNG/WebP; для SVG выберите внешнего исполнителя");
          /** Ключ берётся для запуска только после выбора режима OpenAI. */
          const openAiApiKey = body.mode === "openai"
            ? (await credentials.resolve(environmentKeyConsent)).key
            : undefined;
          const operation = body.operation ?? "generation";
          let inputs: ExecutionSourceInput[] = [];
          if (operation !== "generation") {
            if (body.confirmTransfer !== true || !body.recipient?.trim()) throw new Error("Подтвердите получателя перед передачей исходных изображений");
            const catalog = await readReferenceCatalog(process.cwd());
            if (catalog.styleId !== styleId) throw new Error("Каталог исходников не относится к выбранному стилю");
            const references = operation === "analysis"
              ? catalog.references.filter(
                /** Выбирает только референсы с разрешением на внешний анализ. */
                (reference) => reference.externalAnalysisAllowed,
              )
              : catalog.references.filter(
                /** Выбирает ровно тот зарегистрированный файл, который запросил пользователь. */
                (reference) => reference.id === body.sourceId,
              );
            if (!references.length) throw new Error(operation === "analysis" ? "Нет референсов с разрешением на внешний анализ" : "Исходник не найден в каталоге");
            if (operation === "edit" && brief.sourceEditAllowed !== true) throw new Error("Бриф не разрешает передачу исходника для правки");
            if (operation === "edit" && !body.editInstruction?.trim()) throw new Error("Укажите конкретное изменение исходника");
            inputs = await Promise.all(references.map(async function createSourceInput(reference) {
              return {
              id: reference.id,
              mimeType: reference.mimeType as "image/png" | "image/jpeg" | "image/webp",
              dataBase64: (await readFile(reference.sourcePath)).toString("base64"),
              sha256: reference.sha256,
              recipient: body.recipient as string,
              transferAllowed: true as const,
              };
            }));
          }
          /** При неподходящей папке экспорта не создаём задание и не ставим его в очередь. */
          const exportDirectory = await prepareExportDirectory(dataDirectory);
          const job = store.createJob(styleId, body.revision as number, body.briefId);
          const prompt = operation === "analysis"
            ? `Проанализируй только стиль и визуальные закономерности переданных референсов. Верни наблюдения с кратким текстом и ссылками на ID входов.\n\n${job.content}`
            : operation === "edit"
              ? `Измени только выбранный зарегистрированный исходник согласно этому указанию: ${body.editInstruction?.trim()}. Сохрани исходник и выдай изменённую версию. Примени также требования брифа.\n\n${job.content}`
              : job.content;
          const manifest = createExecutionManifest({
            jobId: job.id,
            styleId,
            revision: revision.revision,
            passportVersion: revision.version,
            operation,
            briefId: brief.id,
            prompt,
            inputs,
            expected: {
              format: brief.profile.format === "PNG" ? "image/png" : brief.profile.format === "WebP" ? "image/webp" : "image/svg+xml",
              width: brief.profile.width,
              height: brief.profile.height,
              alpha: brief.profile.format === "SVG" ? undefined : brief.profile.background === "transparent",
              ...(brief.profile.viewBox ? { viewBox: brief.profile.viewBox } : {}),
              ...(brief.profile.requiredGroups ? { requiredGroups: brief.profile.requiredGroups } : {}),
              ...(brief.profile.defaultVisibleGroup ? { defaultVisibleGroup: brief.profile.defaultVisibleGroup } : {}),
            },
          });
          const attempt = await enqueueExecution(store, manifest, body.mode === "openai" ? "openai" : "agent", body.recipient, process.cwd());
          await writeExport(exportDirectory, `${job.id}.json`, `${JSON.stringify(manifest, null, 2)}\n`);
          if (attempt.mode === "openai" && openAiApiKey) {
            void runOpenAiAttempt(store, dataDirectory, attempt, openAiApiKey).catch(
              /** Ошибка сохранена в попытке и показывается через очередь. */
              () => undefined,
            );
          }
          sendJson(response, 201, { job, attempt, manifest });
          return;
        }
        const resolveMatch = action.match(/^conflicts\/([^/]+)\/resolve$/u);
        if (request.method === "POST" && resolveMatch) {
          const body = await readJsonBody(request) as ResolveConflictRequest;
          if (!Number.isInteger(body.baseRevision) || !Number.isInteger(body.baseVersion)) throw new Error("Укажите текущую редакцию для разрешения конфликта");
          sendJson(response, 201, { revision: sanitizeRevision(store.resolveConflict(
            decodeURIComponent(resolveMatch[1] ?? ""), body.baseRevision as number, body.baseVersion as number, body.passport,
          )) });
          return;
        }
      }
      sendJson(response, 404, { error: "Маршрут не найден" });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      sendJson(response, 400, { error: redactLocalPaths(message) });
    }
  });
  try {
    await new Promise<void>(
      /** Ожидает успешного старта HTTP-сокета или сообщает системную ошибку. */
      (resolvePromise, reject) => {
      server.once("error", reject);
      server.listen(options.port, "127.0.0.1", /** Разрешает запросы после успешной привязки порта. */ () => {
        server.removeListener("error", reject);
        resolvePromise();
      });
    });
  } catch (error) {
    store.close();
    await dataLock.release();
    throw error;
  }
  const boundAddress = server.address();
  boundPort = boundAddress && typeof boundAddress !== "string" ? boundAddress.port : options.port;
  return {
    port: boundPort,
    /** Останавливает сервер до закрытия базы данных. */
    close: async () => {
      try {
        await new Promise<void>(
          /** Ждёт завершения активных HTTP ответов. */
          (resolvePromise, reject) => server.close(
            /** Завершает ожидание с результатом системного вызова close. */
            (error) => error ? reject(error) : resolvePromise(),
          ),
        );
        store.close();
      } finally {
        await dataLock.release();
      }
    },
  };
};
