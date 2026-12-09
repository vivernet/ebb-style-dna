import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { cp, mkdir, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { inspectRaster } from "./image-assets.js";
import { validateStaticVariantManifest, type StaticVariantManifest } from "./static-3d-assets.js";
import { z } from "zod";

/** Номинальный целевой интервал кадра для 60 Hz. */
export const ANIMATED_FRAME_P95_TARGET_MS = 16.7;
/** Допуск измерения, принятый для локального Plan-8 пилота. */
export const ANIMATED_FRAME_P95_TOLERANCE_MS = 0.1;
/** Точечный запас для двоичной точности вычислений у границы. */
export const ANIMATED_FRAME_P95_FLOAT_EPSILON_MS = 1e-10;
/** Максимально принимаемый p95, включая измерительный допуск. */
export const ANIMATED_FRAME_P95_ACCEPTANCE_MS = ANIMATED_FRAME_P95_TARGET_MS + ANIMATED_FRAME_P95_TOLERANCE_MS;

/** Сверяет неокруглённый p95 с целевым интервалом и допуском Plan-8. */
export function isAnimatedFrameP95WithinBudget(valueMs: number): boolean {
  return valueMs <= ANIMATED_FRAME_P95_ACCEPTANCE_MS + ANIMATED_FRAME_P95_FLOAT_EPSILON_MS;
}

/** Неизменяемый файл и его хэш в поставке Plan-8. */
const animatedArtifactSchema = z.object({
  /** Путь файла относительно корня пакета. */
  path: z.string().min(1),
  /** SHA-256 исходных байтов. */
  sha256: z.string().regex(/^[a-f0-9]{64}$/u),
  /** Точный размер файла в байтах. */
  bytes: z.number().int().nonnegative(),
}).strict();

/** Позиция и родитель одной кости в исходной Blender-сцене. */
const rigBoneSchema = z.object({
  /** Точка начала кости в метрах. */
  head: z.tuple([z.number(), z.number(), z.number()]),
  /** Точка конца кости в метрах. */
  tail: z.tuple([z.number(), z.number(), z.number()]),
  /** Имя родительской кости либо null для корня. */
  parent: z.string().nullable(),
  /** Является ли кость непосредственно подключённой к родителю. */
  connected: z.boolean(),
  /** Roll относительно оси кости в градусах. */
  rollDegrees: z.number(),
}).strict();

/** Браузерные метрики и результаты локальных порогов пилота. */
export const animatedBrowserReportSchema = z.object({
  /** Версия формы отчёта. */
  schemaVersion: z.literal("1.1"),
  /** Событие, которое запустило обе ветки. */
  event: z.literal("WIN"),
  /** User agent Chromium, фактически запустившего стенд. */
  userAgent: z.string().min(1),
  /** ОС и архитектура браузера. */
  platform: z.string().min(1),
  /** ОС хоста Chromium, сообщённая Node.js. */
  hostOs: z.string().min(1),
  /** Версия выпуска ОС хоста. */
  hostOsRelease: z.string().min(1),
  /** Архитектура процессора и Node.js хоста. */
  hostArchitecture: z.string().min(1),
  /** Модель процессора, сообщённая ОС хоста. */
  hostCpuModel: z.string().min(1),
  /** Размер viewport в пикселях. */
  viewport: z.object({
    /** Ширина окна браузера в CSS px. */
    width: z.number().int().positive(),
    /** Высота окна браузера в CSS px. */
    height: z.number().int().positive(),
  }).strict(),
  /** Число логических процессоров браузерного окружения. */
  cpuCores: z.number().int().positive(),
  /** Раздельные измерения двух способов при общем сигнале WIN. */
  methods: z.object({
    /** Модельная ветка GLB. */
    glb: z.object({
      /** Время от WIN до первого видимого кадра GLB после загрузки и настройки сцены. */
      loadMs: z.number().nonnegative(),
      /** Размер GLB payload с встроенными текстурами. */
      payloadBytes: z.number().int().nonnegative(),
      /** p95 временных интервалов кадра в отдельном изолированном прогоне. */
      p95FrameMs: z.number().nonnegative(),
    }).strict(),
    /** Пререндеренная последовательность кадров. */
    prerender: z.object({
      /** Время от WIN до первого видимого PNG кадра после его загрузки и декодирования. */
      loadMs: z.number().nonnegative(),
      /** Общий размер PNG sequence. */
      payloadBytes: z.number().int().nonnegative(),
      /** p95 временных интервалов кадра в отдельном изолированном прогоне. */
      p95FrameMs: z.number().nonnegative(),
    }).strict(),
  }).strict(),
  /** Раздельное количество интервалов каждого изолированного прогона. */
  frameSampleCount: z.object({
    /** Число интервалов GLB прогона. */
    glb: z.number().int().min(1500),
    /** Число интервалов пререндера. */
    prerender: z.number().int().min(1500),
  }).strict(),
  /** Длительность RAF окон, измеренная серверными монотонными часами. */
  measurementDurationMs: z.object({
    /** Длительность изолированного GLB прогона. */
    glb: z.number().min(30_000).max(31_000),
    /** Длительность изолированного PNG прогона. */
    prerender: z.number().min(30_000).max(31_000),
  }).strict(),
  /** Общие байты GLB, кадров и профильных текстур. */
  assetPayloadBytes: z.number().int().nonnegative(),
  /** Байты HTML и JavaScript стенда без медиаассетов. */
  harnessPayloadBytes: z.number().int().nonnegative(),
  /** Конфигурация GPU, записанная браузером или оператором. */
  gpu: z.string().min(1),
  /** WebGL backend, который фактически рендерил сцену. */
  graphicsBackend: z.string().min(1),
  /** Результаты согласованных порогов для каждого способа. */
  budgets: z.object({
    /** Результаты для GLB воспроизведения. */
    glb: z.object({
      /** Загрузка укладывается в лимит 2 секунды. */
      load: z.boolean(),
      /** p95 укладывается в приёмочный предел 16,8 мс (16,7 мс + допуск 0,1 мс). */
      frameP95: z.boolean(),
      /** Payload укладывается в лимит 20 MiB. */
      payload: z.boolean(),
    }).strict(),
    /** Результаты для пререндеренных кадров. */
    prerender: z.object({
      /** Загрузка укладывается в лимит 2 секунды. */
      load: z.boolean(),
      /** p95 укладывается в приёмочный предел 16,8 мс (16,7 мс + допуск 0,1 мс). */
      frameP95: z.boolean(),
      /** Payload укладывается в лимит 20 MiB. */
      payload: z.boolean(),
    }).strict(),
    /** Укладывается ли общий набор обоих способов в 20 MiB. */
    totalPayload: z.boolean(),
  }).strict(),
  /** Причины для всех проваленных бюджетных порогов этого прогона. */
  blockReasons: z.array(z.string().min(1)),
  /** Время сохранения отчёта в UTC ISO 8601. */
  recordedAt: z.iso.datetime(),
}).strict();

/** Клиентские поля отчёта до добавления серверных длительностей. */
export const animatedBrowserReportInputSchema = animatedBrowserReportSchema.omit({ measurementDurationMs: true });

/** Один способ отображения, измеряемый отдельным handshake. */
export const animatedMeasurementMethodSchema = z.enum(["glb", "prerender"]);

/** Тело каждого этапа handshake с выбранным методом. */
export const animatedMeasurementRequestSchema = z.object({
  /** Текущий изолированный способ отображения. */
  method: animatedMeasurementMethodSchema,
}).strict();

/** Тип выбранного метода браузерного измерения. */
export type AnimatedMeasurementMethod = z.infer<typeof animatedMeasurementMethodSchema>;

/** Тип сохранённого браузерного отчёта Plan-8. */
export type AnimatedBrowserReport = z.infer<typeof animatedBrowserReportSchema>;

/** Разбирает актуальный browser-report и явно отклоняет историческую форму 1.0. */
export const parseAnimatedBrowserReport = (reportText: string): AnimatedBrowserReport => {
  const reportValue = JSON.parse(reportText) as unknown;
  if (typeof reportValue === "object" && reportValue !== null && "schemaVersion" in reportValue && reportValue.schemaVersion === "1.0") {
    throw new Error("Browser-report версии 1.0 — историческое свидетельство без серверных длительностей; выполните новый прогон версии 1.1");
  }
  return animatedBrowserReportSchema.parse(reportValue);
};

/** Манифест рига, клипа, кадров и происхождения одной поставки. */
export const animatedVariantManifestSchema = z.object({
  /** Версия схемы анимационной поставки. */
  schemaVersion: z.literal("1.0"),
  /** ID плана, создавшего набор. */
  planId: z.literal("plan-8"),
  /** ID варианта, унаследованный от статического набора. */
  variantId: z.literal("keeper-passport-v1"),
  /** ID и SHA-256 исходной static-манифестации. */
  inputManifest: animatedArtifactSchema,
  /** SHA-256 исходной сцены и GLB Plan-7. */
  input: z.object({
    /** Исходная Blender-сцена Plan-7. */
    sourceBlend: animatedArtifactSchema,
    /** Автономный исходный GLB Plan-7. */
    staticGlb: animatedArtifactSchema,
  }).strict(),
  /** Версии инструментов, создавших результат. */
  toolchain: z.object({
    /** Версия Blender, создавшая scene/frames. */
    blender: z.string().min(1),
    /** Версия встроенного glTF exporter. */
    exporter: z.string().min(1),
  }).strict(),
  /** Общие raster параметры pose и clip кадров. */
  renderProfile: z.object({
    /** Blender EEVEE renderer. */
      /** Поле схемы с проверкой структуры поставки. */
engine: z.literal("BLENDER_EEVEE_NEXT"),
    /** Рендер-сэмплы на пиксель. */
    samples: z.literal(4),
    /** Состояние аппаратного ray tracing. */
    rayTracing: z.literal(false),
    /** Ширина кадра в пикселях. */
    width: z.literal(512),
    /** Высота кадра в пикселях. */
    height: z.literal(1024),
    /** Сохраняет ли кадр альфа-канал. */
    transparent: z.literal(true),
    /** Уровень lossless PNG сжатия для playback кадров. */
    pngCompressionLevel: z.literal(9),
  }).strict(),
  /** Проверенная топология исходной Blender-сцены. */
  rig: z.object({
    /** Имена костей и их endpoints/parent/roll. */
    bones: z.record(z.string(), rigBoneSchema),
    /** Число вершин объединённой mesh-геометрии. */
    vertexCount: z.number().int().positive(),
    /** Наибольшее число влияющих костей на одну вершину. */
    maximumInfluencesPerVertex: z.number().int().positive(),
    /** Имена сохранённых material slots. */
    materialNames: z.array(z.string().min(1)).min(1),
    /** Ожидаемые локальные rest transforms экспортированных GLB узлов. */
    glbRestTransforms: z.record(z.string(), z.object({
      /** Локальный translation glTF node. */
      translation: z.array(z.number()).length(3),
      /** Локальный quaternion glTF node. */
      rotation: z.array(z.number()).length(4),
      /** Локальный scale glTF node. */
      scale: z.array(z.number()).length(3),
    }).strict()),
    /** Ожидаемые inverse bind matrices в порядке skin.joints. */
    inverseBindMatrices: z.array(z.array(z.number()).length(16)).length(8),
  }).strict(),
  /** Зафиксированная скорость, длина клипа и семплы. */
  animation: z.object({
    /** Имя клипа glTF. */
    clipName: z.literal("lantern-swing"),
    /** Кадры в секунду. */
    fps: z.literal(24),
    /** Число PNG семплов без повторного seam кадра. */
    frameCount: z.literal(48),
    /** Длительность одного цикла в секундах. */
    durationSeconds: z.literal(2),
    /** Тип интерполяции glTF. */
    interpolation: z.literal("LINEAR"),
    /** Пять контрольных ключей, включая границу цикла. */
    keys: z.array(z.object({
      /** Номер кадра Blender. */
      frame: z.number().int().nonnegative(),
      /** Время ключа от начала клипа в секундах. */
      timeSeconds: z.number().nonnegative(),
      /** Подписанный угол локального Euler Y в градусах. */
      rotationYDegrees: z.number(),
    }).strict()).length(5),
    /** Пиковые измерения движения geometry и LanternGlass. */
    motionChecks: z.record(z.string(), z.object({
      /** Кадр, содержащий пиковый ключ. */
      frame: z.number().int().positive(),
      /** Максимальное движение vertex region предплечья. */
      forearmMaxDisplacementMeters: z.number().nonnegative(),
      /** Движение центроида LanternGlass от нейтрали. */
      lanternCentroidDisplacementMeters: z.number().nonnegative(),
    }).strict()).refine(/** Обрабатывает значение текущего шага. */ (checks) => Object.keys(checks).length === 2, "Ожидаются оба пиковых ключа движения"),
  }).strict(),
  /** Модельные версии и все raster доказательства. */
  artifacts: z.object({
    /** Сцена с bind pose и ригом без активного action. */
    riggedScene: animatedArtifactSchema,
    /** Сцена с циклическим клипом. */
    animatedScene: animatedArtifactSchema,
    /** GLB скелетного персонажа в neutral. */
    riggedGlb: animatedArtifactSchema,
    /** GLB модель и именованный клип. */
    animatedGlb: animatedArtifactSchema,
    /** Рисунки каждой контрольной позы. */
    poses: z.record(z.string(), animatedArtifactSchema),
    /** 48 PNG кадров по порядку времени. */
    frames: z.array(animatedArtifactSchema).length(48),
    /** Дополнительная граница замкнутого цикла. */
    seam: animatedArtifactSchema,
    /** Диагностический отчёт Blender. */
    blenderReport: animatedArtifactSchema,
  }).strict(),
  /** Отчёт браузерного измерения, добавляемый локальным стендом после прогона. */
  browserReport: animatedArtifactSchema.optional(),
  /** Указывает, что подключение Stake Engine не выполнялось. */
  stakeEngineIntegration: z.literal("deferred"),
}).strict();

/** Тип проверенного манифеста анимационного варианта. */
export type AnimatedVariantManifest = z.infer<typeof animatedVariantManifestSchema>;

/** Поля Blender отчёта, повторно сверяемые с манифестом и планом. */
const blenderReportSchema = z.object({
  /** Версия формы Blender отчёта. */
  schemaVersion: z.literal("1.0"),
  /** ID создающего плана. */
  planId: z.literal("plan-8"),
  /** Входной вариант. */
  variantId: z.literal("keeper-passport-v1"),
  /** Фактическая версия Blender. */
  blenderVersion: z.string().min(1),
  /** Реализация glTF экспортера. */
  exporterVersion: z.string().min(1),
  /** Число кадров за секунду. */
  fps: z.literal(24),
  /** Число пререндеренных кадров без seam. */
  frameCount: z.literal(48),
  /** Длительность клипа в секундах. */
  durationSeconds: z.number().min(1.999).max(2.001),
  /** Имя единственного action. */
  clipName: z.literal("lantern-swing"),
  /** Интерполяция ключей. */
  interpolation: z.literal("LINEAR"),
  /** Пять контрольных ключей, включая границу цикла. */
  keys: z.array(z.object({
    /** Номер кадра Blender. */
    frame: z.number().int().nonnegative(),
    /** Время ключа от начала клипа в секундах. */
    timeSeconds: z.number().nonnegative(),
    /** Подписанный угол локального Euler Y в градусах. */
    rotationYDegrees: z.number(),
  }).strict()).length(5),
  /** Движок и sampling настройки кадрирования. */
  renderEngine: z.literal("BLENDER_EEVEE_NEXT"),
  /** Фиксированное число EEVEE render samples. */
  renderSamples: z.literal(4),
  /** Ray tracing выключен в текущем воспроизводимом профиле. */
  rayTracing: z.literal(false),
  /** Blender topology и статистика веса. */
  rig: z.object({
    /** Число костей. */
    boneCount: z.number().int().positive(),
    /** Число исходных вершин. */
    vertexCount: z.number().int().positive(),
    /** Максимум групп костей на одну вершину. */
    maximumInfluencesPerVertex: z.number().int().positive(),
    /** Material slot names исходной модели. */
    materialNames: z.array(z.string()),
    /** Blender rest-space endpoints и parent связи. */
    topology: z.record(z.string(), rigBoneSchema),
  }).strict(),
  /** Свидетельства четырёх контрольных поз. */
  poses: z.record(z.string(), z.object({
    /** Мировые границы mesh в заданной позе. */
    bounds: z.object({
      /** Минимальные мировые координаты X/Y/Z. */
      min: z.tuple([z.number(), z.number(), z.number()]),
      /** Максимальные мировые координаты X/Y/Z. */
      max: z.tuple([z.number(), z.number(), z.number()]),
    }).strict(),
    /** Мировые границы после повторного импорта rigged.glb. */
    importedBounds: z.object({
      /** Минимальные мировые координаты X/Y/Z импортированной позы. */
      min: z.tuple([z.number(), z.number(), z.number()]),
      /** Максимальные мировые координаты X/Y/Z импортированной позы. */
      max: z.tuple([z.number(), z.number(), z.number()]),
    }).strict(),
    /** Локальные углы заданных костей в градусах. */
    transformDegrees: z.record(z.string(), z.array(z.number())),
  }).strict()),
  /** Точные измерения движения на ключевых пиках. */
  motionChecks: z.record(z.string(), z.object({
    /** Кадр, содержащий пиковый ключ. */
    frame: z.number().int().positive(),
    /** Максимальное движение vertex region предплечья. */
    forearmMaxDisplacementMeters: z.number().nonnegative(),
    /** Движение центроида LanternGlass от нейтрали. */
    lanternCentroidDisplacementMeters: z.number().nonnegative(),
  }).strict()).refine(/** Обрабатывает значение текущего шага. */ (checks) => Object.keys(checks).length === 2, "Ожидаются оба пиковых ключа движения"),
}).strict();

/** Настройки запуска локального Blender-пилота. */
export interface AnimatedPilotOptions {
  /** Путь к исполняемому Blender; по умолчанию ищется в PATH. */
  blenderExecutable?: string;
  /** Путь к Blender-скрипту для тестовой изоляции. */
  blenderScript?: string;
}

/** Прочитанные поля Blender отчёта, используемые для сборки манифеста. */
interface AnimatedBlenderReportSummary {
  /** Версия Blender, создавшая результаты. */
  blenderVersion: string;
  /** Версия glTF экспортера Blender. */
  exporterVersion: string;
  /** Частота кадров клипа. */
  fps: number;
  /** Число кадров клипа. */
  frameCount: number;
  /** Длительность клипа в секундах. */
  durationSeconds: number;
  /** Имя клипа. */
  clipName: string;
  /** Интерполяция ключей клипа. */
  interpolation: string;
  /** Пять контрольных ключей клипа. */
  keys: Array<{
    /** Номер кадра Blender. */
    frame: number;
    /** Время ключа от начала клипа. */
    timeSeconds: number;
    /** Подписанный угол локального Euler Y. */
    rotationYDegrees: number;
  }>;
  /** Движок рендера Blender. */
  renderEngine: string;
  /** Число сэмплов рендера. */
  renderSamples: number;
  /** Включён ли аппаратный ray tracing. */
  rayTracing: boolean;
  /** Измеренные пороговые движения. */
  motionChecks: Record<string, {
    /** Номер пикового кадра. */
    frame: number;
    /** Сдвиг геометрии предплечья. */
    forearmMaxDisplacementMeters: number;
    /** Сдвиг центроида фонаря. */
    lanternCentroidDisplacementMeters: number;
  }>;
  /** Статистика объединённого рига. */
  rig: {
    /** Проверенная топология костей. */
    topology: Record<string, z.infer<typeof rigBoneSchema>>;
    /** Число вершин исходной геометрии. */
    vertexCount: number;
    /** Максимум групп костей на одну вершину. */
    maximumInfluencesPerVertex: number;
    /** Материалы исходной модели. */
    materialNames: string[];
  };
}

/** Минимальный GLB node, достаточный для проверки рига и skin. */
interface AnimatedGltfNode {
  /** Читаемое имя узла. */
  name?: string;
  /** Индексы дочерних узлов. */
  children?: number[];
  /** Ссылка узла на mesh. */
  mesh?: number;
  /** Ссылка узла на skin. */
  skin?: number;
  /** Локальный перевод node. */
  translation?: number[];
  /** Локальный поворот node как xyzw quaternion. */
  rotation?: number[];
  /** Локальный масштаб node. */
  scale?: number[];
}

/** Минимальный glTF accessor для чтения skin и animation buffers. */
interface AnimatedGltfAccessor {
  /** Индекс bufferView в GLB. */
  bufferView?: number;
  /** Смещение accessor в bufferView. */
  byteOffset?: number;
  /** Тип числовых компонентов glTF. */
  componentType?: number;
  /** Количество значений. */
  count?: number;
  /** Число значений в записи. */
  type?: string;
  /** Сжатые данные доступа здесь не поддерживаются. */
  sparse?: unknown;
}

/** Минимальный primitive для проверки skin weights и материала. */
interface AnimatedGltfPrimitive {
  /** Accessor индексы атрибутов вершин. */
  attributes?: Record<string, number>;
  /** Материал примитива. */
  material?: number;
  /** Индексный accessor геометрического примитива. */
  indices?: number;
}

/** Узел материала и его PBR значения. */
interface AnimatedGltfMaterial {
  /** Имя material slot. */
  name?: string;
  /** glTF metallic/roughness набор. */
  pbrMetallicRoughness?: Record<string, unknown>;
  /** Остаточные поля материала, сравниваемые между версиями. */
  [key: string]: unknown;
}

/** Минимальное описание анимации glTF. */
interface AnimatedGltfAnimation {
  /** Имя анимации. */
  name?: string;
  /** Input/output buffers для каналов анимации. */
  samplers?: Array<{
    /** Индекс временного accessor. */
    input: number;
    /** Индекс accessor значений. */
    output: number;
    /** Способ интерполяции между ключами. */
    interpolation?: string;
  }>;
  /** Канал анимации и изменяемый узел. */
  channels?: Array<{
    /** Индекс sampler клипа. */
    sampler: number;
    /** Изменяемая цель анимации. */
    target: {
      /** Индекс узла glTF. */
      node: number;
      /** Имя анимируемого свойства узла. */
      path: string;
    };
  }>;
}

/** Структурные поля JSON части GLB для animated validation. */
interface AnimatedGltfDocument {
  /** Метаданные версии glTF. */
  asset?: {
    /** Версия формата glTF. */
    version?: string;
  };
  /** Все узлы сцены. */
  nodes?: AnimatedGltfNode[];
  /** Все skin joints. */
  skins?: Array<{
    /** Индексы костей скелета. */
    joints?: number[];
    /** Accessor матриц обратного bind transform. */
    inverseBindMatrices?: number;
    /** Индекс корневого узла скелета. */
    skeleton?: number;
  }>;
  /** Треугольные mesh-примитивы. */
  meshes?: Array<{
    /** Набор геометрических примитивов. */
    primitives?: AnimatedGltfPrimitive[];
  }>;
  /** Материалы и их свойства. */
  materials?: AnimatedGltfMaterial[];
  /** Анимационные клипы. */
  animations?: AnimatedGltfAnimation[];
  /** Accessors буферных данных. */
  accessors?: AnimatedGltfAccessor[];
  /** Срезы бинарной части. */
  bufferViews?: Array<{
    /** Индекс бинарного буфера. */
    buffer?: number;
    /** Смещение среза в бинарном буфере. */
    byteOffset?: number;
    /** Размер среза в байтах. */
    byteLength?: number;
    /** Шаг одной записи, если он задан. */
    byteStride?: number;
  }>;
  /** Описания GLB буфера. */
  buffers?: Array<{
    /** Длина данных glTF буфера. */
    byteLength?: number;
  }>;
  /** Встроенные image data ссылки. */
  images?: Array<{
    /** BufferView со встроенным изображением. */
    bufferView?: number;
    /** MIME-тип встроенной текстуры. */
    mimeType?: string;
  }>;
}

/** Разобранный JSON/BIN контейнер GLB 2.0. */
interface AnimatedGlbContainer {
  /** JSON glTF описание. */
  document: AnimatedGltfDocument;
  /** Содержимое BIN chunk. */
  binary: Buffer;
}

/** Проверенные skin/animation метрики glTF модели. */
export interface AnimatedGlbMetrics {
  /** Имена скелетных суставов. */
  joints: string[];
  /** Число примитивов с vertex skin weights. */
  weightedPrimitives: number;
  /** Число animation clips. */
  animationCount: number;
  /** Длительность найденного клипа в секундах. */
  durationSeconds: number;
  /** Имена material slots в GLB. */
  materialNames: string[];
  /** Число вложенных изображений. */
  imageCount: number;
  /** Максимальная измеренная вершина skin weights. */
  maximumWeightSumDelta: number;
  /** Проверенные контрольные значения времени и угла клипа. */
  motionKeysDegrees: number[];
}

/** Декодированные числовые записи accessor в порядке glTF. */
type AccessorRows = number[][];

/** Путь и байты для одного GLB артефакта при сравнении. */
interface GlbAsset {
  /** Абсолютный файл GLB. */
  path: string;
  /** Сырые байты GLB. */
  bytes: Buffer;
  /** JSON glTF документ. */
  document: AnimatedGltfDocument;
  /** Встроенный бинарный буфер. */
  binary: Buffer;
}

/** Возвращает SHA-256 точных байтов файла или строки. */
export const animatedSha256 = (bytes: Buffer | string): string => createHash("sha256").update(bytes).digest("hex");

/** Безопасно разбирает две части контейнера GLB 2.0. */
const parseGlb = (bytes: Buffer): AnimatedGlbContainer => {
  if (bytes.length < 20 || bytes.toString("ascii", 0, 4) !== "glTF") throw new Error("Файл не является GLB 2.0");
  if (bytes.readUInt32LE(4) !== 2 || bytes.readUInt32LE(8) !== bytes.length) throw new Error("Заголовок или длина GLB некорректны");
  let offset = 12;
  let json: AnimatedGltfDocument | undefined;
  let binary: Buffer | undefined;
  while (offset + 8 <= bytes.length) {
    const chunkLength = bytes.readUInt32LE(offset);
    const chunkType = bytes.readUInt32LE(offset + 4);
    offset += 8;
    if (chunkLength > bytes.length - offset) throw new Error("Часть GLB выходит за пределы контейнера");
    const chunk = bytes.subarray(offset, offset + chunkLength);
    if (chunkType === 0x4e4f534a) json = JSON.parse(chunk.toString("utf8").replace(/[\u0000\u0020]+$/u, "")) as AnimatedGltfDocument;
    if (chunkType === 0x004e4942) binary = chunk;
    offset += chunkLength;
  }
  if (offset !== bytes.length || !json || !binary || json.asset?.version !== "2.0") throw new Error("GLB не содержит корректные JSON и BIN части glTF 2.0");
  if ((json.buffers?.[0]?.byteLength ?? 0) > binary.length) throw new Error("BIN-часть GLB короче заявленного буфера");
  return { document: json, binary };
};

/** Возвращает число компонент для скалярного и векторного accessor. */
const accessorComponentCount = (type: string | undefined): number => {
  const counts: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16 };
  const count = type === undefined ? undefined : counts[type];
  if (count === undefined) throw new Error(`Неподдерживаемый тип accessor ${type ?? "не задан"}`);
  return count;
};

/** Декодирует небольшой accessor, включая межэлементный byteStride. */
const readAccessor = (document: AnimatedGltfDocument, binary: Buffer, accessorIndex: number): AccessorRows => {
  const accessor = document.accessors?.[accessorIndex];
  if (!accessor || accessor.bufferView === undefined || accessor.count === undefined || accessor.componentType === undefined) {
    throw new Error(`Accessor ${accessorIndex} не содержит обязательные данные`);
  }
  if (accessor.sparse !== undefined) throw new Error(`Sparse accessor ${accessorIndex} не поддерживается`);
  const view = document.bufferViews?.[accessor.bufferView];
  if (!view || (view.buffer ?? 0) !== 0 || view.byteLength === undefined) throw new Error(`BufferView accessor ${accessorIndex} некорректен`);
  const components = accessorComponentCount(accessor.type);
  const componentSizes: Record<number, number> = { 5121: 1, 5123: 2, 5125: 4, 5126: 4 };
  const size = componentSizes[accessor.componentType];
  if (size === undefined) throw new Error(`Тип компонента accessor ${accessorIndex} не поддержан`);
  const rowBytes = size * components;
  const stride = view.byteStride ?? rowBytes;
  if (stride < rowBytes) throw new Error(`ByteStride accessor ${accessorIndex} меньше длины строки`);
  const start = (view.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
  const end = start + Math.max(0, accessor.count - 1) * stride + rowBytes;
  if (start < 0 || end > binary.length || end > (view.byteOffset ?? 0) + view.byteLength) throw new Error(`Данные accessor ${accessorIndex} выходят за BIN буфер`);
  const readComponent = /** Обрабатывает значение текущего шага. */ (byteOffset: number): number => {
    if (accessor.componentType === 5121) return binary.readUInt8(byteOffset);
    if (accessor.componentType === 5123) return binary.readUInt16LE(byteOffset);
    if (accessor.componentType === 5125) return binary.readUInt32LE(byteOffset);
    return binary.readFloatLE(byteOffset);
  };
  return Array.from({ length: accessor.count }, /** Обрабатывает значение текущего шага. */ (_unused, row) =>
    Array.from({ length: components }, /** Обрабатывает значение текущего шага. */ (_component, column) => readComponent(start + row * stride + column * size)),
  );
};

/** Валидирует skin, веса, материал LanternGlass и анимационный клип GLB. */
export const inspectAnimatedGlb = async (bytes: Buffer, requireAnimation = true): Promise<AnimatedGlbMetrics> => {
  const { document, binary } = parseGlb(bytes);
  const nodes = document.nodes ?? [];
  const skins = document.skins ?? [];
  if (skins.length !== 1) throw new Error(`Ожидался один skin, получено ${skins.length}`);
  const skin = skins[0];
  if (!skin?.joints?.length || skin.inverseBindMatrices === undefined) throw new Error("Skin не содержит joints или inverseBindMatrices");
  const jointCount = skin.joints.length;
  const meshes = document.meshes ?? [];
  meshes.forEach(/** Проверяет, что каждый взвешенный mesh подключён к объявленному skin. */ (mesh, meshIndex) => {
    const hasSkinAttributes = mesh.primitives?.some(/** Находит skin-атрибуты геометрии. */ (primitive) => primitive.attributes?.JOINTS_0 !== undefined || primitive.attributes?.WEIGHTS_0 !== undefined) ?? false;
    if (!hasSkinAttributes) return;
    const meshNodes = nodes.filter(/** Находит все узлы, ссылающиеся на mesh. */ (node) => node.mesh === meshIndex);
    if (meshNodes.length === 0 || meshNodes.some(/** Проверяет skin каждого экземпляра mesh. */ (node) => node.skin !== 0)) throw new Error(`Mesh node для mesh ${meshIndex} не ссылается на проверяемый skin 0`);
  });
  const joints = skin.joints.map(/** Обрабатывает значение текущего шага. */ (index) => nodes[index]?.name ?? "");
  if (joints.some(/** Обрабатывает значение текущего шага. */ (name) => !name)) throw new Error("Skin содержит узел без имени кости");
  const requiredJoints = ["root", "spine", "neck", "head", "upper_arm.L", "upper_arm.R", "forearm.R", "hand.R"];
  for (const required of requiredJoints) if (!joints.includes(required)) throw new Error(`Skin GLB не содержит кость ${required}`);
  const weightsByJoint = new Map<number, number>();
  let weightedPrimitives = 0;
  let maximumWeightSumDelta = 0;
  let lanternHandWeights = 0;
  const materials = document.materials ?? [];
  const lanternMaterialIndex = materials.findIndex(/** Обрабатывает значение текущего шага. */ (material) => material.name === "LanternGlass");
  if (lanternMaterialIndex < 0) throw new Error("GLB не содержит material slot LanternGlass");
  for (const mesh of meshes) {
    for (const primitive of mesh.primitives ?? []) {
      const jointsAccessor = primitive.attributes?.JOINTS_0;
      const weightsAccessor = primitive.attributes?.WEIGHTS_0;
      const positionsAccessor = primitive.attributes?.POSITION;
      if (jointsAccessor === undefined || weightsAccessor === undefined || positionsAccessor === undefined) {
        throw new Error("Mesh primitive не содержит POSITION/JOINTS_0/WEIGHTS_0");
      }
      const positionRows = readAccessor(document, binary, positionsAccessor);
      if (positionRows.some(/** Проверяет все координаты вершины. */ (row) => row.some(/** Отсекает NaN и бесконечность в POSITION. */ (value) => !Number.isFinite(value)))) throw new Error("POSITION содержит нечисловые координаты");
      const jointRows = readAccessor(document, binary, jointsAccessor);
      const weightRows = readAccessor(document, binary, weightsAccessor);
      const positionCount = positionRows.length;
      if (jointRows.length !== weightRows.length || jointRows.length !== positionCount) throw new Error("Количество POSITION/JOINTS_0/WEIGHTS_0 не совпадает");
      weightedPrimitives += 1;
      for (let vertexIndex = 0; vertexIndex < jointRows.length; vertexIndex += 1) {
        const rowJoints = jointRows[vertexIndex] ?? [];
        const rowWeights = weightRows[vertexIndex] ?? [];
        if (rowJoints.some(/** Проверяет индекс каждого влияния в skin. */ (jointIndex) => !Number.isInteger(jointIndex) || jointIndex < 0 || jointIndex >= jointCount)) {
          throw new Error(`Индекс сустава vertex ${vertexIndex} выходит за диапазон [0, ${jointCount})`);
        }
        const sum = rowWeights.reduce(/** Обрабатывает значение текущего шага. */ (total, weight) => total + weight, 0);
        if (rowWeights.some(/** Обрабатывает значение текущего шага. */ (weight) => !Number.isFinite(weight) || weight < 0) || Math.abs(sum - 1) > 0.02) {
          throw new Error(`Некорректные веса vertex ${vertexIndex}: сумма ${sum}`);
        }
        maximumWeightSumDelta = Math.max(maximumWeightSumDelta, Math.abs(sum - 1));
        rowWeights.forEach(/** Обрабатывает значение текущего шага. */ (weight, influence) => {
          const jointIndex = rowJoints[influence];
          if (weight > 0.0001 && jointIndex !== undefined) weightsByJoint.set(jointIndex, (weightsByJoint.get(jointIndex) ?? 0) + weight);
        });
        if (primitive.material === lanternMaterialIndex) {
          rowWeights.forEach(/** Обрабатывает значение текущего шага. */ (weight, influence) => {
            if (weight > 0.0001 && rowJoints[influence] === joints.indexOf("hand.R")) lanternHandWeights += 1;
          });
        }
      }
    }
  }
  if (weightedPrimitives === 0 || (weightsByJoint.get(joints.indexOf("forearm.R")) ?? 0) <= 0) throw new Error("Skin веса не влияют на forearm.R");
  if (lanternHandWeights === 0) throw new Error("Material LanternGlass не связан с костью hand.R");
  const inverseBindRows = readAccessor(document, binary, skin.inverseBindMatrices);
  if (inverseBindRows.length !== skin.joints.length || inverseBindRows.some(/** Обрабатывает значение текущего шага. */ (row) => row.some(/** Обрабатывает значение текущего шага. */ (value) => !Number.isFinite(value)))) {
    throw new Error("Inverse bind matrices не совпадают с числом joints или содержат нечисловые значения");
  }
  const animations = document.animations ?? [];
  const materialNames = materials.map(/** Обрабатывает значение текущего шага. */ (material) => material.name ?? "");
  if (materialNames.some(/** Обрабатывает значение текущего шага. */ (name) => !name)) throw new Error("GLB содержит material без имени");
  if (!requireAnimation) {
    if (animations.length > 0) throw new Error("Ригованный GLB не должен содержать анимационные клипы");
    return { joints, weightedPrimitives, animationCount: 0, durationSeconds: 0, materialNames, imageCount: document.images?.length ?? 0, maximumWeightSumDelta, motionKeysDegrees: [] };
  }
  if (animations.length !== 1 || animations[0]?.name !== "lantern-swing") throw new Error("GLB должен содержать один именованный клип lantern-swing");
  const animation = animations[0];
  const nodeByName = new Map(nodes.map(/** Обрабатывает значение текущего шага. */ (node, index) => [node.name ?? "", index]));
  const forearmNode = nodeByName.get("forearm.R");
  if (forearmNode === undefined) throw new Error("Узел forearm.R не найден в GLB");
  if ((animation.channels?.length ?? 0) === 0 || (animation.samplers?.length ?? 0) === 0) throw new Error("Клип lantern-swing не содержит animation channels/samplers");
  const forearmRotationChannels = animation.channels?.filter(/** Находит rotation channels предплечья для проверки однозначности. */ (item) => item.target.node === forearmNode && item.target.path === "rotation") ?? [];
  if (forearmRotationChannels.length !== 1) throw new Error(`Клип должен содержать один rotation channel forearm.R, найдено ${forearmRotationChannels.length}`);
  const channel = forearmRotationChannels[0];
  const sampler = channel && animation?.samplers?.[channel.sampler];
  if (!channel || !sampler) throw new Error("Клип не содержит rotation channel forearm.R");
  if ((sampler.interpolation ?? "LINEAR") !== "LINEAR") throw new Error(`Sampler forearm.R использует ${sampler.interpolation}, ожидалась LINEAR интерполяция`);
  const times = readAccessor(document, binary, sampler.input);
  const rotations = readAccessor(document, binary, sampler.output);
  if (times.length !== rotations.length || times.length < 5) throw new Error(`Число animation inputs/outputs некорректно: ${times.length}/${rotations.length}`);
  if (times.some(/** Проверяет конечность и возрастание временных выборок. */ (row, index) => !Number.isFinite(row[0]) || (index > 0 && (row[0] ?? 0) <= (times[index - 1]?.[0] ?? 0)))) throw new Error("Времена ключей forearm.R должны быть конечными и строго возрастающими");
  const firstTime = times[0]?.[0] ?? Number.NaN;
  const lastTime = times[times.length - 1]?.[0] ?? Number.NaN;
  if (firstTime > 1 / 24 + 1e-3 || Math.abs(lastTime - 2) > 0.01) throw new Error(`Временной диапазон клипа ${firstTime}–${lastTime}с должен покрывать [0, 2]с`);
  const expectedTimes = [0, 0.5, 1, 1.5, 2];
  if (expectedTimes.some(/** Ищет каждую контрольную временную выборку. */ (time) => !times.some(/** Сверяет baked sample с контрольным моментом. */ (row) => Math.abs((row[0] ?? Number.NaN) - time) <= 1 / 24 + 1e-3))) throw new Error(`В клипе отсутствует одна из контрольных выборок: ${JSON.stringify(times)}`);
  const sampleRotation = /** Интерполирует quaternion с тем же LINEAR режимом, что требует glTF. */ (time: number): number[] => {
    let right = times.findIndex(/** Находит правую границу временного интервала. */ (row) => (row[0] ?? Infinity) >= time);
    if (right < 0) right = times.length - 1;
    const left = Math.max(0, right - 1);
    const leftTime = times[left]?.[0] ?? time;
    const rightTime = times[right]?.[0] ?? time;
    const amount = rightTime === leftTime ? 0 : Math.max(0, Math.min(1, (time - leftTime) / (rightTime - leftTime)));
    const a = rotations[left];
    const b = rotations[right];
    if (!a || !b || a.length !== 4 || b.length !== 4) throw new Error(`Некорректный quaternion при выборке ${time}с`);
    const dot = a.reduce(/** Вычисляет скалярное произведение для выбора кратчайшей дуги. */ (sum, value, index) => sum + value * (b[index] ?? 0), 0);
    const sign = dot < 0 ? -1 : 1;
    const quaternion = a.map(/** Смешивает компоненты соседних quaternion ключей. */ (value, index) => value * (1 - amount) + (b[index] ?? 0) * amount * sign);
    if (!quaternion || quaternion.length !== 4 || quaternion.some(/** Обрабатывает значение текущего шага. */ (value) => !Number.isFinite(value))) throw new Error(`Некорректный quaternion на ${time}с`);
    return quaternion;
  };
  const neutral = nodes[forearmNode]?.rotation ?? sampleRotation(1);
  const expectedAngles = [0, 15, 0, -15, 0];
  const keyAngles = expectedTimes.map(/** Возвращает подписанный локальный Y угол относительно neutral. */ (time) => {
    const current = sampleRotation(time);
    const sx = -(neutral[0] ?? 0), sy = -(neutral[1] ?? 0), sz = -(neutral[2] ?? 0), sw = neutral[3] ?? 1;
    const cx = current[0] ?? 0, cy = current[1] ?? 0, cz = current[2] ?? 0, cw = current[3] ?? 1;
    let dx = sw * cx + sx * cw + sy * cz - sz * cy;
    let dy = sw * cy - sx * cz + sy * cw + sz * cx;
    let dz = sw * cz + sx * cy - sy * cx + sz * cw;
    let dw = sw * cw - sx * cx - sy * cy - sz * cz;
    const length = Math.hypot(dx, dy, dz, dw);
    if (!Number.isFinite(length) || length < 0.999 || length > 1.001) throw new Error(`Кватернион forearm.R на ${time}с не является нормированным`);
    dx /= length; dy /= length; dz /= length; dw /= length;
    if (dw < 0) { dx = -dx; dy = -dy; dz = -dz; dw = -dw; }
    if (Math.max(Math.abs(dx), Math.abs(dz)) > 0.005) throw new Error(`forearm.R на ${time}с повёрнут не только вокруг локальной Y`);
    return 2 * Math.atan2(dy, dw) * 180 / Math.PI;
  });
  for (const [index, actual] of keyAngles.entries()) {
    const expected = expectedAngles[index] ?? Number.NaN;
    if (Math.abs(actual - expected) > 0.25) throw new Error(`forearm.R на ${expectedTimes[index]}с имеет Y угол ${actual.toFixed(3)}°, ожидалось ${expected}°`);
  }
  for (const item of animation.channels ?? []) {
    const itemSampler = animation.samplers?.[item.sampler];
    if (!itemSampler) throw new Error("Animation channel ссылается на отсутствующий sampler");
    const itemTimes = readAccessor(document, binary, itemSampler.input);
    const itemValues = readAccessor(document, binary, itemSampler.output);
    if (itemTimes.length !== itemValues.length || itemTimes.some(/** Проверяет конечность времени sampler. */ (row) => row.some(/** Проверяет конечность компонента времени. */ (value) => !Number.isFinite(value))) || itemValues.some(/** Проверяет конечность значений sampler. */ (row) => row.some(/** Проверяет конечность компонента значения. */ (value) => !Number.isFinite(value)))) throw new Error("Animation sampler содержит неверные или нечисловые accessor данные");
    if (item.target.node === forearmNode && item.target.path === "rotation") continue;
    const target = nodes[item.target.node];
    const rest = item.target.path === "translation" ? target?.translation ?? [0, 0, 0] : item.target.path === "rotation" ? target?.rotation ?? [0, 0, 0, 1] : item.target.path === "scale" ? target?.scale ?? [1, 1, 1] : undefined;
    if (!rest || itemValues.some(/** Сравнивает выборку с rest transform узла. */ (row) => row.some(/** Проверяет компоненту rest transform. */ (value, index) => Math.abs(value - (rest[index] ?? 0)) > 1e-4))) throw new Error(`Клип неожиданно анимирует ${target?.name ?? item.target.node}.${item.target.path}`);
  }
  return {
    joints,
    weightedPrimitives,
    animationCount: animations.length,
    durationSeconds: lastTime,
    materialNames,
    imageCount: document.images?.length ?? 0,
    maximumWeightSumDelta,
    motionKeysDegrees: keyAngles,
  };
};

/** Возвращает безопасный путь внутри корня принятой поставки. */
const resolveAnimatedArtifact = async (root: string, path: string): Promise<string> => {
  if (isAbsolute(path) || path.split(/[\\/]/u).includes("..")) throw new Error(`Небезопасный путь артефакта: ${path}`);
  const absolute = resolve(root, path);
  const relativePath = relative(root, absolute);
  if (relativePath === ".." || relativePath.startsWith(`..${sep}`) || isAbsolute(relativePath)) throw new Error(`Путь артефакта выходит из пакета: ${path}`);
  const actual = await realpath(absolute);
  const actualRelative = relative(await realpath(root), actual);
  if (actualRelative === ".." || actualRelative.startsWith(`..${sep}`) || isAbsolute(actualRelative)) throw new Error(`Файл артефакта разрешается вне пакета: ${path}`);
  return actual;
};

/** Проверяет SHA-256, размер и безопасное расположение файла пакета. */
const verifyAnimatedArtifact = async (root: string, artifact: z.infer<typeof animatedArtifactSchema>): Promise<Buffer> => {
  const path = await resolveAnimatedArtifact(root, artifact.path);
  const [bytes, fileStats] = await Promise.all([readFile(path), stat(path)]);
  if (fileStats.size !== artifact.bytes) throw new Error(`Размер ${artifact.path} не совпадает с манифестом`);
  if (animatedSha256(bytes) !== artifact.sha256) throw new Error(`SHA-256 ${artifact.path} не совпадает с манифестом`);
  return bytes;
};

/** Создаёт manifest artifact запись по уже сохранённому файлу. */
const animatedArtifact = async (root: string, path: string): Promise<z.infer<typeof animatedArtifactSchema>> => {
  const bytes = await readFile(join(root, path));
  return { path, sha256: animatedSha256(bytes), bytes: bytes.length };
};

/** Пересохраняет PNG кадр lossless и сверяет пиксели до и после. */
const recompressRenderedPng = async (path: string): Promise<void> => {
  const source = await readFile(path);
  const sourcePixels = await sharp(source).raw().toBuffer();
  const compressed = await sharp(source).png({ compressionLevel: 9, adaptiveFiltering: true, palette: false }).toBuffer();
  const compressedPixels = await sharp(compressed).raw().toBuffer();
  if (!sourcePixels.equals(compressedPixels)) throw new Error(`Lossless PNG оптимизация изменила пиксели: ${path}`);
  await writeFile(path, compressed);
};

/** Проверяет видимую рамку PNG по минимальному прозрачному полю 2%. */
const validateSafeFrame = async (root: string, artifact: z.infer<typeof animatedArtifactSchema>): Promise<void> => {
  const bytes = await verifyAnimatedArtifact(root, artifact);
  const metrics = await inspectRaster(bytes);
  if (metrics.format !== "png" || metrics.width !== 512 || metrics.height !== 1024 || !metrics.hasAlpha) {
    throw new Error(`Кадр ${artifact.path} должен быть PNG RGBA 512×1024`);
  }
  const bounds = metrics.alphaBounds;
  if (!bounds) throw new Error(`Кадр ${artifact.path} полностью прозрачен`);
  const insetX = Math.ceil(metrics.width * 0.02);
  const insetY = Math.ceil(metrics.height * 0.02);
  if (bounds.left < insetX || bounds.right >= metrics.width - insetX || bounds.top < insetY || bounds.bottom >= metrics.height - insetY) {
    throw new Error(`Кадр ${artifact.path} нарушает прозрачное поле 2%`);
  }
  if (metrics.cornerAlpha.some(/** Обрабатывает значение текущего шага. */ (alpha) => alpha !== 0)) throw new Error(`Углы кадра ${artifact.path} должны быть прозрачны`);
};

/** Читает image byte slices из контейнера GLB для сравнения сохранённых текстур. */
const embeddedImageHashes = (asset: GlbAsset): string[] => (asset.document.images ?? []).map(/** Обрабатывает значение текущего шага. */ (image) => {
  const view = image.bufferView === undefined ? undefined : asset.document.bufferViews?.[image.bufferView];
  if (!view || view.byteLength === undefined) throw new Error(`${asset.path}: image не встроен в GLB`);
  const start = view.byteOffset ?? 0;
  const bytes = asset.binary.subarray(start, start + view.byteLength);
  if (bytes.length !== view.byteLength) throw new Error(`${asset.path}: image bufferView обрезан`);
  return animatedSha256(bytes);
}).sort();

/** Проверяет, что две GLB версии сохраняют один набор материалов и текстур. */
const validateMaterialParity = (source: GlbAsset, result: GlbAsset): void => {
  const normalize = /** Обрабатывает значение текущего шага. */ (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(normalize);
    if (value !== null && typeof value === "object") {
      return Object.fromEntries(Object.entries(value).sort(/** Обрабатывает значение текущего шага. */ ([left], [right]) => left.localeCompare(right)).map(/** Обрабатывает значение текущего шага. */ ([key, child]) => [key, normalize(child)]));
    }
    return value;
  };
  const canonicalMaterials = /** Обрабатывает значение текущего шага. */ (asset: GlbAsset): string[] => (asset.document.materials ?? []).map(/** Обрабатывает значение текущего шага. */ (material) => JSON.stringify(normalize(material))).sort();
  if (JSON.stringify(canonicalMaterials(source)) !== JSON.stringify(canonicalMaterials(result))) {
    throw new Error(`${result.path}: набор или PBR свойства материалов отличаются от исходной модели`);
  }
  /** Возвращает распределение материала по геометрическим примитивам. */
  const assignments = (asset: GlbAsset): Array<{
    /** Имя назначенного material slot. */
    material: string;
    /** Число вершин назначенной области. */
    vertexCount: number;
    /** Число индексов назначенной области. */
    indexCount: number;
  }> => (asset.document.meshes ?? []).flatMap(/** Обрабатывает меш исходной GLB модели. */ (mesh) => (mesh.primitives ?? []).map(/** Обрабатывает примитив и его назначенный материал. */ (primitive) => {
    const material = asset.document.materials?.[primitive.material ?? -1]?.name;
    const positionAccessor = primitive.attributes?.POSITION;
    if (!material || positionAccessor === undefined) throw new Error(`${asset.path}: primitive не содержит material assignment или POSITION`);
    const vertexCount = asset.document.accessors?.[positionAccessor]?.count;
    const indexCount = primitive.indices === undefined ? vertexCount : asset.document.accessors?.[primitive.indices]?.count;
    if (vertexCount === undefined || indexCount === undefined) throw new Error(`${asset.path}: primitive material ${material} ссылается на отсутствующий accessor`);
    return { material, vertexCount, indexCount };
  })).sort(/** Стабилизирует порядок сравнения назначений. */ (a, b) => a.material.localeCompare(b.material) || a.vertexCount - b.vertexCount || a.indexCount - b.indexCount);
  if (JSON.stringify(assignments(source)) !== JSON.stringify(assignments(result))) {
    throw new Error(`${result.path}: material assignments по геометрическим примитивам отличаются от исходной модели`);
  }
  if (JSON.stringify(embeddedImageHashes(source)) !== JSON.stringify(embeddedImageHashes(result))) {
    throw new Error(`${result.path}: байты встроенных текстур отличаются от исходной модели`);
  }
};

/** Сверяет представимую в glTF иерархию с Blender topology из manifest. */
const validateGlbRigParents = (asset: GlbAsset, bones: Record<string, z.infer<typeof rigBoneSchema>>, restTransforms: AnimatedVariantManifest["rig"]["glbRestTransforms"], expectedInverseBindMatrices: number[][]): void => {
  const nodes = asset.document.nodes ?? [];
  const nodeIndexByName = new Map(nodes.map(/** Обрабатывает значение текущего шага. */ (node, index) => [node.name ?? "", index]));
  const parentByNode = new Map<number, number>();
  nodes.forEach(/** Обрабатывает значение текущего шага. */ (node, parentIndex) => node.children?.forEach(/** Обрабатывает значение текущего шага. */ (childIndex) => parentByNode.set(childIndex, parentIndex)));
  for (const [boneName, expected] of Object.entries(bones)) {
    const nodeIndex = nodeIndexByName.get(boneName);
    if (nodeIndex === undefined) throw new Error(`${asset.path}: отсутствует узел кости ${boneName}`);
    const node = nodes[nodeIndex];
    const transformValues = [...(node?.translation ?? [0, 0, 0]), ...(node?.rotation ?? [0, 0, 0, 1]), ...(node?.scale ?? [1, 1, 1])];
    if (transformValues.some(/** Обрабатывает значение текущего шага. */ (value) => !Number.isFinite(value))) throw new Error(`${asset.path}: кость ${boneName} имеет нечисловой rest transform`);
    const expectedTransform = restTransforms[boneName];
    const expectedValues = expectedTransform ? [...expectedTransform.translation, ...expectedTransform.rotation, ...expectedTransform.scale] : [];
    if (!expectedTransform || transformValues.some(/** Сравнивает component с допуском экспорта. */ (value, index) => Math.abs(value - (expectedValues[index] ?? Number.NaN)) > 1e-5)) throw new Error(`${asset.path}: rest transform ${boneName} отличается от профиля`);
    let parentNodeIndex = parentByNode.get(nodeIndex);
    let actualBoneParent: string | null = null;
    while (parentNodeIndex !== undefined) {
      const parentName = nodes[parentNodeIndex]?.name;
      if (parentName && parentName in bones) {
        actualBoneParent = parentName;
        break;
      }
      parentNodeIndex = parentByNode.get(parentNodeIndex);
    }
    if (actualBoneParent !== expected.parent) {
      throw new Error(`${asset.path}: parent узла ${boneName} ${actualBoneParent ?? "<нет>"} не совпадает с ${expected.parent ?? "<нет>"}`);
    }
  }
  const skin = asset.document.skins?.[0];
  if (!skin?.joints || skin.inverseBindMatrices === undefined || skin.joints.length !== expectedInverseBindMatrices.length) throw new Error(`${asset.path}: skin не соответствует профилю inverse bind matrices`);
  const matrices = readAccessor(asset.document, asset.binary, skin.inverseBindMatrices);
  for (const [matrixIndex, matrix] of matrices.entries()) {
    const expected = expectedInverseBindMatrices[matrixIndex];
    if (!expected || matrix.some(/** Сверяет элемент матрицы с профилем. */ (value, index) => !Number.isFinite(value) || Math.abs(value - (expected[index] ?? Number.NaN)) > 1e-5)) throw new Error(`${asset.path}: inverse bind matrix ${matrixIndex} отличается от профиля`);
  }
};

/** Читает GLB на диск и возвращает его проверенные JSON/BIN части. */
const readGlbAsset = async (path: string): Promise<GlbAsset> => {
  const bytes = await readFile(path);
  const parsed = parseGlb(bytes);
  return { path, bytes, document: parsed.document, binary: parsed.binary };
};

/** Извлекает независимый GLB rest-профиль для повторной проверки обоих экспортов. */
const extractGlbRestProfile = (asset: GlbAsset, boneNames: string[]): {
  /** Локальные rest transforms костных узлов. */
  transforms: AnimatedVariantManifest["rig"]["glbRestTransforms"];
  /** Матрицы обратного bind transform. */
  inverseBindMatrices: number[][];
} => {
  const nodes = asset.document.nodes ?? [];
  const transforms = Object.fromEntries(boneNames.map(/** Находит transform кости по имени из профиля. */ (name) => {
    const node = nodes.find(/** Сопоставляет имя узла и кости. */ (item) => item.name === name);
    if (!node) throw new Error(`${asset.path}: отсутствует rest node ${name}`);
    return [name, { translation: node.translation ?? [0, 0, 0], rotation: node.rotation ?? [0, 0, 0, 1], scale: node.scale ?? [1, 1, 1] }];
  }));
  const skin = asset.document.skins?.[0];
  if (!skin || skin.inverseBindMatrices === undefined) throw new Error(`${asset.path}: отсутствуют inverse bind matrices`);
  return { transforms, inverseBindMatrices: readAccessor(asset.document, asset.binary, skin.inverseBindMatrices) };
};

/** Настройки проверки анимационного манифеста для режима локального повторного замера. */
interface AnimatedVariantValidationOptions {
  /** Разрешает открыть пакет с историческим browser-report 1.0 для нового замера; не делает его актуальной приёмкой. */
  allowHistoricalBrowserReport?: boolean;
}

/** Проверяет complete-манифест Plan-8 и повторно сверяет все входы/выходы.
 * @param manifestPath Путь к манифесту анимационной поставки.
 * @param options Настройки проверки; актуальная приёмка по умолчанию отклоняет исторический report 1.0.
 * @returns Проверенный манифест пакета.
 */
export const validateAnimatedVariantManifest = async (
  manifestPath: string,
  options: AnimatedVariantValidationOptions = {},
): Promise<AnimatedVariantManifest> => {
  const resolvedManifestPath = resolve(manifestPath);
  const root = dirname(resolvedManifestPath);
  const manifest = animatedVariantManifestSchema.parse(JSON.parse(await readFile(resolvedManifestPath, "utf8")) as unknown);
  const artifactPaths = [
    manifest.inputManifest, manifest.input.sourceBlend, manifest.input.staticGlb,
    manifest.artifacts.riggedScene, manifest.artifacts.animatedScene,
    manifest.artifacts.riggedGlb, manifest.artifacts.animatedGlb,
    manifest.artifacts.seam, manifest.artifacts.blenderReport,
    ...Object.values(manifest.artifacts.poses), ...manifest.artifacts.frames,
    ...(manifest.browserReport ? [manifest.browserReport] : []),
  ];
  await Promise.all(artifactPaths.map(/** Обрабатывает значение текущего шага. */ (artifact) => verifyAnimatedArtifact(root, artifact)));
  const copiedInputPath = await resolveAnimatedArtifact(root, manifest.inputManifest.path);
  const sourceManifest: StaticVariantManifest = await validateStaticVariantManifest(copiedInputPath);
  if (sourceManifest.variantId !== manifest.variantId) throw new Error("Поставка ссылается на другой исходный вариант");
  const sourceManifestBytes = await readFile(copiedInputPath);
  if (animatedSha256(sourceManifestBytes) !== manifest.inputManifest.sha256) throw new Error("Копия исходного манифеста не совпадает с указанным хэшем");
  if (sourceManifest.artifacts.source.sha256 !== manifest.input.sourceBlend.sha256 || sourceManifest.artifacts.glb.sha256 !== manifest.input.staticGlb.sha256) {
    throw new Error("Хэши исходной сцены или GLB не совпадают с Plan-7 манифестом");
  }
  const riggedGlbPath = await resolveAnimatedArtifact(root, manifest.artifacts.riggedGlb.path);
  const animatedGlbPath = await resolveAnimatedArtifact(root, manifest.artifacts.animatedGlb.path);
  const sourceGlbPath = await resolveAnimatedArtifact(dirname(copiedInputPath), sourceManifest.artifacts.glb.path);
  const glbAssets = await Promise.all([sourceGlbPath, riggedGlbPath, animatedGlbPath].map(readGlbAsset));
  const sourceGlb = glbAssets[0];
  const riggedGlb = glbAssets[1];
  const animatedGlb = glbAssets[2];
  if (!sourceGlb || !riggedGlb || !animatedGlb) throw new Error("Не удалось прочитать все исходные GLB версии");
  const reportBuffer = await verifyAnimatedArtifact(root, manifest.artifacts.blenderReport);
  const report = blenderReportSchema.parse(JSON.parse(reportBuffer.toString("utf8")) as unknown);
  if (JSON.stringify(report.rig.topology) !== JSON.stringify(manifest.rig.bones)) throw new Error("Blender topology в отчёте не совпадает с манифестом");
  if (report.rig.vertexCount !== manifest.rig.vertexCount || report.rig.maximumInfluencesPerVertex !== manifest.rig.maximumInfluencesPerVertex) {
    throw new Error("Blender статистика веса не совпадает с манифестом");
  }
  const expectedKeys = [
    { frame: 0, timeSeconds: 0, rotationYDegrees: 0 },
    { frame: 12, timeSeconds: 0.5, rotationYDegrees: 15 },
    { frame: 24, timeSeconds: 1, rotationYDegrees: 0 },
    { frame: 36, timeSeconds: 1.5, rotationYDegrees: -15 },
    { frame: 48, timeSeconds: 2, rotationYDegrees: 0 },
  ];
  if (JSON.stringify(report.keys) !== JSON.stringify(expectedKeys) || JSON.stringify(report.keys) !== JSON.stringify(manifest.animation.keys)) {
    throw new Error("Blender ключи не совпадают с точным профилем lantern-swing");
  }
  for (const movement of Object.values(report.motionChecks)) {
    if (movement.forearmMaxDisplacementMeters < 0.0095 || movement.lanternCentroidDisplacementMeters < 0.0045) {
      throw new Error("Blender отчёт не подтверждает пороги движения forearm/LanternGlass");
    }
  }
  const neutralBounds = report.poses.neutral?.bounds;
  if (!neutralBounds) throw new Error("В Blender отчёте отсутствует neutral pose");
  const expectedPoses = {
    neutral: {},
    "arm-left-up": { "upper_arm.L": [0, 60, 0] },
    "arm-right-forward": { "upper_arm.R": [-35, 0, 0] },
    "head-turn": { head: [0, 0, 30] },
  };
  if (Object.keys(report.poses).length !== Object.keys(expectedPoses).length) throw new Error("Ожидаются ровно четыре контрольные позы Blender/GLB");
  for (const [poseId, transforms] of Object.entries(expectedPoses)) {
    const pose = report.poses[poseId];
    if (!pose || JSON.stringify(pose.transformDegrees) !== JSON.stringify(transforms)) throw new Error(`Трансформ контрольной позы ${poseId} не совпадает с таблицей плана`);
    for (const axis of ["min", "max"] as const) {
      const source = pose.bounds[axis];
      const imported = pose.importedBounds[axis];
      if (source.some(/** Сравнивает одну координату позы с импортированным GLB. */ (value, index) => Math.abs(value - (imported[index] ?? Number.NaN)) > 0.005)) {
        throw new Error(`Контрольная поза ${poseId} после повторного импорта GLB отличается более чем на 5 мм`);
      }
    }
  }
  const sourceDimensions = sourceManifest.artifacts.glbMetrics.dimensions;
  const neutralDimensions = [
    neutralBounds.max[0] - neutralBounds.min[0],
    neutralBounds.max[2] - neutralBounds.min[2],
    neutralBounds.max[1] - neutralBounds.min[1],
  ];
  for (const [index, axis] of ["x", "y", "z"].entries()) {
    const expected = sourceDimensions[axis as keyof typeof sourceDimensions];
    const actual = neutralDimensions[index] ?? 0;
    if (Math.abs(actual - expected) / expected > 0.01) throw new Error(`Neutral Blender bbox по оси ${axis} отличается от Plan-7 более чем на 1%`);
  }
  const riggedMetrics = await inspectAnimatedGlb(riggedGlb.bytes, false);
  const animatedMetrics = await inspectAnimatedGlb(animatedGlb.bytes);
  validateGlbRigParents(riggedGlb, manifest.rig.bones, manifest.rig.glbRestTransforms, manifest.rig.inverseBindMatrices);
  validateGlbRigParents(animatedGlb, manifest.rig.bones, manifest.rig.glbRestTransforms, manifest.rig.inverseBindMatrices);
  validateMaterialParity(sourceGlb, riggedGlb);
  validateMaterialParity(sourceGlb, animatedGlb);
  for (const [poseId, artifact] of Object.entries(manifest.artifacts.poses)) {
    if (!new Set(["neutral", "arm-left-up", "arm-right-forward", "head-turn"]).has(poseId)) throw new Error(`Неизвестная контрольная поза ${poseId}`);
    await validateSafeFrame(root, artifact);
  }
  if (Object.keys(manifest.artifacts.poses).length !== 4) throw new Error("Ожидаются ровно четыре контрольные позы");
  for (const frame of [...manifest.artifacts.frames, manifest.artifacts.seam]) await validateSafeFrame(root, frame);
  if (riggedMetrics.animationCount !== 0) throw new Error("rigged.glb не должен содержать анимационные клипы");
  if (animatedMetrics.materialNames.join("\n") !== manifest.rig.materialNames.join("\n")) throw new Error("Material slots в animated.glb не совпадают с rig manifest");
  if (manifest.browserReport) {
    const reportBytes = await verifyAnimatedArtifact(root, manifest.browserReport);
    const reportValue = JSON.parse(reportBytes.toString("utf8")) as unknown;
    const isHistoricalReport = typeof reportValue === "object" && reportValue !== null
      && "schemaVersion" in reportValue && reportValue.schemaVersion === "1.0";
    if (!(options.allowHistoricalBrowserReport && isHistoricalReport)) {
      const report = parseAnimatedBrowserReport(reportBytes.toString("utf8"));
      if (report.assetPayloadBytes !== report.methods.glb.payloadBytes + report.methods.prerender.payloadBytes) throw new Error("Сумма payload в browser-report не совпадает с отдельными методами");
      const expectedBudgets = {
        glb: { load: report.methods.glb.loadMs <= 2000, frameP95: isAnimatedFrameP95WithinBudget(report.methods.glb.p95FrameMs), payload: report.methods.glb.payloadBytes <= 20 * 1024 * 1024 },
        prerender: { load: report.methods.prerender.loadMs <= 2000, frameP95: isAnimatedFrameP95WithinBudget(report.methods.prerender.p95FrameMs), payload: report.methods.prerender.payloadBytes <= 20 * 1024 * 1024 },
        totalPayload: report.assetPayloadBytes <= 20 * 1024 * 1024,
      };
      if (JSON.stringify(expectedBudgets) !== JSON.stringify(report.budgets)) throw new Error("Budget статусы browser-report не совпадают с метриками");
      if (report.measurementDurationMs.glb < 30_000 || report.measurementDurationMs.glb > 31_000 || report.measurementDurationMs.prerender < 30_000 || report.measurementDurationMs.prerender > 31_000) {
        throw new Error("Browser-report содержит измерительные окна вне диапазона 30 000–31 000 мс");
      }
    }
  }
  return manifest;
};

/** Выполняет Blender subprocess и дожидается кода завершения. */
const runBlender = async (executable: string, sourcePath: string, scriptPath: string, manifestPath: string, outputPath: string): Promise<void> => {
  await new Promise<void>(/** Обрабатывает значение текущего шага. */ (resolvePromise, rejectPromise) => {
    const child = spawn(executable, ["-b", sourcePath, "--python", scriptPath, "--", "--manifest", manifestPath, "--output", outputPath], { stdio: "inherit" });
    child.once("error", rejectPromise);
    child.once("exit", /** Обрабатывает значение текущего шага. */ (code, signal) => {
      if (code === 0) resolvePromise();
      else rejectPromise(new Error(`Blender завершился с кодом ${String(code)}${signal ? ` (${signal})` : ""}`));
    });
  });
};

/** Создаёт отдельный Plan-8 output из точного keeper-passport-v1 комплекта. */
export const createAnimatedPilot = async (
  staticManifestPath: string,
  outputPath: string,
  options: AnimatedPilotOptions = {},
): Promise<AnimatedVariantManifest> => {
  const sourceManifestPath = resolve(staticManifestPath);
  const staticManifest = await validateStaticVariantManifest(sourceManifestPath);
  if (staticManifest.variantId !== "keeper-passport-v1") throw new Error("Plan-8 принимает только keeper-passport-v1");
  const outputRoot = resolve(outputPath);
  try {
    await stat(outputRoot);
    throw new Error(`Каталог ${outputRoot} уже существует; выберите новый путь, чтобы не перезаписывать результат`);
  } catch (error) {
    if (error instanceof Error && !("code" in error && error.code === "ENOENT")) throw error;
  }
  const staticRoot = dirname(sourceManifestPath);
  const inputRoot = join(outputRoot, "input");
  const copiedManifestPath = join(inputRoot, "manifest.json");
  const sourceBlendPath = join(inputRoot, staticManifest.artifacts.source.path);
  const scriptPath = options.blenderScript
    ? resolve(options.blenderScript)
    : fileURLToPath(new URL("../scripts/blender/build_animated_pilot.py", import.meta.url));
  const blenderExecutable = options.blenderExecutable ?? "blender";
  await mkdir(outputRoot, { recursive: false });
  try {
    await cp(staticRoot, inputRoot, { recursive: true, errorOnExist: true, force: false });
    const copiedManifest = await validateStaticVariantManifest(copiedManifestPath);
    await runBlender(blenderExecutable, sourceBlendPath, scriptPath, copiedManifestPath, outputRoot);
    for (let frame = 0; frame < 48; frame += 1) {
      await recompressRenderedPng(join(outputRoot, "frames", `frame-${String(frame).padStart(3, "0")}.png`));
    }
    await recompressRenderedPng(join(outputRoot, "seam.png"));
    const report = JSON.parse(await readFile(join(outputRoot, "blender-report.json"), "utf8")) as AnimatedBlenderReportSummary;
    const pathForInput = /** Обрабатывает значение текущего шага. */ (path: string): string => `input/${path}`;
    const inputManifestArtifact = await animatedArtifact(outputRoot, "input/manifest.json");
    const inputSceneArtifact = await animatedArtifact(outputRoot, pathForInput(copiedManifest.artifacts.source.path));
    const inputGlbArtifact = await animatedArtifact(outputRoot, pathForInput(copiedManifest.artifacts.glb.path));
    const artifacts = {
      riggedScene: await animatedArtifact(outputRoot, "rigged.blend"),
      animatedScene: await animatedArtifact(outputRoot, "animated.blend"),
      riggedGlb: await animatedArtifact(outputRoot, "rigged.glb"),
      animatedGlb: await animatedArtifact(outputRoot, "animated.glb"),
      poses: Object.fromEntries(await Promise.all(["neutral", "arm-left-up", "arm-right-forward", "head-turn"].map(/** Обрабатывает значение текущего шага. */ async (poseId) => [poseId, await animatedArtifact(outputRoot, `poses/${poseId}.png`)] as const))),
      frames: await Promise.all(Array.from({ length: 48 }, /** Обрабатывает значение текущего шага. */ (_unused, index) => animatedArtifact(outputRoot, `frames/frame-${String(index).padStart(3, "0")}.png`))),
      seam: await animatedArtifact(outputRoot, "seam.png"),
      blenderReport: await animatedArtifact(outputRoot, "blender-report.json"),
    };
    const glbRestProfile = extractGlbRestProfile(await readGlbAsset(join(outputRoot, "rigged.glb")), Object.keys(report.rig.topology));
    const manifest = animatedVariantManifestSchema.parse({
      schemaVersion: "1.0",
      planId: "plan-8",
      variantId: staticManifest.variantId,
      inputManifest: inputManifestArtifact,
      input: { sourceBlend: inputSceneArtifact, staticGlb: inputGlbArtifact },
      toolchain: { blender: report.blenderVersion, exporter: report.exporterVersion },
      renderProfile: { engine: report.renderEngine, samples: report.renderSamples, rayTracing: report.rayTracing, width: 512, height: 1024, transparent: true, pngCompressionLevel: 9 },
      rig: {
        bones: report.rig.topology,
        vertexCount: report.rig.vertexCount,
        maximumInfluencesPerVertex: report.rig.maximumInfluencesPerVertex,
        materialNames: report.rig.materialNames,
        glbRestTransforms: glbRestProfile.transforms,
        inverseBindMatrices: glbRestProfile.inverseBindMatrices,
      },
      animation: {
        clipName: report.clipName,
        fps: report.fps,
        frameCount: report.frameCount,
        durationSeconds: 2,
        interpolation: report.interpolation,
        keys: report.keys,
        motionChecks: report.motionChecks,
      },
      artifacts,
      stakeEngineIntegration: "deferred",
    });
    await writeFile(join(outputRoot, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`, { flag: "wx" });
    await validateAnimatedVariantManifest(join(outputRoot, "manifest.json"));
    return manifest;
  } catch (error) {
    await rm(outputRoot, { recursive: true, force: true });
    throw error;
  }
};
