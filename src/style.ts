import { z } from "zod";

/** Поддерживаемые области применения правила паспорта. */
export const ruleScopeSchema = z.enum([
  "all",
  "symbol",
  "character",
  "environment",
  "ui",
]);

/** Правило стиля с устойчивым идентификатором и текстовым описанием. */
export const styleRuleSchema = z.object({
  /** Стабильный идентификатор правила в паспорте. */
  id: z.string().min(1),
  /** Область применения правила. */
  scope: ruleScopeSchema,
  /** Формулировка правила для исполнителя и оценщика. */
  text: z.string().min(1),
});

/** Требования к формату и техническим параметрам результата. */
export const outputProfileSchema = z.object({
  /** Формат сериализованного результата. */
  format: z.enum(["PNG", "WebP", "SVG"]),
  /** Ширина холста в пикселях. */
  width: z.number().int().positive(),
  /** Высота холста в пикселях. */
  height: z.number().int().positive(),
  /** Требование к наличию альфа-канала и фона. */
  background: z.enum(["transparent", "opaque"]),
  /** Ограниченный логический холст SVG в формате «x y width height». */
  viewBox: z.string().regex(/^-?\d+(?:\.\d+)?[ ,]+-?\d+(?:\.\d+)?[ ,]+\d+(?:\.\d+)?[ ,]+\d+(?:\.\d+)?$/u).optional(),
  /** Имена групп, обязательные в векторном файле. */
  requiredGroups: z.array(z.string().regex(/^[\w.-]{1,120}$/u)).optional(),
  /** Группа, видимая при первом открытии SVG. */
  defaultVisibleGroup: z.string().regex(/^[\w.-]{1,120}$/u).optional(),
}).strict().superRefine(
  /** Проверяет согласованность полей векторного профиля. */
  (profile, context) => {
    const vectorFieldsPresent = profile.viewBox !== undefined || profile.requiredGroups !== undefined || profile.defaultVisibleGroup !== undefined;
    if (profile.format !== "SVG" && vectorFieldsPresent) {
      context.addIssue({ code: "custom", path: ["viewBox"], message: "Поля SVG-профиля допустимы только для формата SVG" });
    }
    if (profile.format === "SVG" && profile.background !== "transparent") {
      context.addIssue({ code: "custom", path: ["background"], message: "SVG-профиль должен использовать прозрачный холст" });
    }
    if (profile.requiredGroups && new Set(profile.requiredGroups).size !== profile.requiredGroups.length) {
      context.addIssue({ code: "custom", path: ["requiredGroups"], message: "Имена обязательных групп не должны повторяться" });
    }
    if (profile.defaultVisibleGroup && !profile.requiredGroups?.includes(profile.defaultVisibleGroup)) {
      context.addIssue({ code: "custom", path: ["defaultVisibleGroup"], message: "Начальная видимая группа должна входить в requiredGroups" });
    }
  },
);

/** Бриф нового объекта с категорией, выходным профилем и критериями. */
export const styleBriefSchema = z.object({
  /** Стабильный идентификатор задания. */
  id: z.string().min(1),
  /** Категория создаваемого объекта. */
  category: ruleScopeSchema.exclude(["all"]),
  /** Краткое описание нового объекта. */
  subject: z.string().min(1),
  /** Машиночитаемые требования к выходному файлу. */
  profile: outputProfileSchema,
  /** Условия приёмки результата, если заданы. */
  acceptance: z.string().optional(),
  /** Явно разрешает отправить зарегистрированный исходник для правки. По умолчанию передача запрещена. */
  sourceEditAllowed: z.boolean().default(false),
});

/** Машиночитаемый паспорт с правилами и брифами. */
export const stylePassportSchema = z
  .object({
    /** Версия формы данных паспорта. */
    schemaVersion: z.string().min(1),
    /** Стабильный идентификатор стиля. */
    styleId: z.string().min(1),
    /** Редакция содержания паспорта. */
    revision: z.number().int().positive(),
    /** Набор стилевых правил. */
    rules: z.array(styleRuleSchema),
    /** Брифы создания новых объектов. */
    briefs: z.array(styleBriefSchema),
  })
  .superRefine(
    /** Проверяет версию и уникальность идентификаторов в паспорте. */
    (passport, context) => {
    if (passport.schemaVersion !== "0.1-draft") {
      context.addIssue({
        code: "custom",
        path: ["schemaVersion"],
        message: `Неизвестная версия схемы ${passport.schemaVersion}`,
      });
    }
    const ruleIds = new Set<string>();
    for (const [index, rule] of passport.rules.entries()) {
      if (ruleIds.has(rule.id)) {
        context.addIssue({
          code: "custom",
          path: ["rules", index, "id"],
          message: `Повторяется ID правила ${rule.id}`,
        });
      }
      ruleIds.add(rule.id);
    }
    const briefIds = new Set<string>();
    for (const [index, brief] of passport.briefs.entries()) {
      if (briefIds.has(brief.id)) {
        context.addIssue({
          code: "custom",
          path: ["briefs", index, "id"],
          message: `Повторяется ID брифа ${brief.id}`,
        });
      }
      briefIds.add(brief.id);
    }
    },
  );

/** Тип проверенного паспорта, выведенный из его схемы. */
export type StylePassport = z.infer<typeof stylePassportSchema>;

/** Локальное основание анализа, которое не входит в экспорт паспорта. */
export const analysisRecordSchema = z.object({
  /** Версия расширенного контракта; отсутствие означает совместимую запись plan-1. */
  analysisVersion: z.literal(1).optional(),
  /** Идентификатор анализируемого стиля. */
  styleId: z.string(),
  /** Референсы с происхождением и контрольными суммами. */
  references: z.array(
    z.object({
      /** Локальный идентификатор референса. */
      id: z.string(),
      /** Источник или синтетическое происхождение изображения. */
      origin: z.string(),
      /** SHA-256 исходных байтов. */
      sha256: z.string().regex(/^[a-f0-9]{64}$/i),
      /** Абсолютный путь к локальному файлу; поле никогда не попадает в экспорт паспорта. */
      sourcePath: z.string().min(1).optional(),
      /** Категория референса. */
      category: ruleScopeSchema.exclude(["all"]).optional(),
      /** Описанный владельцем предмет на изображении. */
      subject: z.string().min(1).optional(),
      /** MIME-тип декодированного файла. */
      mimeType: z.string().min(1).optional(),
      /** Ширина декодированного изображения в пикселях. */
      width: z.number().int().positive().optional(),
      /** Высота декодированного изображения в пикселях. */
      height: z.number().int().positive().optional(),
      /** Наличие ненулевой прозрачности в исходном изображении. */
      hasAlpha: z.boolean().optional(),
      /** Лицензионные условия или разрешение на использование. */
      usageTerms: z.string().min(1).optional(),
      /** Разрешает ли указанное условие внешнюю передачу для анализа. */
      externalAnalysisAllowed: z.boolean().optional(),
      /** Частые квантованные цвета видимых пикселей. */
      colors: z.array(z.object({
        /** Представительный HEX-цвет квантованной корзины. */
        hex: z.string().regex(/^#[0-9a-f]{6}$/i),
        /** Доля видимых пикселей в процентах. */
        percentage: z.number().min(0).max(100),
      })).optional(),
    }),
  ),
  /** Наблюдения автора и ссылки на подтверждающие примеры. */
  observations: z.array(
    z.object({
      /** ID правила, если наблюдение уже связано с правилом. */
      ruleId: z.string().optional(),
      /** Текст наблюдения или вывода по стилю. */
      text: z.string(),
      /** Статус подтверждения наблюдения. */
      status: z.enum(["hypothesis", "established", "not-established"]),
      /** Ссылки на основания среди референсов набора. */
      referenceIds: z.array(z.string()),
      /** Идентификатор наблюдения для взаимных ссылок на конфликт. */
      id: z.string().min(1).optional(),
      /** Нормализуемый признак, например направление света. */
      feature: z.string().min(1).optional(),
      /** Наблюдаемое значение признака. */
      value: z.string().min(1).optional(),
      /** Область референса, в которой сделано наблюдение. */
      region: z.string().min(1).optional(),
      /** Метод, которым получено наблюдение. */
      method: z.string().min(1).optional(),
      /** Уверенность анализатора от 0 до 1. */
      confidence: z.number().min(0).max(1).optional(),
      /** ID наблюдений с противоположным значением того же признака. */
      conflictIds: z.array(z.string()).optional(),
      /** Область применимости правила, если вывод уже сопоставлен. */
      scope: ruleScopeSchema.optional(),
    }),
  ),
  /** Новый объект, зарезервированный до начала анализа. */
  reservedSubject: z.string().min(1),
  /** Статус визуального анализа; `not-run` означает, что измерения доступны без вывода анализатора. */
  analysisStatus: z.enum(["completed", "not-run"]).optional(),
  /** Причина, по которой визуальная интерпретация не выполнялась. */
  analysisNote: z.string().optional(),
  /** Явные разрешения на внешнюю отправку конкретных референсов получателю. */
  transferApprovals: z.array(z.object({
    /** Идентификатор внешнего получателя. */
    recipient: z.string().min(1),
    /** ID изображений, отправленных этому получателю. */
    referenceIds: z.array(z.string()),
    /** Время явного подтверждения передачи в ISO 8601. */
    confirmedAt: z.string().datetime(),
  })).optional(),
}).superRefine(
  /** Проверяет полноту новых полей версии 1, оставляя старые записи plan-1 совместимыми. */
  (record, context) => {
    if (record.analysisVersion !== 1) return;
    if (record.analysisStatus === undefined) {
      context.addIssue({
        code: "custom",
        path: ["analysisStatus"],
        message: "Обязательное поле версии локальной записи анализа",
      });
    }
    for (const [index, reference] of record.references.entries()) {
      for (const field of ["sourcePath", "category", "subject", "mimeType", "width", "height", "hasAlpha", "usageTerms", "externalAnalysisAllowed", "colors"] as const) {
        if (reference[field] === undefined) {
          context.addIssue({
            code: "custom",
            path: ["references", index, field],
            message: "Обязательное поле версии локальной записи анализа",
          });
        }
      }
    }
    for (const [index, observation] of record.observations.entries()) {
      for (const field of ["id", "feature", "value", "region", "method", "confidence", "scope"] as const) {
        if (observation[field] === undefined) {
          context.addIssue({
            code: "custom",
            path: ["observations", index, field],
            message: "Обязательное поле версии локальной записи анализа",
          });
        }
      }
    }
  },
);

/** JSON Schema для единого контракта паспорта. */
export const stylePassportJsonSchema = z.toJSONSchema(stylePassportSchema, {
  target: "draft-2020-12",
});
