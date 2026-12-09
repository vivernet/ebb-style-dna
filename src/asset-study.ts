import { randomInt, randomUUID } from "node:crypto";
import { z } from "zod";
import { EditorStore, type AssetStudy, type NewAssetStudySlot, type StudyCondition } from "./editor-store.js";
import { createExecutionManifest, enqueueExecution } from "./execution.js";
import { runOpenAiAttempt } from "./openai-adapter.js";

/** Объект-участник пилотного исследования. */
export const assetStudyCaseSchema = z.object({
  /** Стабильный ID объекта в выборке. */
  caseId: z.string().regex(/^[\w.-]{1,80}$/u),
  /** ID утверждённого брифа для объекта. */
  briefId: z.string().min(1),
  /** Короткое стилевое описание контрольного промпта. */
  shortStylePrompt: z.string().min(1).max(500),
  /** Свободное стилевое описание, зафиксированное до генерации. */
  freeStyleDescription: z.string().min(1).max(4000),
}).strict();

/** Запрос на подготовку сбалансированной серии из 48 слотов. */
export const createAssetStudySchema = z.object({
  /** ID стиля с утверждённым паспортом. */
  styleId: z.string().min(1),
  /** Утверждённая редакция паспорта. */
  revision: z.number().int().positive(),
  /** Восемь новых объектов: два из каждой категории. */
  cases: z.array(assetStudyCaseSchema).length(8),
}).strict();

/** Схема рейтинга, сохраняемого по одному слепому результату. */
export const assetStudyRatingSchema = z.object({
  /** Итог технического осмотра. */
  technicalStatus: z.enum(["pass", "fail"]),
  /** Наблюдение за краем силуэта на двух фонах и масштабах. */
  edgeNote: z.string().trim().min(1).max(4000),
  /** Оценки пунктов брифа. */
  briefScores: z.array(z.object({
    /** Идентификатор критерия брифа. */
    criterionId: z.string().min(1),
    /** Балл либо неприменимость. */
    score: z.union([z.literal(0), z.literal(1), z.literal(2), z.literal("N/A")]),
    /** Наблюдаемое основание оценки. */
    note: z.string().max(4000),
  }).strict()),
  /** Оценки применимых правил паспорта. */
  ruleScores: z.array(z.object({
    /** Стабильный ID правила паспорта. */
    ruleId: z.string().min(1),
    /** Балл либо неприменимость. */
    score: z.union([z.literal(0), z.literal(1), z.literal(2), z.literal("N/A")]),
    /** Наблюдаемое основание оценки. */
    note: z.string().max(4000),
  }).strict()),
  /** Решение владельца о художественной пригодности. */
  artisticDecision: z.enum(["suitable", "unsuitable", "pending"]),
  /** Обоснование решения о пригодности. */
  artisticNote: z.string().max(4000),
}).strict();

/** Типизированный объект пилотного исследования. */
export type AssetStudyCase = z.infer<typeof assetStudyCaseSchema>;

/** Растровые параметры, которые совпадают во всех условиях пилота. */
interface StudyRasterProfile {
  /** Формат результата. */
  format: string;
  /** Ширина результата в пикселях. */
  width: number;
  /** Высота результата в пикселях. */
  height: number;
  /** Требование к фону. */
  background: string;
}

/** Критерии одного брифа для общей части текста задания. */
interface StudyProfileInstructions {
  /** Фиксированный профиль растрового результата. */
  profile: StudyRasterProfile;
  /** Критерий брифа, если он задан. */
  acceptance: string | undefined;
}

/** Слот с временной ссылкой на неизменяемое задание. */
interface PendingStudySlot extends NewAssetStudySlot {
  /** Сохранённое задание, связанное со слотами одного объекта. */
  job: ReturnType<EditorStore["createJob"]>;
}

/** Сводка после подготовки экспериментальной матрицы. */
interface PreparedAssetStudy {
  /** Сохранённая запись исследования. */
  study: AssetStudy;
  /** Количество подготовленных слотов. */
  slotCount: number;
}

/** Итог попытки отдельного запуска серии. */
interface AssetStudyLaunchResult {
  /** Истина, если внешний запуск заблокирован до передачи. */
  blocked: boolean;
  /** Причина блокировки либо сообщение о запуске. */
  message?: string;
}

/** Технические свойства общего профиля, одинаковые для трёх условий. */
function profileInstructions(brief: StudyProfileInstructions): string {
  const background = brief.profile.background === "transparent" ? "прозрачный фон" : "непрозрачный фон";
  return `Формат ${brief.profile.format}, размер ${brief.profile.width}x${brief.profile.height} пикселей, ${background}.${brief.acceptance ? ` Критерии брифа: ${brief.acceptance}` : ""}`;
};

/** Перемешивает копию списка криптографически стойким Fisher-Yates.
 * @param values Слоты, порядок которых нужно перемешать.
 * @returns Новая последовательность без изменений исходного массива.
 */
function shuffled<T>(values: T[]): T[] {
  const result = [...values];
  for (let index = result.length - 1; index > 0; index -= 1) {
    const swap = randomInt(index + 1);
    [result[index], result[swap]] = [result[swap] as T, result[index] as T];
  }
  return result;
};

/** Создаёт 48 неизменяемых заданий и слепо перемешанные слоты без внешнего вызова. */
export const prepareAssetStudy = async (store: EditorStore, input: unknown): Promise<PreparedAssetStudy> => {
  const request = createAssetStudySchema.parse(input);
  const revision = store.getRevision(request.styleId, request.revision);
  if (!revision || revision.status !== "approved") throw new Error("Исследованию нужна утверждённая редакция паспорта");
  const categories = new Map<string, number>();
  const cases = request.cases.map(
    /** Сопоставляет входной объект с утверждённым брифом и категорией. */
    (testCase) => {
    const brief = revision.passport.briefs.find(
      /** Ищет бриф по точному ID из запроса исследования. */
      (candidate) => candidate.id === testCase.briefId,
    );
    if (!brief) throw new Error(`Бриф ${testCase.briefId} не найден в утверждённой редакции`);
    if (brief.profile.format !== "PNG" && brief.profile.format !== "WebP") throw new Error("Пилот поддерживает только PNG и WebP");
    categories.set(brief.category, (categories.get(brief.category) ?? 0) + 1);
    return { testCase, brief };
  });
  if (new Set(request.cases.map(
    /** Возвращает стабильный ID объекта из выборки. */
    (item) => item.caseId,
  )).size !== 8 || new Set(request.cases.map(
    /** Возвращает ID использованного брифа. */
    (item) => item.briefId,
  )).size !== 8) {
    throw new Error("Нужны восемь разных ID объектов и брифов");
  }
  if (["symbol", "character", "environment", "ui"].some(
    /** Проверяет наличие двух брифов в каждой категории. */
    (category) => categories.get(category) !== 2,
  )) {
    throw new Error("Нужны ровно два брифа для каждой из четырёх категорий");
  }
  const conditions: StudyCondition[] = ["short-prompt", "free-description", "passport"];
  const pending: PendingStudySlot[] = [];
  for (const { testCase, brief } of cases) {
    const job = store.createJob(request.styleId, request.revision, brief.id);
    for (const condition of conditions) {
      for (const replicate of [1, 2] as const) {
        const sharedBrief = `Создай новый объект: ${brief.subject}. ${profileInstructions({ profile: brief.profile, acceptance: brief.acceptance })}`;
        const prompt = condition === "short-prompt"
          ? `${testCase.shortStylePrompt}\n${sharedBrief}`
          : condition === "free-description"
            ? `Стилевое описание: ${testCase.freeStyleDescription}\n${sharedBrief}`
            : job.content;
        const manifest = createExecutionManifest({
          jobId: job.id,
          styleId: request.styleId,
          revision: request.revision,
          passportVersion: revision.version,
          operation: "generation",
          briefId: brief.id,
          prompt,
          inputs: [],
          expected: {
            format: brief.profile.format === "PNG" ? "image/png" : "image/webp",
            width: brief.profile.width,
            height: brief.profile.height,
            alpha: brief.profile.background === "transparent",
          },
        });
        const attempt = await enqueueExecution(store, manifest, "openai");
        pending.push({
          caseId: testCase.caseId, category: brief.category, briefId: brief.id, subject: brief.subject,
          condition, replicate, blindId: randomUUID(), sortOrder: 0, prompt, jobId: job.id, attemptId: attempt.attemptId, job,
        });
      }
    }
  }
  const randomized = shuffled(pending).map(
    /** Удаляет временную ссылку на задание и задаёт случайную позицию оценки. */
    (slot, index) => {
    const { job: _job, ...stored } = slot;
    return { ...stored, sortOrder: index + 1 };
  });
  const study = store.createAssetStudy(request.styleId, request.revision, randomized);
  return { study, slotCount: randomized.length };
};

/** Разрешает внешний запуск только после явного подтверждения в локальном интерфейсе. */
export const authorizeAndStartAssetStudy = (store: EditorStore, dataDirectory: string, studyId: string, apiKey: string): AssetStudyLaunchResult => {
  store.authorizeAssetStudy(studyId);
  const slots = store.listAssetStudySlots(studyId);
  if (!apiKey) {
    for (const slot of slots) {
      if (slot.status === "queued") store.blockAssetStudySlot(slot.id, "BLOCKED: не задан OPENAI_API_KEY");
    }
    return { blocked: true, message: "BLOCKED: не задан OPENAI_API_KEY" };
  }
  for (const slot of slots) {
    if (slot.status !== "queued" || !store.isStudyExecutionRunnable(slot.attemptId)) continue;
    const attempt = store.getExecutionAttempt(slot.attemptId);
    if (attempt) void runOpenAiAttempt(store, dataDirectory, attempt, apiKey).catch(
      /** Ошибка внешнего вызова записывается внутри попытки. */
      () => undefined,
    );
  }
  return { blocked: false };
};
