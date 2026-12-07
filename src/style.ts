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

/** Профиль статической модели и рендер-кадра для glTF 2.0. */
export const model3dProfileSchema = z.object({
  /** Формат сериализованной статической модели. */
  format: z.literal("GLB"),
  /** Единицы мировых координат; текущая версия поддерживает метры. */
  units: z.literal("meter"),
  /** Положение начала координат; модель центрируется по X/Z и опирается на плоскость Y=0. */
  origin: z.literal("bottom-center"),
  /** Вертикальная ось glTF. */
  upAxis: z.literal("Y"),
  /** Лицевая ось модели в координатах glTF. */
  frontAxis: z.enum(["+Z", "-Z"]),
  /** Контрольные габариты модели в метрах после экспорта. */
  dimensions: z.object({
    /** Размер по оси X в метрах. */
    x: z.number().positive(),
    /** Размер по оси Y в метрах. */
    y: z.number().positive(),
    /** Размер по оси Z в метрах. */
    z: z.number().positive(),
  }).strict(),
  /** Максимальная относительная погрешность размеров в процентах. */
  sizeTolerancePercent: z.number().positive().max(1),
  /** Ожидаемые текстурные изображения, встроенные в GLB. */
  textures: z.array(z.object({
    /** Стабильный идентификатор текстуры профиля. */
    id: z.string().min(1),
    /** MIME-тип текстуры. */
    mimeType: z.enum(["image/png", "image/jpeg"]),
    /** Точная ширина текстуры в пикселях. */
    width: z.number().int().positive(),
    /** Точная высота текстуры в пикселях. */
    height: z.number().int().positive(),
  }).strict()).min(1),
  /** Параметры основной камеры пререндера. */
  camera: z.object({
    /** Название контрольного ракурса. */
    view: z.literal("front-three-quarter"),
    /** Высота камеры над горизонталью в градусах. */
    elevationDegrees: z.number().min(0).max(90),
    /** Отклонение камеры от фронтальной оси в градусах. */
    azimuthDegrees: z.number().min(-90).max(90),
    /** Ортографический масштаб сцены в метрах. */
    orthographicScale: z.number().positive(),
  }).strict(),
  /** Профиль PNG-кадра для 3D-ассета; отделён от исторического raster-профиля брифа. */
  render: z.object({
    /** Формат кадра статической модели. */
    format: z.literal("PNG"),
    /** Ширина кадра в пикселях. */
    width: z.number().int().positive(),
    /** Высота кадра в пикселях. */
    height: z.number().int().positive(),
    /** Прозрачность фона кадра. */
    background: z.enum(["transparent", "opaque"]),
    /** Движок Blender для воспроизводимого вывода. */
    engine: z.literal("BLENDER_EEVEE_NEXT"),
    /** Преобразование цвета в Blender. */
    viewTransform: z.literal("AgX"),
    /** Состояние трассировки лучей. */
    rayTracing: z.literal(false),
    /** Процент от целевого разрешения; 100 означает точный размер профиля. */
    resolutionPercentage: z.literal(100),
    /** Режим цвета PNG, RGBA сохраняет требуемую прозрачность. */
    colorMode: z.literal("RGBA"),
    /** Число сэмплов сглаживания для кадра. */
    samples: z.number().int().positive().max(4096),
    /** Экспозиция сцены в ступенях EV. */
    exposure: z.number().min(-10).max(10),
    /** Цвет окружения RGBA в линейном пространстве от 0 до 1. */
    worldColor: z.tuple([z.number().min(0).max(1), z.number().min(0).max(1), z.number().min(0).max(1), z.number().min(0).max(1)]),
    /** Яркость окружения; ноль отключает вклад окружения. */
    worldStrength: z.number().min(0).max(1),
    /** Параметры основных площадных источников света. */
    lights: z.object({
      /** Тёплый ключевой свет слева сверху. */
      key: z.object({
        /** Положение центра источника в координатах Blender, метры. */
        position: z.tuple([z.number(), z.number(), z.number()]),
        /** Цвет RGB в линейном пространстве от 0 до 1. */
        color: z.tuple([z.number().min(0).max(1), z.number().min(0).max(1), z.number().min(0).max(1)]),
        /** Мощность источника в ваттах. */
        energy: z.number().positive(),
        /** Диаметр площадного источника в метрах. */
        size: z.number().positive(),
      }).strict(),
      /** Холодный заполняющий свет справа снизу. */
      fill: z.object({
        /** Положение центра источника в координатах Blender, метры. */
        position: z.tuple([z.number(), z.number(), z.number()]),
        /** Цвет RGB в линейном пространстве от 0 до 1. */
        color: z.tuple([z.number().min(0).max(1), z.number().min(0).max(1), z.number().min(0).max(1)]),
        /** Мощность источника в ваттах. */
        energy: z.number().positive(),
        /** Диаметр площадного источника в метрах. */
        size: z.number().positive(),
      }).strict(),
    }).strict(),
  }).strict(),
}).strict();

/** Тип профиля статической модели, выведенный из его схемы. */
export type Model3dProfile = z.infer<typeof model3dProfileSchema>;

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
  /** Опциональный профиль статической 3D-модели. */
  model3d: model3dProfileSchema.optional(),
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
