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
}).strict();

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
    }),
  ),
  /** Новый объект, зарезервированный до начала анализа. */
  reservedSubject: z.string().min(1),
});

/** JSON Schema для единого контракта паспорта. */
export const stylePassportJsonSchema = z.toJSONSchema(stylePassportSchema, {
  target: "draft-2020-12",
});
