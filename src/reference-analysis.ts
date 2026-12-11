import { createHash } from "node:crypto";
import { lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { validateAnalysisRecord } from "./operations.js";
import {
  getReferenceCatalogId,
  readReferenceCatalog,
  readVerifiedReferenceBytes,
  referenceCatalogSchema,
  type ReferenceCatalog,
  type ReferenceEntry,
} from "./reference-catalog.js";
import {
  analysisRecordSchema,
  stylePassportSchema,
  type StylePassport,
} from "./style.js";

/** Контракт визуального наблюдения, получаемого от анализатора. */
export const visualObservationSchema = z.object({
  /** ID референса, по которому сделано наблюдение. */
  referenceId: z.string().min(1),
  /** Короткое название сравниваемого признака. */
  feature: z.string().min(1),
  /** Наблюдаемое значение признака. */
  value: z.string().min(1),
  /** Область применения будущего правила. */
  scope: z.enum(["all", "symbol", "character", "environment", "ui"]),
  /** Область изображения, на которой основан вывод. */
  region: z.string().min(1),
  /** Метод интерпретации визуального признака. */
  method: z.string().min(1),
  /** Оценка уверенности от 0 до 1. */
  confidence: z.number().min(0).max(1),
});

/** Ответ визуального анализатора по контракту plan-2. */
export const visualAnalysisResponseSchema = z.object({
  /** Версия модели или анализатора, который выполнил запрос. */
  analyzerVersion: z.string().min(1),
  /** Результаты для референсов набора. */
  observations: z.array(visualObservationSchema),
});

/** Параметры запуска анализа набора. */
export interface AnalyzeReferenceOptions {
  /** ID анализатора `fixture:plan-2` или `http`. */
  analyzer?: string;
  /** Требует полностью локальной обработки без внешней отправки. */
  localOnly?: boolean;
  /** Имя получателя внешних изображений, если выбран HTTP-анализатор. */
  recipient?: string;
  /** Подтверждение владельца на передачу этому получателю. */
  confirmTransfer?: boolean;
}

/** Итог создания локального черновика и отчётов. */
export interface DraftReferenceResult {
  /** Путь к JSON паспорту черновой редакции. */
  passportPath: string;
  /** Путь к локальному отчёту Markdown с основаниями. */
  markdownPath: string;
  /** Путь к машинному локальному отчёту и журналу анализа. */
  reportPath: string;
  /** Число правил, добавленных в черновик. */
  proposedRuleCount: number;
  /** Число признаков с противоречивыми значениями. */
  conflictCount: number;
}

/** Структурированная запись предлагаемого правила для локального отчёта. */
const proposedRuleSchema = z.object({
  /** Новый стабильный ID правила. */
  id: z.string(),
  /** Короткий идентификатор признака. */
  feature: z.string(),
  /** Предложенное значение признака. */
  value: z.string(),
  /** Уровень доказательств правила. */
  status: z.enum(["established", "hypothesis"]),
  /** Применимость правила к категории. */
  scope: z.enum(["all", "symbol", "character", "environment", "ui"]),
  /** ID подтверждающих локальных наблюдений. */
  observationIds: z.array(z.string()),
  /** ID исходных референсов для проверки. */
  referenceIds: z.array(z.string()),
});

/** Описание локально выявленного конфликта наблюдений. */
const conflictSchema = z.object({
  /** Идентификатор признака с расходящимися значениями. */
  feature: z.string(),
  /** Область применения признака. */
  scope: z.enum(["all", "symbol", "character", "environment", "ui"]),
  /** Разные наблюдавшиеся значения. */
  values: z.array(z.string()),
  /** ID конфликтующих наблюдений. */
  observationIds: z.array(z.string()),
  /** ID референсов с каждой стороны конфликта. */
  referenceIds: z.array(z.string()),
});

/** Вид сравнения черновика с ручными правилами. */
const comparisonEntrySchema = z.object({
  /** Вид отношения между ручным правилом и новыми наблюдениями. */
  kind: z.enum(["match", "missing", "unsupported-generalization", "conflict", "needs-review"]),
  /** ID ручного или предложенного правила, если он имеется. */
  ruleId: z.string().optional(),
  /** Краткое объяснение результата сравнения. */
  explanation: z.string(),
  /** Релевантные ID наблюдений. */
  observationIds: z.array(z.string()),
  /** Релевантные ID референсов. */
  referenceIds: z.array(z.string()),
});

/** Безопасное представление локальных наблюдений без путей и условий использования. */
const reportAnalysisRecordSchema = z.object({
  /** Версия расширенного контракта plan-2. */
  analysisVersion: z.literal(1),
  /** Стабильный ID стиля. */
  styleId: z.string(),
  /** Только ID, контрольные суммы и категории источников. */
  references: z.array(z.object({
    /** Локальный стабильный ID референса. */
    id: z.string(),
    /** SHA-256 исходных байтов. */
    sha256: z.string(),
    /** Категория изображения. */
    category: z.enum(["symbol", "character", "environment", "ui"]),
  })),
  /** Наблюдения без локальных путей и данных лицензий. */
  observations: analysisRecordSchema.shape.observations,
  /** Новый объект, зарезервированный до анализа. */
  reservedSubject: z.string(),
  /** Выполнена ли визуальная интерпретация набора. */
  analysisStatus: z.enum(["completed", "not-run"]),
  /** Объяснение, почему визуальные наблюдения отсутствуют. */
  analysisNote: z.string().optional(),
});

/** Полный локальный конверт фактического запроса и ответа анализатора. */
const analysisExchangeSchema = z.object({
  /** Версия формы сохранённого обмена. */
  exchangeVersion: z.literal(1),
  /** ID набора, к которому относится сетевой или фикстурный обмен. */
  catalogId: z.string(),
  /** Провайдер, выполнивший анализ. */
  providerId: z.string(),
  /** Версия контракта, по которому передавались данные. */
  contractVersion: z.string(),
  /** Фактическое содержимое запроса без локальных путей и происхождения. */
  request: z.unknown(),
  /** Фактическое содержимое ответа анализатора, если ответ был получен. */
  response: z.unknown().nullable(),
  /** Версия анализатора из ответа или null до получения ответа. */
  analyzerVersion: z.string().nullable(),
  /** Момент получения ответа в UTC. */
  capturedAt: z.string().datetime(),
  /** Состояние отправки и разбора ответа. */
  status: z.enum(["pending", "response-received", "completed", "failed"]),
  /** HTTP статус при получении ответа. */
  httpStatus: z.number().int().optional(),
  /** Диагностика сетевой ошибки или неверного ответа. */
  error: z.string().optional(),
});

/** Полный локальный пакет отчёта, который не передаётся исполнителю. */
const localAnalysisReportSchema = z.object({
  /** Версия формы локального отчёта. */
  reportVersion: z.literal(1),
  /** ID набора, образованный из контрольных сумм. */
  catalogId: z.string(),
  /** Основания анализа в расширенном локальном контракте plan-1. */
  analysis: reportAnalysisRecordSchema,
  /** Паспорт черновой редакции, сериализованный по схеме plan-1. */
  draftPassport: stylePassportSchema,
  /** Правила и их локальные основания. */
  proposedRules: z.array(proposedRuleSchema),
  /** Признаки, которые нельзя свести к одному значению. */
  conflicts: z.array(conflictSchema),
  /** Сопоставление с правилами исходного паспорта. */
  comparison: z.array(comparisonEntrySchema),
  /** Категории без визуальных наблюдений. */
  notEstablishedCategories: z.array(z.enum(["symbol", "character", "environment", "ui"])),
});

/** Возвращает стабильный локальный ID для конкретного наблюдения. */
const createObservationId = (observation: z.infer<typeof visualObservationSchema>): string => {
  const key = [observation.referenceId, observation.feature, observation.value, observation.scope, observation.region, observation.method].join("\u0000");
  return `obs-${createHash("sha256").update(key).digest("hex").slice(0, 20)}`;
};

/** Читает JSON и сообщает относительный путь при повреждённом или недоступном файле. */
const readJsonFile = async (filePath: string, label: string): Promise<unknown> => {
  try {
    return JSON.parse(await readFile(filePath, "utf8"));
  } catch (error) {
    throw new Error(`${label}: ${error instanceof Error ? error.message : String(error)}`);
  }
};

/** Записывает файл через временный путь и атомарную замену. */
const writeJsonAtomic = async (filePath: string, value: unknown, projectRoot = process.cwd()): Promise<void> => {
  const resolvedRoot = await realpath(resolve(projectRoot));
  await mkdir(dirname(filePath), { recursive: true });
  const targetDirectory = await realpath(dirname(filePath));
  const relativeDirectory = relative(resolvedRoot, targetDirectory);
  if (relativeDirectory === ".." || relativeDirectory.startsWith(`..${sep}`) || isAbsolute(relativeDirectory)) {
    throw new Error("Выходной каталог не должен вести за пределы проекта");
  }
  const resolvedFilePath = resolve(targetDirectory, basename(filePath));
  const temporaryPath = `${resolvedFilePath}.tmp-${process.pid}`;
  await writeFile(temporaryPath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  await rename(temporaryPath, resolvedFilePath);
};

/** Подготовленный текстовый файл атомарной публикации. */
interface AtomicOutputFile {
  /** Абсолютный целевой путь внутри подготовленного каталога. */
  path: string;
  /** Полное содержимое файла в UTF-8. */
  contents: string;
}

/** Резервная копия целевого файла до публикации нового набора. */
interface AtomicOutputBackup {
  /** Окончательный путь, который будет восстановлен при сбое. */
  target: string;
  /** Временный путь резервной копии в staging-каталоге. */
  backup: string;
}

/** Подготавливает и публикует связанный набор файлов с откатом при сбое замены. */
const writeFileSetAtomically = async (
  files: AtomicOutputFile[],
): Promise<void> => {
  if (files.length === 0) return;
  const outputDirectory = dirname(files[0]!.path);
  if (files.some(
    /** Проверяет общий каталог для всех связанных выходов. */
    (file) => dirname(file.path) !== outputDirectory,
  )) {
    throw new Error("Связанные выходные файлы должны находиться в одном каталоге");
  }
  const stagingDirectory = await mkdtemp(join(outputDirectory, ".ebb-style-stage-"));
  const stagedPaths = files.map(
    /** Создаёт временное имя, не меняя публичные цели до полной подготовки. */
    (file) => join(stagingDirectory, basename(file.path)),
  );
  const backups: AtomicOutputBackup[] = [];
  const published: string[] = [];
  try {
    for (const [index, file] of files.entries()) {
      await writeFile(stagedPaths[index]!, file.contents, "utf8");
    }
    for (const file of files) {
      try {
        const existing = await lstat(file.path);
        if (!existing.isFile()) throw new Error(`Выходной путь уже существует и не является обычным файлом: ${file.path}`);
      } catch (error) {
        if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
      }
    }
    for (const [index, file] of files.entries()) {
      try {
        await lstat(file.path);
        const backup = join(stagingDirectory, `backup-${index}`);
        await rename(file.path, backup);
        backups.push({ target: file.path, backup });
      } catch (error) {
        if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
      }
    }
    for (const [index, file] of files.entries()) {
      await rename(stagedPaths[index]!, file.path);
      published.push(file.path);
    }
  } catch (error) {
    await Promise.all(published.map(
      /** Удаляет только новые файлы, опубликованные этой транзакцией. */
      (target) => rm(target, { force: true }),
    ));
    for (const backup of backups.reverse()) await rename(backup.backup, backup.target);
    throw error;
  } finally {
    await rm(stagingDirectory, { recursive: true, force: true });
  }
};

/** Проверяет существующего предка выходного пути, не создавая каталоги вне проекта. */
const verifyExistingPathAncestor = async (projectRoot: string, targetPath: string): Promise<void> => {
  let candidate = targetPath;
  while (true) {
    try {
      const entry = await lstat(candidate);
      if (entry.isSymbolicLink()) {
        throw new Error("Каталог результатов не должен содержать символические ссылки");
      }
      const canonical = await realpath(candidate);
      const canonicalRelative = relative(projectRoot, canonical);
      if (canonicalRelative === ".." || canonicalRelative.startsWith(`..${sep}`) || isAbsolute(canonicalRelative)) {
        throw new Error("Каталог результатов не должен вести за пределы проекта");
      }
      return;
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
      const parent = dirname(candidate);
      if (parent === candidate) throw new Error("Не удалось определить существующий предок каталога результатов");
      candidate = parent;
    }
  }
};

/** Загружает статический ответ для воспроизводимого синтетического набора. */
const loadFixtureObservations = async (
  catalog: ReferenceCatalog,
  projectRoot: string,
): Promise<z.infer<typeof visualAnalysisResponseSchema>> => {
  /** Fixture из checkout либо его копия внутри автономного runtime bundle. */
  let fixturePath = resolve(projectRoot, "examples/plan-2/visual-observations.json");
  try {
    await lstat(fixturePath);
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
    fixturePath = fileURLToPath(new URL("../examples/plan-2/visual-observations.json", import.meta.url));
  }
  const fixture = z.object({
    /** Версия заранее проверенного синтетического ответа. */
    analyzerVersion: z.string().min(1),
    /** Ответы индексируются по пути референса из локального каталога. */
    references: z.record(z.string(), z.array(visualObservationSchema.omit({ referenceId: true }))),
  }).parse(await readJsonFile(fixturePath, "Синтетический ответ анализатора"));
  const observations = catalog.references.flatMap(
    /** Привязывает ожидаемые признаки к фактическому стабильному ID референса. */
    (reference) => {
      const outputs = fixture.references[reference.subject];
      if (!outputs) throw new Error(`В синтетическом ответе нет предмета ${reference.subject}`);
      return outputs.map(
        /** Добавляет к фикстурному наблюдению ID файла из импортированного каталога. */
        (output) => ({ ...output, referenceId: reference.id }),
      );
    },
  );
  return visualAnalysisResponseSchema.parse({ analyzerVersion: fixture.analyzerVersion, observations });
};

/** Проверяет, что внешний endpoint использует HTTPS или локальный loopback. */
const parseAnalyzerUrl = (value: string): URL => {
  const url = new URL(value);
  const localHost = ["localhost", "127.0.0.1", "::1"].includes(url.hostname);
  if (url.protocol !== "https:" && !(localHost && url.protocol === "http:")) {
    throw new Error("Внешний анализатор должен использовать HTTPS");
  }
  return url;
};

/** Результат HTTP-обмена до преобразования ответа в локальные наблюдения. */
interface HttpAnalysisResult {
  /** Проверенный ответ анализатора по контракту plan-2. */
  response: z.infer<typeof visualAnalysisResponseSchema>;
  /** Фактический JSON запроса, включая base64 исходных файлов. */
  request: unknown;
  /** Неизменённое JSON-тело ответа для локального журнала обмена. */
  rawResponse: unknown;
  /** Запись обмена, ожидающая атомарной фиксации вместе с локальным анализом. */
  exchange: z.infer<typeof analysisExchangeSchema>;
}

/** Отправляет только подтверждённые изображения и минимальные визуальные данные HTTP-анализатору. */
const requestHttpObservations = async (
  catalog: ReferenceCatalog,
  catalogId: string,
  recipient: string,
  projectRoot: string,
): Promise<HttpAnalysisResult> => {
  const endpoint = process.env.EBB_STYLE_ANALYZER_URL;
  if (!endpoint) throw new Error("Задайте EBB_STYLE_ANALYZER_URL для HTTP-анализатора");
  const url = parseAnalyzerUrl(endpoint);
  if (recipient.toLocaleLowerCase("en-US") !== url.host.toLocaleLowerCase("en-US")) {
    throw new Error(`Получатель ${recipient} не совпадает с HTTPS-адресом ${url.host}`);
  }
  const references = await Promise.all(catalog.references.map(
    /** Читает изображение и формирует минимальный внешний запрос без локальных путей. */
    async (reference) => ({
      id: reference.id,
      sha256: reference.sha256,
      category: reference.category,
      mimeType: reference.mimeType,
      imageBase64: (await readVerifiedReferenceBytes(reference)).toString("base64"),
    }),
  ));
  const apiKey = process.env.EBB_STYLE_ANALYZER_API_KEY;
  const request = { contractVersion: "1.0", references };
  const exchangePath = resolve(projectRoot, ".ebb-style-dna/analysis-exchange.json");
  const exchangeBase = {
    exchangeVersion: 1 as const,
    catalogId,
    providerId: "http",
    contractVersion: "1.0",
    request,
    response: null,
    analyzerVersion: null,
    capturedAt: new Date().toISOString(),
    status: "pending" as const,
  };
  await writeJsonAtomic(exchangePath, exchangeBase, projectRoot);
  try {
    const response = await fetch(url, {
      method: "POST",
      redirect: "error",
      headers: {
        "content-type": "application/json",
        "x-ebb-recipient": recipient,
        ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
      },
      body: JSON.stringify(request),
      signal: AbortSignal.timeout(120_000),
    });
    const responseText = await response.text();
    let rawResponse: unknown = responseText;
    try {
      rawResponse = JSON.parse(responseText);
    } catch {
      // Текст тела сохраняется как есть, чтобы не потерять диагностику не-JSON ответа.
    }
    if (!response.ok) {
      const error = `Анализатор ${recipient} ответил HTTP ${response.status}`;
      await writeJsonAtomic(exchangePath, {
        ...exchangeBase,
        response: rawResponse,
        status: "failed",
        httpStatus: response.status,
        error,
      }, projectRoot);
      throw new Error(error);
    }
    const validatedResponse = visualAnalysisResponseSchema.safeParse(rawResponse);
    if (!validatedResponse.success) {
      const error = `Ответ анализатора ${recipient} не соответствует контракту plan-2: ${validatedResponse.error.message}`;
      await writeJsonAtomic(exchangePath, {
        ...exchangeBase,
        response: rawResponse,
        status: "failed",
        httpStatus: response.status,
        error,
      }, projectRoot);
      throw new Error(error);
    }
    const completedExchange = analysisExchangeSchema.parse({
      ...exchangeBase,
      response: rawResponse,
      analyzerVersion: validatedResponse.data.analyzerVersion,
      status: "response-received",
      httpStatus: response.status,
    });
    await writeJsonAtomic(exchangePath, completedExchange, projectRoot);
    return { response: validatedResponse.data, request, rawResponse, exchange: completedExchange };
  } catch (error) {
    try {
      const latest = analysisExchangeSchema.safeParse(JSON.parse(await readFile(exchangePath, "utf8")));
      if (!latest.success || latest.data.status === "pending") {
        await writeJsonAtomic(exchangePath, {
          ...exchangeBase,
          status: "failed",
          error: error instanceof Error ? error.message : String(error),
        }, projectRoot);
      }
    } catch {
      // Исходная ошибка остаётся приоритетной, даже если локальный журнал недоступен.
    }
    throw error;
  }
};

/** Вычисляет уровень подтверждения и ссылки на противоречия для визуальных наблюдений. */
const normalizeObservations = (
  response: z.infer<typeof visualAnalysisResponseSchema>,
  catalog: ReferenceCatalog,
): z.infer<typeof analysisRecordSchema>["observations"] => {
  const references = new Map(catalog.references.map(
    /** Индексирует референсы для проверки ссылок анализатора. */
    (reference) => [reference.id, reference],
  ));
  for (const observation of response.observations) {
    if (!references.has(observation.referenceId)) throw new Error(`Анализатор сослался на неизвестный референс ${observation.referenceId}`);
  }
  const ids = response.observations.map(createObservationId);
  return response.observations.map(
    /** Добавляет статус достаточности и встречные ссылки к каждому выводу модели. */
    (observation, index) => {
    const group = response.observations
      .map(
        /** Сохраняет индекс, чтобы связать противоречащие наблюдения. */
        (candidate, candidateIndex) => ({ candidate, candidateIndex }),
      )
      .filter(
        /** Ограничивает сравнение тем же признаком и областью применения. */
        ({ candidate }) => candidate.feature === observation.feature && candidate.scope === observation.scope,
      );
    const matchingValueReferences = new Set(group
      .filter(
        /** Оставляет наблюдения с тем же значением признака. */
        ({ candidate }) => candidate.value === observation.value,
      )
      .map(
        /** Считает независимые ссылки на одинаковое значение. */
        ({ candidate }) => candidate.referenceId,
      ));
    const matchingSubjects = new Set(group
      .filter(
        /** Выбирает одинаковые значения для сравнения разных предметов. */
        ({ candidate }) => candidate.value === observation.value,
      )
      .map(
        /** Возвращает название предмета или ID при отсутствии метаданных. */
        ({ candidate }) => references.get(candidate.referenceId)?.subject ?? candidate.referenceId,
      ));
    const conflictIds = group
      .filter(
        /** Выбирает обратные наблюдения с другим значением того же признака. */
        ({ candidate }) => candidate.value !== observation.value,
      )
      .map(
        /** Возвращает ID противоположного наблюдения. */
        ({ candidateIndex }) => ids[candidateIndex] as string,
      );
    const status = matchingValueReferences.size >= 2 && matchingSubjects.size >= 2 ? "established" : "hypothesis";
    return {
      id: ids[index] as string,
      ruleId: undefined,
      text: `${observation.feature}: ${observation.value}`,
      status,
      referenceIds: [observation.referenceId],
      feature: observation.feature,
      value: observation.value,
      region: observation.region,
      method: `${observation.method}; ${response.analyzerVersion}`,
      confidence: observation.confidence,
      conflictIds,
      scope: observation.scope,
    };
    },
  );
};

/** Сохраняет локальную запись анализа набора, не меняя переносимый паспорт. */
export const analyzeReferenceCatalog = async (
  catalogId: string,
  options: AnalyzeReferenceOptions,
  projectRootInput = process.cwd(),
): Promise<z.infer<typeof analysisRecordSchema>> => {
  const projectRoot = resolve(projectRootInput);
  const catalog = await readReferenceCatalog(projectRoot);
  if (catalog.references.length === 0 || getReferenceCatalogId(catalog) !== catalogId) {
    throw new Error(`Каталог ${catalogId} не найден или его контрольные суммы изменились`);
  }
  for (const reference of catalog.references) {
    await readVerifiedReferenceBytes(reference);
  }
  let response: z.infer<typeof visualAnalysisResponseSchema> = { analyzerVersion: "local-only", observations: [] };
  let exchange: z.infer<typeof analysisExchangeSchema> | undefined;
  let analysisStatus: "completed" | "not-run" = "not-run";
  let analysisNote = "Визуальный анализ не выполнялся; доступны локальные измерения каталога.";
  const transferApprovals: Array<{
    /** Идентификатор получателя внешнего анализа. */
    recipient: string;
    /** Список референсов, на передачу которых дано разрешение. */
    referenceIds: string[];
    /** Время явного подтверждения передачи. */
    confirmedAt: string;
  }> = [];
  if (!options.localOnly) {
    if (options.analyzer === "fixture:plan-2") {
      response = await loadFixtureObservations(catalog, projectRoot);
      analysisStatus = "completed";
      analysisNote = "";
      exchange = analysisExchangeSchema.parse({
        exchangeVersion: 1,
        catalogId,
        providerId: "fixture:plan-2",
        contractVersion: "1.0",
        request: {
          references: catalog.references.map(
            /** Сохраняет минимальные поля, которыми адресуется синтетический анализ. */
            ({ id, sha256, category, mimeType }) => ({ id, sha256, category, mimeType }),
          ),
        },
        response,
        analyzerVersion: response.analyzerVersion,
        capturedAt: new Date().toISOString(),
        status: "completed",
      });
    } else if (options.analyzer === "http") {
      const recipient = options.recipient?.trim();
      if (!recipient || !options.confirmTransfer) {
        analysisNote = "Внешний визуальный анализ пропущен: требуется указать получателя и подтвердить передачу; локальные измерения сохранены.";
      } else {
        const disallowed = catalog.references.filter(
          /** Оставляет только наборы, чьи условия запрещают внешнюю отправку. */
          (reference) => !reference.externalAnalysisAllowed,
        );
        if (disallowed.length > 0) {
          analysisNote = `Внешний визуальный анализ пропущен: условия запрещают передачу референсов ${disallowed.map(
            /** Перечисляет ID запрещённых для передачи изображений. */
            (reference) => reference.id,
          ).join(", ")}; локальные измерения сохранены.`;
        } else {
          const exchangeResult = await requestHttpObservations(catalog, catalogId, recipient, projectRoot);
          response = exchangeResult.response;
          exchange = exchangeResult.exchange;
          analysisStatus = "completed";
          analysisNote = "";
          transferApprovals.push({
            recipient,
            referenceIds: catalog.references.map(
              /** Сохраняет состав набора, на который получено разрешение. */
              (reference) => reference.id,
            ),
            confirmedAt: new Date().toISOString(),
          });
        }
      }
    } else {
      throw new Error("Выберите --local-only, --analyzer fixture:plan-2 или настроенный --analyzer http");
    }
  }
  const record = analysisRecordSchema.parse({
    analysisVersion: 1,
    styleId: catalog.styleId,
    references: catalog.references,
    observations: normalizeObservations(response, catalog),
    reservedSubject: catalog.reservedSubject,
    analysisStatus,
    ...(analysisNote ? { analysisNote } : {}),
    transferApprovals,
  });
  const recordPath = resolve(projectRoot, ".ebb-style-dna/analysis-record.json");
  if (exchange) {
    const finalizedExchange = analysisExchangeSchema.parse({ ...exchange, status: "completed" });
    await writeFileSetAtomically([
      {
        path: resolve(projectRoot, ".ebb-style-dna/analysis-exchange.json"),
        contents: `${JSON.stringify(finalizedExchange, null, 2)}\n`,
      },
      {
        path: recordPath,
        contents: `${JSON.stringify(record, null, 2)}\n`,
      },
    ]);
  } else {
    await writeJsonAtomic(recordPath, record, projectRoot);
  }
  return record;
};

/** Возвращает устойчивый ID правила, построенный по стилю, области и признаку. */
const createRuleId = (styleId: string, scope: string, feature: string): string => {
  const key = [styleId, scope, feature].join("\u0000");
  return `R-${createHash("sha256").update(key).digest("hex").slice(0, 12)}`;
};

/** Нормализует текст для ограниченного локального сравнения формулировок правил. */
const normalizeWords = (value: string): Set<string> => new Set(
  value.toLocaleLowerCase("ru-RU").replace(/[^\p{L}\p{N}]+/gu, " ").trim().split(/\s+/u)
    .filter(
      /** Исключает короткие частицы и оставляет содержательные слова. */
      (word) => word.length >= 4,
    ),
);

/** Считает совпадение, если формулировки используют хотя бы одно содержательное общее слово. */
const textMentionsFeature = (ruleText: string, feature: string): boolean => {
  const ruleWords = normalizeWords(ruleText);
  return [...normalizeWords(feature)].some(
    /** Ищет хоть одно содержательное совпадение в ручном тексте. */
    (word) => ruleWords.has(word),
  );
};

/** Убирает переносы и экранирует Markdown-синтаксис во внешнем тексте анализатора. */
const escapeMarkdown = (value: string): string => value
  .replace(/[\r\n]+/gu, " ")
  .replace(/[\\`*_{}\[\]()#+.!|<>]/gu, "\\$&");

/** Создаёт локальные записи сопоставления между черновиком и ручными правилами. */
const buildComparison = (
  manualPassport: StylePassport,
  proposedRules: z.infer<typeof proposedRuleSchema>[],
  conflicts: z.infer<typeof conflictSchema>[],
  catalog: ReferenceCatalog,
  observations: z.infer<typeof analysisRecordSchema>["observations"],
): z.infer<typeof comparisonEntrySchema>[] => {
  const comparison: z.infer<typeof comparisonEntrySchema>[] = [];
  const comparedManualRuleIds = new Set<string>();
  for (const conflict of conflicts) {
    const relatedRules = manualPassport.rules.filter(
      /** Находит исходные правила, затронутые конфликтующим признаком. */
      (manualRule) => textMentionsFeature(manualRule.text, conflict.feature),
    );
    const related = relatedRules.length > 0 ? relatedRules : [undefined];
    for (const manualRule of related) {
      if (manualRule) comparedManualRuleIds.add(manualRule.id);
      comparison.push({
        kind: "conflict",
        ...(manualRule ? { ruleId: manualRule.id } : {}),
        explanation: `Наблюдения по признаку «${conflict.feature}» расходятся: ${conflict.values.join(" / ")}. Нужен разбор владельца.`,
        observationIds: conflict.observationIds,
        referenceIds: conflict.referenceIds,
      });
    }
  }
  for (const rule of proposedRules) {
    const matchedRule = manualPassport.rules.find(
      /** Ищет ручное правило, в котором упомянут анализируемый признак. */
      (manualRule) => textMentionsFeature(manualRule.text, rule.feature),
    );
    if (matchedRule) comparedManualRuleIds.add(matchedRule.id);
    comparison.push({
      kind: matchedRule ? "match" : "missing",
      ...(matchedRule ? { ruleId: matchedRule.id } : { ruleId: rule.id }),
      explanation: matchedRule
        ? `Признак «${rule.feature}» встречается в ручном правиле ${matchedRule.id}; значения нужно сверить человеку.`
        : `Признак «${rule.feature}» подтверждён наблюдениями, но в ручном паспорте отдельного правила не найдено.`,
      observationIds: rule.observationIds,
      referenceIds: rule.referenceIds,
    });
  }
  for (const manualRule of manualPassport.rules) {
    const referenceSubjects = catalog.references.filter(
      /** Проверяет, совпадает ли текст ручного правила с названием предмета. */
      (reference) => [...normalizeWords(reference.subject)].some(
        /** Ищет слова предмета в формулировке правила. */
        (word) => normalizeWords(manualRule.text).has(word),
      ),
    );
    if (referenceSubjects.length === 1) {
      const reference = referenceSubjects[0] as ReferenceEntry;
      comparedManualRuleIds.add(manualRule.id);
      comparison.push({
        kind: "unsupported-generalization",
        ruleId: manualRule.id,
        explanation: `Правило ${manualRule.id} упоминает предмет «${reference.subject}», представленный только одним референсом. Проверьте, не стало ли содержание предмета общим стилевым правилом.`,
        observationIds: observations.filter(
          /** Оставляет наблюдения по этому референсу. */
          (item) => item.referenceIds.includes(reference.id),
        ).flatMap(
          /** Сохраняет стабильные ID найденных наблюдений. */
          (item) => item.id ? [item.id] : [],
        ),
        referenceIds: [reference.id],
      });
      continue;
    }
    if (!comparedManualRuleIds.has(manualRule.id)) {
      comparison.push({
        kind: "needs-review",
        ruleId: manualRule.id,
        explanation: `Для ручного правила ${manualRule.id} не нашлось достаточно близких наблюдений; это не подтверждает и не опровергает формулировку. Проверьте вручную.`,
        observationIds: observations.flatMap(
          /** Связывает ручное правило с доступными наблюдениями для проверки. */
          (item) => item.id ? [item.id] : [],
        ),
        referenceIds: catalog.references.map(
          /** Перечисляет весь набор, на котором проверялось правило. */
          (reference) => reference.id,
        ),
      });
    }
  }
  return comparison;
};

/** Формирует Markdown-отчёт с основаниями и явным разделом ручного сравнения. */
const renderAnalysisMarkdown = (
  report: z.infer<typeof localAnalysisReportSchema>,
): string => {
  const lines = [
    `# Черновик анализа: ${escapeMarkdown(report.draftPassport.styleId)}`,
    "",
    `Редакция черновика: ${report.draftPassport.revision}. Каталог: ${report.catalogId}.`,
    "",
    "## Предлагаемые правила",
    "",
  ];
  if (report.proposedRules.length === 0) lines.push("Визуальные правила не сформированы.", "");
  for (const rule of report.proposedRules) {
    lines.push(
      `- **${rule.id}** (${rule.scope}; ${rule.status === "hypothesis" ? "гипотеза" : "поддержано"}): ${escapeMarkdown(rule.feature)} — ${escapeMarkdown(rule.value)}`,
      `  Наблюдения: ${rule.observationIds.join(", ") || "нет"}. Референсы: ${rule.referenceIds.join(", ") || "нет"}.`,
    );
  }
  lines.push("", "## Противоречия", "");
  if (report.conflicts.length === 0) lines.push("Противоречащих наблюдений нет.", "");
  for (const conflict of report.conflicts) {
    lines.push(`- **${escapeMarkdown(conflict.feature)}**: ${conflict.values.map(escapeMarkdown).join(" / ")}.`, `  Наблюдения: ${conflict.observationIds.join(", ")}. Референсы: ${conflict.referenceIds.join(", ")}.`);
  }
  lines.push("", "## Категории без данных", "", report.notEstablishedCategories.length
    ? report.notEstablishedCategories.map(
      /** Перечисляет категории, для которых примеров пока нет. */
      (category) => `- ${category}: не установлено`,
    ).join("\n")
    : "Для всех категорий есть визуальные наблюдения.", "", "## Сравнение с ручным паспортом", "");
  if (report.comparison.length === 0) lines.push("Сравнение не выявило отдельных пунктов.", "");
  for (const entry of report.comparison) {
    lines.push(`- **${entry.kind}**${entry.ruleId ? ` (${entry.ruleId})` : ""}: ${escapeMarkdown(entry.explanation)}`);
    lines.push(`  Наблюдения: ${entry.observationIds.join(", ") || "нет"}. Референсы: ${entry.referenceIds.join(", ") || "нет"}.`);
  }
  lines.push("", "Это локальный отчёт. Для генерации ассета используйте только отдельно проверенный и выбранный паспорт через команду `handoff`.", "");
  return lines.join("\n");
};

/** Создаёт паспорт и локальные отчёты, сопоставленные с ручной редакцией. */
export const createReferenceDraft = async (
  catalogId: string,
  manualPassportPath: string,
  outputDirectoryInput: string,
  projectRootInput = process.cwd(),
): Promise<DraftReferenceResult> => {
  const projectRoot = await realpath(resolve(projectRootInput));
  const catalog = referenceCatalogSchema.parse(await readReferenceCatalog(projectRoot));
  if (getReferenceCatalogId(catalog) !== catalogId) throw new Error(`Каталог ${catalogId} не найден или его контрольные суммы изменились`);
  const manualPassportAbsolutePath = resolve(projectRoot, manualPassportPath);
  const outputDirectory = resolve(projectRoot, outputDirectoryInput);
  const relativeOutput = relative(projectRoot, outputDirectory);
  if (relativeOutput === "" || relativeOutput === ".." || relativeOutput.startsWith(`..${sep}`) || isAbsolute(relativeOutput)) {
    throw new Error("Каталог результатов должен находиться внутри корня проекта");
  }
  const manualInput = await readJsonFile(manualPassportAbsolutePath, "Ручной паспорт");
  const manualPassport = stylePassportSchema.parse(manualInput);
  if (manualPassport.styleId !== catalog.styleId) {
    throw new Error(`styleId ручного паспорта (${manualPassport.styleId}) не совпадает с каталогом (${catalog.styleId})`);
  }
  const recordPath = resolve(projectRoot, ".ebb-style-dna/analysis-record.json");
  const analysis = analysisRecordSchema.parse(await readJsonFile(recordPath, "Локальная запись анализа"));
  if (analysis.styleId !== manualPassport.styleId) throw new Error("styleId локальной записи анализа не совпадает с ручным паспортом");
  const analysisErrors = validateAnalysisRecord(analysis, manualPassport);
  if (analysisErrors.length > 0) throw new Error(analysisErrors.join("\n"));
  const referenceIds = new Set(catalog.references.map(
    /** Индексирует стабильные ID референсов текущего каталога. */
    (reference) => reference.id,
  ));
  if (analysis.references.some(
    /** Находит ссылку на изображение, отсутствующее в текущем каталоге. */
    (reference) => !referenceIds.has(reference.id),
  )) {
    throw new Error("Локальная запись анализа относится к другому составу каталога");
  }

  const observationGroups = new Map<string, NonNullable<typeof analysis.observations[number]>[]>();
  for (const observation of analysis.observations) {
    if (!observation.feature || !observation.value || !observation.scope) continue;
    const key = `${observation.scope}\u0000${observation.feature}`;
    observationGroups.set(key, [...(observationGroups.get(key) ?? []), observation]);
  }
  const proposedRules: z.infer<typeof proposedRuleSchema>[] = [];
  const conflicts: z.infer<typeof conflictSchema>[] = [];
  const generatedRules: StylePassport["rules"] = [];
  const usedRuleIds = new Set(manualPassport.rules.map(
    /** Не допускает повторного использования существующих ID правил. */
    (rule) => rule.id,
  ));
  for (const [, group] of [...observationGroups.entries()].sort(
    /** Сортирует признаки для детерминированного вывода. */
    ([left], [right]) => left.localeCompare(right),
  )) {
    const feature = group[0]?.feature as string;
    const scope = group[0]?.scope as NonNullable<typeof group[number]["scope"]>;
    const values = [...new Set(group.map(
      /** Собирает отдельные значения одного стилевого признака. */
      (observation) => observation.value as string,
    ))].sort();
    const observationIds = group.flatMap(
      /** Сохраняет ID доказательств, связанных с группой. */
      (observation) => observation.id ? [observation.id] : [],
    );
    const sourceReferenceIds = [...new Set(group.flatMap(
      /** Сводит ссылки на референсы без дубликатов. */
      (observation) => observation.referenceIds,
    ))].sort();
    if (values.length > 1 || group.some(
      /** Определяет противоположные наблюдения внутри группы признака. */
      (observation) => (observation.conflictIds?.length ?? 0) > 0,
    )) {
      conflicts.push({
        feature,
        scope,
        values,
        observationIds,
        referenceIds: sourceReferenceIds,
      });
      continue;
    }
    const value = values[0];
    if (!value) continue;
    const sources = catalog.references.filter(
      /** Сопоставляет наблюдения с исходными изображениями. */
      (reference) => sourceReferenceIds.includes(reference.id),
    );
    const distinctSubjects = new Set(sources.map(
      /** Считает независимые предметы, а не только файлы. */
      (reference) => reference.subject,
    ));
    const status = sourceReferenceIds.length >= 2 && distinctSubjects.size >= 2 ? "established" : "hypothesis";
    let ruleId = createRuleId(manualPassport.styleId, scope, feature);
    let suffix = 1;
    while (usedRuleIds.has(ruleId)) {
      ruleId = `${createRuleId(manualPassport.styleId, scope, feature)}-${suffix}`;
      suffix += 1;
    }
    usedRuleIds.add(ruleId);
    const text = `${status === "hypothesis" ? "Гипотеза: " : ""}${feature}: ${value}`;
    generatedRules.push({ id: ruleId, scope, text });
    proposedRules.push({
      id: ruleId,
      feature,
      value,
      status,
      scope,
      observationIds,
      referenceIds: sourceReferenceIds,
    });
  }
  const draftPassport = stylePassportSchema.parse({
    schemaVersion: manualPassport.schemaVersion,
    styleId: manualPassport.styleId,
    revision: manualPassport.revision + 1,
    rules: [...manualPassport.rules, ...generatedRules],
    briefs: manualPassport.briefs,
  });
  const observedCategories = new Set(analysis.observations.flatMap(
    /** Переводит наблюдения в категории имеющих данные референсов. */
    (observation) => {
      const categories = observation.referenceIds.map(
        /** Получает категорию каждого источника наблюдения. */
        (id) => catalog.references.find(
          /** Ищет источник в текущем каталоге. */
          (reference) => reference.id === id,
        )?.category,
      );
      return categories.filter(
        /** Убирает отсутствующие ссылки до построения списка категорий. */
        (category): category is ReferenceEntry["category"] => Boolean(category),
      );
    },
  ));
  const notEstablishedCategories = (["symbol", "character", "environment", "ui"] as const)
    .filter(
      /** Выбирает категории без визуальных наблюдений. */
      (category) => !observedCategories.has(category),
    );
  const report = localAnalysisReportSchema.parse({
    reportVersion: 1,
    catalogId,
    analysis: {
      analysisVersion: 1,
      styleId: analysis.styleId,
      references: analysis.references.map(
        /** Оставляет в отчёте только ID, checksum и категорию источника. */
        ({ id, sha256, category }) => ({ id, sha256, category }),
      ),
      observations: analysis.observations,
      reservedSubject: analysis.reservedSubject,
      analysisStatus: analysis.analysisStatus,
      ...(analysis.analysisNote ? { analysisNote: analysis.analysisNote } : {}),
    },
    draftPassport,
    proposedRules,
    conflicts,
    comparison: buildComparison(manualPassport, proposedRules, conflicts, catalog, analysis.observations),
    notEstablishedCategories,
  });
  await verifyExistingPathAncestor(projectRoot, outputDirectory);
  await mkdir(outputDirectory, { recursive: true });
  const canonicalOutputDirectory = await realpath(outputDirectory);
  const canonicalOutputRelative = relative(projectRoot, canonicalOutputDirectory);
  if (canonicalOutputRelative === ".." || canonicalOutputRelative.startsWith(`..${sep}`) || isAbsolute(canonicalOutputRelative)) {
    throw new Error("Каталог результатов не должен вести за пределы проекта");
  }
  const passportPath = resolve(canonicalOutputDirectory, "draft.passport.json");
  const markdownPath = resolve(canonicalOutputDirectory, "analysis-report.md");
  const reportPath = resolve(canonicalOutputDirectory, "analysis-report.json");
  await writeFileSetAtomically([
    { path: passportPath, contents: `${JSON.stringify(report.draftPassport, null, 2)}\n` },
    { path: markdownPath, contents: renderAnalysisMarkdown(report) },
    { path: reportPath, contents: `${JSON.stringify(report, null, 2)}\n` },
  ]);
  return {
    passportPath: relative(projectRoot, passportPath).split(sep).join("/"),
    markdownPath: relative(projectRoot, markdownPath).split(sep).join("/"),
    reportPath: relative(projectRoot, reportPath).split(sep).join("/"),
    proposedRuleCount: proposedRules.length,
    conflictCount: conflicts.length,
  };
};
