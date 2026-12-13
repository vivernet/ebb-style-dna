/** Сценарий от общей подборки к изображениям отдельной игры. */
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { analyzeVisuals, collectionSchema, inspectCollection, type Finding } from "./studio-analysis.js";
import type { EditorStore } from "./editor-store.js";
import type { StylePassport } from "./style.js";

/** Формулировки выбора совпадают в предпросмотре и переносимом паспорте. */
export const moods = {
  inherit: "Сохранить настроение эталона",
  cozy: "Создавайте ощущение уюта тёплыми акцентами и плавным ритмом форм.",
  mystery: "Подчеркните тайну холодными полутонами и небольшими светящимися акцентами.",
  adventure: "Передайте ощущение приключения динамичными диагоналями и смелыми цветовыми акцентами.",
  calm: "Передайте спокойствие свободным пространством и размеренным ритмом.",
} as const;

/** Минимальные сведения для выбора исходной редакции. */
const source = z.object({
  /** ID существующего паспорта. */
  styleId: z.string().min(1),
  /** Утверждённая неизменяемая редакция. */
  revision: z.number().int().positive(),
  /** Подтверждение показанного состава. */
  approve: z.literal(true),
});
/** Решения по конкретной игре. */
const game = source.extend({
  /** Локальное название. */
  title: z.string().trim().min(1).max(100),
  /** Авторское описание мира игры. */
  world: z.string().trim().min(1).max(1000),
  /** Код эмоциональной окраски. */
  mood: z.enum(["inherit", "cozy", "mystery", "adventure", "calm"]),
  /** Выбранный акцент или пустое значение для наследования. */
  accent: z.string().regex(/^(#[0-9a-f]{6})?$/i),
}).strict();
/** Список, из которого мастер создаёт брифы. */
const additions = source.extend({
  /** Объекты одной категории. */
  objects: z.array(z.string().trim().min(1).max(500)).min(1).max(40),
  /** Тип игровых изображений. */
  category: z.enum(["symbol", "character", "environment", "ui"]),
}).strict();
/** Набор без байтов для кратковременного просмотра. */
interface Preview extends Awaited<ReturnType<typeof inspectCollection>> {
  /** Предельное время использования предварительного просмотра. */
  expires: number;
  /** Состояние отправки этого конкретного набора. */
  state: "local" | "running" | "completed" | "failed";
  /** Время подтверждённой передачи. */
  confirmedAt?: string;
}
/** Проекция локальной роли и палитры без исходных материалов. */
const identity = z.discriminatedUnion("kind", [
  z.object({
    /** Роль паспорта в библиотеке. */
    kind: z.literal("base"),
    /** Общие оттенки. */
    colors: z.array(z.string().regex(/^#[0-9a-f]{6}$/i)).max(5),
  }),
  z.object({
    /** Роль паспорта в библиотеке. */
    kind: z.literal("game"),
    /** Исходный эталон. */
    parent: z.string().uuid(),
    /** Редакция эталона. */
    revision: z.number().int().positive(),
  }),
]);
/** Показывает браузеру только роль, общие цвета и связь с исходной версией. */
export function studioInfo(analysis: unknown) {
  return z.object({
    /** Сведения мастера. */
    studio: identity,
  }).safeParse(analysis).data?.studio;
}

/** Привязывает номера кадров к локальным основаниям. */
function evidence(collection: Preview, item: Finding) {
  return {
    id: "basis-" + item.id,
    ...(item.kind === "metric" || item.kind === "visual" ? { ruleId: item.id } : {}),
    scope: "all", text: item.text, feature: item.feature, kind: item.kind,
    status: item.kind === "visual" ? "established" : item.kind === "unknown" || item.kind === "conflict" ? "not-established" : "hypothesis",
    method: item.id.startsWith("visual-") ? "Визуальная оценка OpenAI" : "Измерения по кадрам",
    referenceIds: item.frames.map(/** Преобразует номер в устойчивую ссылку. */ n => collection.sources[n-1]!.id),
  };
}

/** Сессия ограничена одним процессом редактора, без долгого хранения файлов. */
export function createStudio(store: EditorStore, getKey: () => Promise<string>) {
  /** Разбор можно подтвердить не позднее часа после просмотра. */
  const previews = new Map<string, Preview>();
  /** Маршруты вызываются только после проверки локальной сессии. */
  return async function studio(action: string, input: unknown) {
    for (const [id, entry] of previews) if (entry.expires < Date.now() && entry.state !== "running") previews.delete(id);
    if (action === "inspect") {
      /** Отдельная проверка прав и размера до создания записи. */
      const parsed = collectionSchema.safeParse(input);
      if (!parsed.success) throw new Error("Выберите от 2 до 6 кадров, укажите источник и подтвердите право анализа.");
      /** Локальные вычисления ничего не передают провайдеру. */
      const result = await inspectCollection(parsed.data);
      /** Разные вкладки не делят один снимок. */
      const id = randomUUID();
      if (previews.size >= 24) {
        /** Удаляем наиболее ранний неиспользуемый просмотр. */
        const oldest = [...previews].find(/** Не прерывает внешнюю обработку. */ ([, row]) => row.state !== "running");
        if (!oldest) throw new Error("Дождитесь окончания анализа.");
        previews.delete(oldest[0]);
      }
      previews.set(id, { ...result, expires: Date.now()+3600000, state: "local" });
      return { id, findings: result.findings, density: result.density,
        external: result.sources.every(/** Достаточно одного отказа, чтобы исключить передачу. */ ref => ref.externalAnalysisAllowed) };
    }
    if (action === "vision" || action === "base") {
      /** Идентификатор авторизованного локального просмотра. */
      const id = z.object({
        /** Идентификатор просмотра. */
        id: z.string().uuid(),
      }).safeParse(input).data?.id;
      /** Отдельные снимки не заменяют друг друга. */
      const selected = id && previews.get(id);
      if (!id || !selected) throw new Error("Срок просмотра истёк. Сравните скриншоты заново.");
      if (selected.state === "running") throw new Error("Анализ уже выполняется.");
      if (action === "vision") {
        /** Файлы должны совпадать по составу и порядку с показанной подборкой. */
        const payload = z.object({
          /** Идентификатор просмотра. */
          id: z.string(),
          /** Разрешение на передачу. */
          confirmTransfer: z.literal(true),
          /** Разрешение оплаты. */
          confirmCost: z.literal(true),
          /** Исходники для сверки с заявленным набором. */
          images: z.array(z.string()).length(selected.sources.length),
        }).strict().safeParse(input);
        if (!payload.success || selected.sources.some(/** Проверяет сохранённые права. */ ref => !ref.externalAnalysisAllowed)) {
          throw new Error("Для каждого изображения нужны право передачи в OpenAI и подтверждение расходов.");
        }
        if (selected.state !== "local") throw new Error("Запрос уже отправлялся. Повторный запуск исключён.");
        /** Повторно декодируются только хэши уже проверенных байтов. */
        const bytes = payload.data.images.map(/** Проверяет содержимое до обращения к ключу. */ (encoded, i) => {
          /** Проверенные входные байты. */
          const buffer = Buffer.from(encoded, "base64");
          if (createHash("sha256").update(buffer).digest("hex") !== selected.sources[i]!.sha256) throw new Error("Состав изменился. Повторите локальный разбор.");
          return buffer;
        });
        selected.state = "running";
        /** Секрет остаётся только в памяти сервера. */
        const apiKey = await getKey().catch(/** Приводит сбой хранилища к безопасной диагностике. */ () => "");
        if (!apiKey) {
          selected.state = "local";
          throw new Error("Добавьте ключ в настройках OpenAI. Локальный эталон можно использовать без ключа.");
        }
        try {
          selected.confirmedAt = new Date().toISOString();
          store.recordStudioTransfer(id, selected.sources.map(/** Состав подтверждённого набора. */ ref => ref.sha256), selected.confirmedAt);
          selected.findings.push(...await analyzeVisuals(bytes, apiKey));
          selected.state = "completed";
          return { findings: selected.findings };
        } catch {
          selected.state = "failed";
          throw new Error("Не получили полный разбор OpenAI. Локальные измерения сохранены. Автоповтора нет. Перед новой попыткой проверьте расходы.");
        }
      }
      /** Единственное действие, записывающее эталон в библиотеку. */
      const choice = z.object({
        /** Идентификатор просмотра. */
        id: z.string(),
        /** Название для библиотеки. */
        title: z.string().trim().min(1).max(100),
        /** Подтверждение записи. */
        approve: z.literal(true),
        /** В сводке есть ответ модели. */
        visual: z.boolean(),
      }).strict().safeParse(input);
      if (!choice.success || choice.data.visual !== (selected.state === "completed")) throw new Error("Проверьте название и подтвердите показанный эталон.");
      /** Не включаем одиночные наблюдения и противоречия в генерацию. */
      const rules = selected.findings.filter(/** Принимает только общие ориентиры. */ f => f.kind === "visual" || f.kind === "metric")
        .map(/** Правила для всех будущих категорий. */ f => ({ id: f.id, scope: "all", text: f.text }));
      if (!rules.length) throw new Error("Нет общих приёмов. Выберите более близкие по стилю изображения.");
      /** ID генерируется независимо от названия источника и имён файлов. */
      const styleId = randomUUID();
      /** Общие образцы цветов из локального измерения. */
      const colors = rules.find(/** Ищет согласованную палитру. */ r => r.id === "study-palette")?.text.match(/#[a-f0-9]{6}/gi) ?? [];
      store.createStyle(choice.data.title, { schemaVersion: "0.1-draft", styleId, revision: 1, rules, briefs: [] }, {
        styleId, studio: { kind: "base", colors }, references: selected.sources, reservedSubject: "Эталон",
        observations: selected.findings.map(/** Сохраняет основания также для расхождений. */ f => evidence(selected, f)),
        analysisStatus: choice.data.visual ? "completed" : "not-run",
        transferApprovals: selected.confirmedAt ? [{ recipient: "openai:responses", confirmedAt: selected.confirmedAt,
          referenceIds: selected.sources.map(/** ID переданных кадров. */ ref => ref.id) }] : [],
      }, "approved");
      previews.delete(id);
      return { styleId };
    }
    /** Для создания игры и добавления изображений требуется существующий утверждённый паспорт. */
    const parent = source.safeParse(input).data;
    if (!parent) throw new Error("Подтвердите выбранную редакцию.");
    /** Никаких правил и профилей задания из браузера не принимается. */
    const revision = store.getRevision(parent.styleId, parent.revision);
    if (!revision || revision.status !== "approved") throw new Error("Нужна утверждённая редакция.");
    if (action === "game") {
      /** Параметры мира проверяются до записи. */
      const settings = game.safeParse(input).data;
      if (!settings || studioInfo(revision.analysis)?.kind !== "base" || !revision.passport.rules.length) throw new Error("Выберите эталон, укажите название и опишите мир игры.");
      /** Новая игра не разделяет изменяемые данные с другими играми. */
      const styleId = randomUUID();
      /** Весь художественный контекст общий для всех категорий. */
      const rules = [...revision.passport.rules, { id: "game-world", scope: "all", text: "Мир игры — " + settings.world }];
      if (settings.mood !== "inherit") rules.push({ id: "game-mood", scope: "all", text: moods[settings.mood] });
      if (settings.accent) rules.push({ id: "game-accent", scope: "all", text: "Дополнительный акцент — " + settings.accent + ". Используйте его только на ключевых деталях." });
      store.createStyle(settings.title, { schemaVersion: "0.1-draft", styleId, revision: 1, rules, briefs: [] }, {
        styleId, studio: { kind: "game", parent: parent.styleId, revision: parent.revision },
        reservedSubject: "Изображения игры", references: [], observations: [], transferApprovals: [],
      }, "approved");
      return { styleId };
    }
    /** По одному самостоятельному брифу для каждой строки. */
    const list = additions.safeParse(input).data;
    if (action !== "images" || !list || studioInfo(revision.analysis)?.kind !== "game") throw new Error("Выберите игру и добавьте от 1 до 40 названий.");
    /** Для окружения нужен законченный фон, остальные объекты размещаются поверх него. */
    const scene = list.category === "environment";
    /** Готовые параметры для штатного конвейера PNG. */
    const briefs = list.objects.map(/** Стабильный идентификатор не зависит от текста. */ (subject): StylePassport["briefs"][number] => ({
      id: randomUUID(), category: list.category, subject, sourceEditAllowed: false,
      profile: { format: "PNG", width: scene ? 1536 : 1024, height: 1024, background: scene ? "opaque" : "transparent" },
    }));
    return { styleId: parent.styleId, revision: store.appendStudioImages(revision, briefs), first: briefs[0]!.id };
  };
}
