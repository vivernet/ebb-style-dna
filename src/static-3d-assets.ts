import { createHash, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { copyFile, lstat, mkdir, readFile, readdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { inspectRaster, validateRaster, type RasterMetrics } from "./image-assets.js";
import { createHandoff } from "./operations.js";
import { model3dProfileSchema, stylePassportSchema, type Model3dProfile, type StylePassport } from "./style.js";
import { z } from "zod";

/** Поддерживаемые способы передачи стилевого задания в 3D-пилоте. */
const styleInputMethodSchema = z.enum(["passport", "free-description"]);

/** Файл и его контрольная сумма в одном наборе модели. */
const artifactSchema = z.object({
  /** Путь файла относительно корня пакета. */
  path: z.string().min(1),
  /** SHA-256 исходных байтов файла. */
  sha256: z.string().regex(/^[a-f0-9]{64}$/u),
}).strict();

/** Имя и версия фактически использованного стилевого задания. */
const styleInputSchema = z.object({
  /** Метод передачи задания. */
  method: styleInputMethodSchema,
  /** Стабильный идентификатор входного текста или handoff. */
  id: z.string().min(1),
  /** Редакция текста задания. */
  revision: z.number().int().positive(),
  /** Путь точных байтов задания относительно корня пакета. */
  path: z.string().min(1),
  /** SHA-256 точных байтов задания. */
  sha256: z.string().regex(/^[a-f0-9]{64}$/u),
}).strict();

/** Сверка GLB, сделанная независимым от Blender парсером приложения. */
const glbMetricsSchema = z.object({
  /** Число узлов сцены в контейнере glTF. */
  nodeCount: z.number().int().nonnegative(),
  /** Число мешей в контейнере glTF. */
  meshCount: z.number().int().nonnegative(),
  /** Число треугольников во всех примитивах. */
  triangleCount: z.number().int().nonnegative(),
  /** Число материалов в контейнере glTF. */
  materialCount: z.number().int().nonnegative(),
  /** Число встроенных изображений, прошедших декодирование. */
  imageCount: z.number().int().nonnegative(),
  /** Лицевая ось модели из glTF user extras. */
  frontAxis: z.string().min(1),
  /** Измеренные габариты X/Y/Z в метрах после учёта узловых преобразований. */
  dimensions: z.object({
    /** Размер по оси X. */
    x: z.number().positive(),
    /** Размер по оси Y. */
    y: z.number().positive(),
    /** Размер по оси Z. */
    z: z.number().positive(),
  }).strict(),
  /** Мировые границы mesh-геометрии после обхода узлов. */
  bounds: z.object({
    /** Минимальные мировые координаты X, Y, Z. */
    min: z.tuple([z.number(), z.number(), z.number()]),
    /** Максимальные мировые координаты X, Y, Z. */
    max: z.tuple([z.number(), z.number(), z.number()]),
  }).strict().optional(),
  /** Проверенные форматы и размеры встроенных текстур. */
  textures: z.array(z.object({
    /** MIME-тип изображения, объявленный в GLB. */
    mimeType: z.string().min(1),
    /** Ширина декодированного изображения. */
    width: z.number().int().positive(),
    /** Высота декодированного изображения. */
    height: z.number().int().positive(),
  }).strict()),
}).strict();

/** Измерения исходного Blender-объекта до сериализации в GLB. */
const sourceMetricsSchema = z.object({
  /** Число экспортируемых объектов Blender. */
  objectCount: z.number().int().positive(),
  /** Число экспортируемых мешей Blender. */
  meshCount: z.number().int().positive(),
  /** Число треугольников исходного меша после триангуляции. */
  triangleCount: z.number().int().positive(),
  /** Число назначенных исходному мешу материалов. */
  materialCount: z.number().int().positive(),
  /** Число текстурных изображений, использованных материалами. */
  imageCount: z.number().int().positive(),
}).strict();

/** Поля исходной и экспортированной сцены одной версии ассета. */
const staticVariantSchema = z.object({
  /** SHA-256 исходного Blender-файла. */
  source: artifactSchema,
  /** SHA-256 автономного GLB. */
  glb: artifactSchema,
  /** SHA-256 соответствующего PNG-кадра. */
  frame: artifactSchema,
  /** SHA-256 текстуры, встроенной в GLB и запакованной в Blender-сцену. */
  texture: artifactSchema,
  /** Метрики статического GLB. */
  glbMetrics: glbMetricsSchema,
  /** Метрики Blender-сцены до сериализации в GLB. */
  sourceMetrics: sourceMetricsSchema,
  /** Метрики кадра после декодирования. */
  frameMetrics: z.object({
    /** Декодированный формат контейнера. */
    format: z.enum(["png", "webp", "jpeg"]),
    /** Ширина кадра в пикселях. */
    width: z.number().int().positive(),
    /** Высота кадра в пикселях. */
    height: z.number().int().positive(),
    /** Значения alpha в четырёх углах по часовой стрелке. */
    cornerAlpha: z.tuple([z.number(), z.number(), z.number(), z.number()]),
    /** Число пикселей с alpha меньше 255. */
    nonOpaquePixels: z.number().int().nonnegative(),
  }).strict(),
}).strict();

/** Версионируемый перечень артефактов и происхождения 3D-варианта. */
export const staticVariantManifestSchema = z.object({
  /** Версия формы манифеста статического ассета. */
  schemaVersion: z.literal("1.0"),
  /** План, в рамках которого создан комплект. */
  planId: z.literal("plan-7"),
  /** Уникальный идентификатор варианта пилота. */
  variantId: z.string().regex(/^[a-z0-9-]{1,120}$/u),
  /** Идентификатор стиля исходного паспорта. */
  styleId: z.string().min(1),
  /** Редакция утверждённого паспорта. */
  revision: z.number().int().positive(),
  /** Идентификатор брифа. */
  briefId: z.string().min(1),
  /** Уникальный идентификатор задания генерации варианта. */
  jobId: z.string().uuid(),
  /** Метод передачи стилевого задания. */
  method: styleInputMethodSchema,
  /** Фактическое задание, использованное при создании модели. */
  styleInput: styleInputSchema,
  /** Версия Blender и сборка, создавшие сцену. */
  blender: z.object({
    /** Человекочитаемая версия Blender. */
    version: z.string().min(1),
    /** Хэш сборки Blender. */
    buildHash: z.string().min(1),
    /** Версия встроенного glTF-экспортера. */
    exporterVersion: z.string().min(1),
  }).strict(),
  /** Контракт геометрии, текстур и камеры. */
  modelProfile: model3dProfileSchema,
  /** Растровые требования пререндера. */
  frameProfile: z.object({
    /** Формат PNG из профиля брифа. */
    format: z.literal("PNG"),
    /** Ширина кадра в пикселях. */
    width: z.number().int().positive(),
    /** Высота кадра в пикселях. */
    height: z.number().int().positive(),
    /** Требуемая прозрачность фона. */
    background: z.enum(["transparent", "opaque"]),
  }).strict(),
  /** Исходная сцена, GLB, PNG и технические метрики. */
  artifacts: staticVariantSchema,
}).strict().superRefine(
  /** Сверяет манифестный PNG-профиль с переданным 3D handoff. */
  (manifest, context) => {
    const render = manifest.modelProfile.render;
    for (const key of ["format", "width", "height", "background"] as const) {
      if (manifest.frameProfile[key] !== render[key]) {
        context.addIssue({ code: "custom", path: ["frameProfile", key], message: "Профиль кадра не совпадает с handoff" });
      }
    }
  },
);

/** Схема манифеста приёма одного внешнего GLB/PNG-возврата. */
export const staticReturnManifestSchema = z.object({
  /** Версия контракта возврата статического ассета. */
  schemaVersion: z.literal("1.0"),
  /** Исходный ID варианта, переданного во внешний рендер. */
  variantId: z.string().regex(/^[a-z0-9-]{1,120}$/u),
  /** Идентификатор отдельной возвращённой версии. */
  returnId: z.string().regex(/^[a-z0-9-]{1,120}$/u),
  /** SHA-256 неизменяемого исходного задания. */
  requestSha256: z.string().regex(/^[a-f0-9]{64}$/u),
  /** Файлы возврата и хэши байтов. */
  files: z.array(z.object({
    /** Тип выходного файла. */
    role: z.enum(["glb", "frame"]),
    /** Путь файла относительно каталога манифеста возврата. */
    path: z.string().min(1),
    /** SHA-256 байтов результата. */
    sha256: z.string().regex(/^[a-f0-9]{64}$/u),
  }).strict()).length(2),
}).strict();

/** Структурированная оценка статического результата после просмотра GLB и кадра. */
export const staticVisualAssessmentSchema = z.object({
  /** Версия формы художественной оценки. */
  schemaVersion: z.literal("1.0"),
  /** ID оцениваемого варианта. */
  variantId: z.string().regex(/^[a-z0-9-]{1,120}$/u),
  /** Кто заполнил художественные наблюдения и баллы. */
  evaluator: z.string().min(1),
  /** Название и версия независимого просмотрщика GLB. */
  viewer: z.object({
    /** Приложение, открывшее GLB для визуальной проверки. */
    application: z.string().min(1),
    /** Версия приложения и GLB-импортёра. */
    version: z.string().min(1),
    /** Обозначает независимость просмотрщика от Blender. */
    independentOfBlender: z.literal(true),
  }).strict(),
  /** SHA-256 GLB, открытого в независимом просмотрщике. */
  glbSha256: z.string().regex(/^[a-f0-9]{64}$/u),
  /** Отдельный технический статус, не выводимый из художественных баллов. */
  technicalStatus: z.enum(["PASS", "FAIL", "BLOCKED"]),
  /** Проверка соответствия конкретному пункту брифа. */
  brief: z.object({
    /** Балл 0 — нет, 1 — частично, 2 — да; N/A — неприменимо. */
    rating: z.union([z.literal(0), z.literal(1), z.literal(2), z.literal("N/A")]),
    /** Наблюдаемое основание оценки брифа. */
    observation: z.string().min(1),
  }).strict(),
  /** Оценка каждого применимого правила паспорта по его ID. */
  rules: z.array(z.object({
    /** Стабильный ID правила исходного паспорта. */
    ruleId: z.string().min(1),
    /** Балл 0 — нет, 1 — частично, 2 — да; N/A — неприменимо. */
    rating: z.union([z.literal(0), z.literal(1), z.literal(2), z.literal("N/A")]),
    /** Наблюдаемое основание оценки правила. */
    observation: z.string().min(1),
  }).strict()).min(1),
  /** Наблюдаемые цвет, блик и тень отдельно от технических метрик. */
  appearance: z.object({
    /** Цвет и распределение тонов в кадре. */
    color: z.string().min(1),
    /** Наблюдаемые размер, мягкость и интенсивность блика. */
    specular: z.string().min(1),
    /** Наблюдаемые направление, температура и форма тени. */
    shadow: z.string().min(1),
  }).strict(),
  /** Подтверждение или решение владельца; начальное значение оставлено ожидающим. */
  ownerDecision: z.enum(["pending", "accepted", "rejected"]),
  /** Честно указывает, запускался ли внешний сервис рендера. */
  externalRender: z.literal("not-performed"),
  /** Календарная дата осмотра в ISO 8601. */
  reviewedOn: z.iso.date(),
  /** Связанные кадр и снимок независимого просмотра с контрольными суммами. */
  evidence: z.object({
    /** Исходный согласованный PNG-кадр. */
    frame: artifactSchema,
    /** Скриншот GLB из независимого просмотрщика. */
    viewerScreenshot: artifactSchema,
  }).strict(),
}).strict();

/** Тип структурированной оценки статического результата. */
export type StaticVisualAssessment = z.infer<typeof staticVisualAssessmentSchema>;

/** Тип прочитанного манифеста варианта статической модели. */
export type StaticVariantManifest = z.infer<typeof staticVariantManifestSchema>;

/** Необязательные операции для подготовки пакета внешнего задания. */
export interface StaticExternalJobOptions {
  /** Копировщик файлов; используется для проверки безопасной уборки при сбое. */
  copyFile?: typeof copyFile;
}

/** Параметры запуска полного Blender-пилота. */
export interface StaticPilotOptions {
  /** Команда Blender; по умолчанию используется `blender` из PATH. */
  blenderExecutable?: string;
  /** Путь к генератору Blender; по умолчанию используется проектный скрипт. */
  blenderScript?: string;
}

/** Запись свободного стилевого задания для синтетического пилота. */
interface FreeDescription {
  /** Идентификатор записи свободного описания. */
  id: string;
  /** Редакция записи описания. */
  revision: number;
  /** Бриф, для которого написан текст. */
  briefId: string;
  /** Точный текст задания без нормализации или переформатирования. */
  text: string;
}

/** Подготовленный файл и точный входной текст одного слота пилота. */
interface StaticInputRecord {
  /** Идентификатор исходного брифа. */
  briefId: string;
  /** Идентификатор модели и варианта. */
  variantId: string;
  /** Метод передачи стилевого задания. */
  method: "passport" | "free-description";
  /** Стабильный идентификатор задания. */
  id: string;
  /** Редакция текста задания. */
  revision: number;
  /** Путь файла относительно каталога пилота. */
  path: string;
  /** Контрольная сумма точных байтов. */
  sha256: string;
  /** Точное содержимое файла задания. */
  content: string;
}

/** Подготовленный файл и точный входной текст одного слота пилота. */
interface StaticInputRecord {
  /** Идентификатор исходного брифа. */
  briefId: string;
  /** Идентификатор модели и варианта. */
  variantId: string;
  /** Метод передачи стилевого задания. */
  method: "passport" | "free-description";
  /** Стабильный идентификатор задания. */
  id: string;
  /** Редакция текста задания. */
  revision: number;
  /** Путь файла относительно каталога пилота. */
  path: string;
  /** Контрольная сумма точных байтов. */
  sha256: string;
  /** Точное содержимое файла задания. */
  content: string;
}

/** Ожидаемые свойства узла glTF из JSON-части GLB. */
interface GltfNode {
  /** Ссылка узла на mesh. */
  mesh?: number;
  /** Индексы дочерних узлов. */
  children?: number[];
  /** Матрица локального преобразования в column-major порядке. */
  matrix?: number[];
  /** Локальное перемещение узла. */
  translation?: number[];
  /** Локальный поворот узла-кватернион. */
  rotation?: number[];
  /** Локальный масштаб узла. */
  scale?: number[];
  /** Сохранённые в GLB сведения о контрактной ориентации узла. */
  extras?: {
    /** Лицевая ось модели из 3D-профиля. */
    frontAxis?: string;
  };
}

/** Метаданные glTF primitive из JSON-части GLB. */
interface GltfPrimitive {
  /** Индекс accessors позиции вершин. */
  attributes?: {
    /** Индекс accessors координат POSITION. */
    POSITION?: number;
  };
  /** Индекс accessors для треугольных индексов. */
  indices?: number;
  /** Тип отрисовки glTF; значение 4 означает треугольники. */
  mode?: number;
  /** Индекс материала примитива. */
  material?: number;
}

/** Ссылка материала на одну glTF-текстуру. */
interface GltfTextureInfo {
  /** Индекс ресурса в массиве textures. */
  index?: number;
}

/** Поддерживаемые ссылки материала на текстурные ресурсы glTF. */
interface GltfMaterial {
  /** PBR-слоты основного цвета и metallic-roughness. */
  pbrMetallicRoughness?: {
    /** Текстура базового цвета. */
    baseColorTexture?: GltfTextureInfo;
    /** Текстура металлических свойств и шероховатости. */
    metallicRoughnessTexture?: GltfTextureInfo;
  };
  /** Текстура нормалей. */
  normalTexture?: GltfTextureInfo;
  /** Текстура окклюзии. */
  occlusionTexture?: GltfTextureInfo;
  /** Текстура свечения. */
  emissiveTexture?: GltfTextureInfo;
}

/** Структурные поля JSON-документа glTF 2.0 внутри GLB. */
interface GltfDocument {
  /** Версия формата файла glTF. */
  asset?: {
    /** Строковая версия спецификации glTF. */
    version?: string;
  };
  /** Сцена и корневые узлы. */
  scenes?: Array<{
    /** Корневые узлы текущей сцены. */
    nodes?: number[];
  }>;
  /** Индекс активной сцены. */
  scene?: number;
  /** Дерево узлов документа. */
  nodes?: GltfNode[];
  /** Меши и их примитивы. */
  meshes?: Array<{
    /** Примитивы одного меша. */
    primitives?: GltfPrimitive[];
  }>;
  /** Доступы к геометрическим и графическим данным. */
  accessors?: Array<{
    /** Индекс двоичного среза с данными accessor. */
    bufferView?: number;
    /** Смещение начала accessor внутри bufferView. */
    byteOffset?: number;
    /** Тип компонента accessor; POSITION в glTF должен быть FLOAT. */
    componentType?: number;
    /** Число скалярных/векторных элементов. */
    count?: number;
    /** Признак нормализации значений. */
    normalized?: boolean;
    /** Минимальные компоненты POSITION. */
    min?: number[];
    /** Максимальные компоненты POSITION. */
    max?: number[];
    /** Тип значения accessor; POSITION должен быть VEC3. */
    type?: string;
  }>;
  /** Материалы, назначаемые примитивам. */
  materials?: GltfMaterial[];
  /** Описания изображений в буфере GLB. */
  images?: Array<{
    /** Внешний URI, который для автономного GLB запрещён. */
    uri?: string;
    /** Индекс двоичного среза изображения. */
    bufferView?: number;
    /** MIME-тип вложенного изображения. */
    mimeType?: string;
  }>;
  /** Текстуры и индексы источников изображения. */
  textures?: Array<{
    /** Индекс вложенного изображения. */
    source?: number;
  }>;
  /** Срезы бинарного буфера. */
  bufferViews?: Array<{
    /** Индекс двоичного буфера. */
    buffer?: number;
    /** Начало среза в BIN-части. */
    byteOffset?: number;
    /** Длина среза в байтах. */
    byteLength?: number;
    /** Размер элемента при чередовании атрибутов вершин. */
    byteStride?: number;
  }>;
  /** Буфер контейнера. */
  buffers?: Array<{
    /** Заявленная длина двоичной части. */
    byteLength?: number;
  }>;
}

/** Метрики независимой проверки GLB и встроенных изображений. */
export interface GlbMetrics {
  /** Число узлов в сцене glTF. */
  nodeCount: number;
  /** Число мешей в контейнере glTF. */
  meshCount: number;
  /** Число треугольников в каждом экспортированном примитиве. */
  triangleCount: number;
  /** Число материалов glTF. */
  materialCount: number;
  /** Число декодированных изображений. */
  imageCount: number;
  /** Фактические размеры модели по осям X/Y/Z. */
  dimensions: {
    /** Размер модели по X в метрах. */
    x: number;
    /** Размер модели по Y в метрах. */
    y: number;
    /** Размер модели по Z в метрах. */
    z: number;
  };
  /** Мировые границы геометрии, полученные из фактических вершин. */
  bounds: {
    /** Минимальные мировые координаты X, Y, Z. */
    min: [number, number, number];
    /** Максимальные мировые координаты X, Y, Z. */
    max: [number, number, number];
  };
  /** Лицевая ось, зафиксированная экспортируемым mesh-узлом. */
  frontAxis: string;
  /** Формат и размер каждой встроенной текстуры. */
  textures: Array<{
    /** MIME-тип вложенного изображения. */
    mimeType: string;
    /** Декодированная ширина изображения. */
    width: number;
    /** Декодированная высота изображения. */
    height: number;
  }>;
}

/** Вычисляет SHA-256 байтов для манифеста и повторной проверки. */
export const sha256Bytes = (bytes: Buffer | string): string => createHash("sha256").update(bytes).digest("hex");

/** Создаёт стабильный UUID из содержимого задания без зависимости от времени запуска. */
const stableUuid = (seed: string): string => {
  const bytes = Buffer.from(sha256Bytes(seed).slice(0, 32), "hex");
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x50;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
};

/** Разбирает JSON-файл или выдаёт понятную ошибку чтения. */
const readJson = async (path: string): Promise<unknown> => {
  try {
    return JSON.parse(await readFile(path, "utf8")) as unknown;
  } catch (error) {
    throw new Error(`Не удалось прочитать JSON ${path}: ${error instanceof Error ? error.message : String(error)}`);
  }
};

/** Разрешает относительный путь внутри корня пакета и запрещает выход наружу. */
const resolvePackagePath = (root: string, input: string): string => {
  if (isAbsolute(input)) throw new Error(`Путь манифеста должен быть относительным: ${input}`);
  const resolved = resolve(root, input);
  const segment = relative(root, resolved);
  if (segment === ".." || segment.startsWith(`..${sep}`) || isAbsolute(segment)) {
    throw new Error(`Путь выходит за корень пакета: ${input}`);
  }
  return resolved;
};

/** Проверяет, что канонический путь остаётся внутри канонического корня. */
const isPathInsideRoot = (root: string, candidate: string): boolean => {
  const segment = relative(root, candidate);
  return segment === "" || (segment !== ".." && !segment.startsWith(`..${sep}`) && !isAbsolute(segment));
};

/** Разрешает существующий файл через realpath и запрещает символьные ссылки наружу. */
const resolveExistingPackagePath = async (root: string, input: string): Promise<string> => {
  const canonicalRoot = await realpath(root);
  const candidate = resolvePackagePath(canonicalRoot, input);
  const canonicalCandidate = await realpath(candidate);
  if (!isPathInsideRoot(canonicalRoot, canonicalCandidate)) {
    throw new Error(`Файл разрешается вне корня пакета: ${input}`);
  }
  return canonicalCandidate;
};

/** Проверяет SHA-256 файла по его записи манифеста. */
const verifyArtifact = async (root: string, artifact: {
  /** Относительный путь файла. */
  path: string;
  /** SHA-256 ожидаемых байтов. */
  sha256: string;
}): Promise<Buffer> => {
  const path = await resolveExistingPackagePath(root, artifact.path);
  const bytes = await readFile(path);
  const actual = sha256Bytes(bytes);
  if (actual !== artifact.sha256) throw new Error(`SHA-256 не совпадает для ${artifact.path}: ${actual}`);
  return bytes;
};

/** Умножает две column-major матрицы 4 × 4. */
const multiplyMatrices = (left: number[], right: number[]): number[] => {
  const output = Array<number>(16).fill(0);
  for (let column = 0; column < 4; column += 1) {
    for (let row = 0; row < 4; row += 1) {
      for (let index = 0; index < 4; index += 1) {
        output[column * 4 + row] = (output[column * 4 + row] ?? 0)
          + (left[index * 4 + row] ?? 0) * (right[column * 4 + index] ?? 0);
      }
    }
  }
  return output;
};

/** Формирует локальную column-major матрицу glTF из matrix или TRS узла. */
const nodeMatrix = (node: GltfNode): number[] => {
  if (node.matrix?.length === 16) return node.matrix;
  const [x, y, z, w] = [node.rotation?.[0] ?? 0, node.rotation?.[1] ?? 0, node.rotation?.[2] ?? 0, node.rotation?.[3] ?? 1];
  const [sx, sy, sz] = [node.scale?.[0] ?? 1, node.scale?.[1] ?? 1, node.scale?.[2] ?? 1];
  const [tx, ty, tz] = [node.translation?.[0] ?? 0, node.translation?.[1] ?? 0, node.translation?.[2] ?? 0];
  return [
    (1 - 2 * (y * y + z * z)) * sx, 2 * (x * y + z * w) * sx, 2 * (x * z - y * w) * sx, 0,
    2 * (x * y - z * w) * sy, (1 - 2 * (x * x + z * z)) * sy, 2 * (y * z + x * w) * sy, 0,
    2 * (x * z + y * w) * sz, 2 * (y * z - x * w) * sz, (1 - 2 * (x * x + y * y)) * sz, 0,
    tx, ty, tz, 1,
  ];
};

/** Применяет column-major матрицу glTF к точке XYZ. */
const transformPoint = (matrix: number[], point: [number, number, number]): [number, number, number] => [
  (matrix[0] ?? 0) * point[0] + (matrix[4] ?? 0) * point[1] + (matrix[8] ?? 0) * point[2] + (matrix[12] ?? 0),
  (matrix[1] ?? 0) * point[0] + (matrix[5] ?? 0) * point[1] + (matrix[9] ?? 0) * point[2] + (matrix[13] ?? 0),
  (matrix[2] ?? 0) * point[0] + (matrix[6] ?? 0) * point[1] + (matrix[10] ?? 0) * point[2] + (matrix[14] ?? 0),
];

/** Фактические границы двоичных координат POSITION. */
interface PositionBounds {
  /** Минимальные X, Y, Z координаты вершин. */
  min: [number, number, number];
  /** Максимальные X, Y, Z координаты вершин. */
  max: [number, number, number];
}

/** Декодированные координаты вершин и границы полного accessor. */
interface PositionData {
  /** Координаты всех вершин в локальном пространстве mesh. */
  vertices: Array<[number, number, number]>;
  /** Границы всех записей accessor, включая потенциально неиспользуемые. */
  bounds: PositionBounds;
}

/** Проверяет границы accessor против фактических координат и возвращает вершины. */
const readPositionData = (
  accessor: NonNullable<GltfDocument["accessors"]>[number],
  document: GltfDocument,
  binary: Buffer,
): PositionData => {
  if (
    accessor.componentType !== 5126
    || accessor.type !== "VEC3"
    || accessor.normalized === true
    || !Number.isInteger(accessor.count)
    || (accessor.count ?? 0) < 1
    || !Number.isInteger(accessor.bufferView)
  ) throw new Error("Accessor POSITION должен содержать двоичные FLOAT VEC3 координаты");
  const view = document.bufferViews?.[accessor.bufferView as number];
  if (!view || (view.buffer ?? 0) !== 0 || !Number.isInteger(view.byteLength) || (view.byteLength ?? 0) < 0) {
    throw new Error("Accessor POSITION ссылается на отсутствующий или неподдерживаемый bufferView");
  }
  const viewStart = view.byteOffset ?? 0;
  const viewLength = view.byteLength as number;
  const accessorOffset = accessor.byteOffset ?? 0;
  const stride = view.byteStride ?? 12;
  const count = accessor.count as number;
  if (
    !Number.isInteger(viewStart) || viewStart < 0
    || !Number.isInteger(accessorOffset) || accessorOffset < 0
    || !Number.isInteger(stride) || stride < 12 || stride % 4 !== 0
    || accessorOffset + (count - 1) * stride + 12 > viewLength
    || viewStart + viewLength > binary.length
  ) throw new Error("Данные accessor POSITION выходят за границы bufferView или BIN");

  /** Фактические минимумы координат декодированных вершин. */
  const min: [number, number, number] = [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY];
  /** Фактические максимумы координат декодированных вершин. */
  const max: [number, number, number] = [Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY];
  /** Декодированные локальные координаты каждой вершины. */
  const vertices: Array<[number, number, number]> = [];
  for (let index = 0; index < count; index += 1) {
    const vertexOffset = viewStart + accessorOffset + index * stride;
    const vertex: [number, number, number] = [0, 0, 0];
    for (let axis = 0; axis < 3; axis += 1) {
      const value = binary.readFloatLE(vertexOffset + axis * 4);
      if (!Number.isFinite(value)) throw new Error("Accessor POSITION содержит неконечную координату");
      min[axis] = Math.min(min[axis] ?? Number.POSITIVE_INFINITY, value);
      max[axis] = Math.max(max[axis] ?? Number.NEGATIVE_INFINITY, value);
      vertex[axis] = value;
    }
    vertices.push(vertex);
  }
  for (let axis = 0; axis < 3; axis += 1) {
    const declaredMin = accessor.min?.[axis];
    const declaredMax = accessor.max?.[axis];
    if (
      !Number.isFinite(declaredMin) || !Number.isFinite(declaredMax)
      || Math.abs((declaredMin as number) - (min[axis] ?? Number.POSITIVE_INFINITY)) > 1e-6
      || Math.abs((declaredMax as number) - (max[axis] ?? Number.NEGATIVE_INFINITY)) > 1e-6
    ) throw new Error("Границы accessor POSITION не совпадают с фактическими координатами вершин");
  }
  return { vertices, bounds: { min, max } };
};

/** Декодирует UINT-индексы треугольников и проверяет их диапазоны accessor. */
const readTriangleIndices = (
  accessor: NonNullable<GltfDocument["accessors"]>[number],
  document: GltfDocument,
  binary: Buffer,
  vertexCount: number,
): number[] => {
  if (
    accessor.type !== "SCALAR"
    || accessor.normalized === true
    || !Number.isInteger(accessor.count)
    || (accessor.count ?? 0) < 1
    || !Number.isInteger(accessor.bufferView)
    || ![5121, 5123, 5125].includes(accessor.componentType ?? 0)
  ) throw new Error("Accessor индексов должен содержать двоичные unsigned SCALAR значения");
  const view = document.bufferViews?.[accessor.bufferView as number];
  if (!view || (view.buffer ?? 0) !== 0 || !Number.isInteger(view.byteLength) || (view.byteLength ?? 0) < 0) {
    throw new Error("Accessor индексов ссылается на отсутствующий или неподдерживаемый bufferView");
  }
  const componentType = accessor.componentType as number;
  const componentBytes = componentType === 5121 ? 1 : componentType === 5123 ? 2 : 4;
  const viewStart = view.byteOffset ?? 0;
  const viewLength = view.byteLength as number;
  const accessorOffset = accessor.byteOffset ?? 0;
  const count = accessor.count as number;
  if (
    view.byteStride !== undefined
    || !Number.isInteger(viewStart) || viewStart < 0
    || !Number.isInteger(accessorOffset) || accessorOffset < 0 || accessorOffset % componentBytes !== 0
    || accessorOffset + count * componentBytes > viewLength
    || viewStart + viewLength > binary.length
  ) throw new Error("Данные accessor индексов выходят за границы bufferView или BIN");
  const values: number[] = [];
  let actualMin = Number.POSITIVE_INFINITY;
  let actualMax = Number.NEGATIVE_INFINITY;
  for (let index = 0; index < count; index += 1) {
    const position = viewStart + accessorOffset + index * componentBytes;
    const value = componentType === 5121
      ? binary.readUInt8(position)
      : componentType === 5123 ? binary.readUInt16LE(position) : binary.readUInt32LE(position);
    if (value >= vertexCount) throw new Error(`Индекс треугольника ${value} выходит за число вершин ${vertexCount}`);
    values.push(value);
    actualMin = Math.min(actualMin, value);
    actualMax = Math.max(actualMax, value);
  }
  if (
    (accessor.min?.[0] !== undefined && accessor.min[0] !== actualMin)
    || (accessor.max?.[0] !== undefined && accessor.max[0] !== actualMax)
  ) throw new Error("Границы accessor индексов не совпадают с фактическими значениями");
  return values;
};

/** Преобразует локальный вектор лицевой оси в мировую ось glTF. */
const transformFrontAxis = (matrix: number[], axis: string): string => {
  const vectorByAxis: Record<string, [number, number, number]> = {
    "+X": [1, 0, 0], "-X": [-1, 0, 0],
    "+Y": [0, 1, 0], "-Y": [0, -1, 0],
    "+Z": [0, 0, 1], "-Z": [0, 0, -1],
  };
  const vector = vectorByAxis[axis];
  if (!vector) throw new Error(`Неизвестная лицевая ось GLB: ${axis}`);
  const world = [
    (matrix[0] ?? 0) * vector[0] + (matrix[4] ?? 0) * vector[1] + (matrix[8] ?? 0) * vector[2],
    (matrix[1] ?? 0) * vector[0] + (matrix[5] ?? 0) * vector[1] + (matrix[9] ?? 0) * vector[2],
    (matrix[2] ?? 0) * vector[0] + (matrix[6] ?? 0) * vector[1] + (matrix[10] ?? 0) * vector[2],
  ];
  const length = Math.hypot(...world);
  if (!Number.isFinite(length) || length < 1e-12) throw new Error("Преобразование GLB выродило лицевую ось");
  const normalized = world.map(
    /** Нормализует координаты мировой лицевой оси. */
    (component) => component / length,
  );
  const dominant = normalized.reduce(
    /** Находит компонент мировой оси с наибольшей абсолютной величиной. */
    (best, value, index, values) => Math.abs(value) > Math.abs(values[best] ?? 0) ? index : best,
    0,
  );
  if (Math.abs(normalized[dominant] ?? 0) < 0.999) throw new Error("После преобразований GLB лицевая ось не совпадает с главной осью мира");
  const axisName = ["X", "Y", "Z"][dominant] ?? "Z";
  return `${(normalized[dominant] ?? 1) < 0 ? "-" : "+"}${axisName}`;
};

/** Проверяет длины GLB-контейнера, буфера и вложенных изображений. */
export const inspectGlb = async (bytes: Buffer): Promise<GlbMetrics> => {
  if (bytes.length < 20 || bytes.toString("ascii", 0, 4) !== "glTF") throw new Error("Файл не является GLB 2.0");
  if (bytes.readUInt32LE(4) !== 2 || bytes.readUInt32LE(8) !== bytes.length) throw new Error("Заголовок или длина GLB некорректны");
  let offset = 12;
  let document: GltfDocument | undefined;
  let binary: Buffer | undefined;
  while (offset + 8 <= bytes.length) {
    const chunkLength = bytes.readUInt32LE(offset);
    const chunkType = bytes.readUInt32LE(offset + 4);
    offset += 8;
    if (chunkLength > bytes.length - offset) throw new Error("Длина части GLB выходит за пределы контейнера");
    const chunk = bytes.subarray(offset, offset + chunkLength);
    if (chunkType === 0x4e4f534a) document = JSON.parse(chunk.toString("utf8").replace(/[\u0000\u0020]+$/u, "")) as GltfDocument;
    if (chunkType === 0x004e4942) binary = chunk;
    offset += chunkLength;
  }
  if (offset !== bytes.length || !document || !binary || document.asset?.version !== "2.0") throw new Error("GLB не содержит корректные JSON и BIN части glTF 2.0");
  const gltfDocument = document;
  const glbBinary = binary;
  if ((gltfDocument.buffers?.[0]?.byteLength ?? 0) > glbBinary.length) throw new Error("BIN-часть короче заявленного буфера");
  const nodes = gltfDocument.nodes ?? [];
  const meshes = gltfDocument.meshes ?? [];
  const accessors = gltfDocument.accessors ?? [];
  const materials = gltfDocument.materials ?? [];
  const minBounds = [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY];
  const maxBounds = [Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY];
  let triangleCount = 0;
  let frontAxis: string | undefined;
  /** Обходит дерево активной сцены и переводит локальные границы в мировые. */
  function visit(nodeIndex: number, parentMatrix: number[], active: Set<number>): void {
    if (active.has(nodeIndex)) throw new Error(`Цикл в дереве узлов glTF: ${nodeIndex}`);
    const node = nodes[nodeIndex];
    if (!node) throw new Error(`Индекс узла glTF не найден: ${nodeIndex}`);
    const matrix = multiplyMatrices(parentMatrix, nodeMatrix(node));
    const mesh = node.mesh === undefined ? undefined : meshes[node.mesh];
    if (node.mesh !== undefined && !mesh) throw new Error(`Индекс mesh узла ${nodeIndex} не найден`);
    if (node.mesh !== undefined && node.extras?.frontAxis) {
      const transformedAxis = transformFrontAxis(matrix, node.extras.frontAxis);
      if (frontAxis !== undefined && frontAxis !== transformedAxis) throw new Error("GLB содержит меши с разными мировыми лицевыми осями");
      frontAxis = transformedAxis;
    }
    for (const primitive of mesh?.primitives ?? []) {
      if (primitive.material === undefined || !materials[primitive.material]) throw new Error(`Узел ${nodeIndex} имеет примитив без корректного материала`);
      if ((primitive.mode ?? 4) !== 4) throw new Error(`Узел ${nodeIndex} использует неподдерживаемый тип примитива`);
      const positionIndex = primitive.attributes?.POSITION;
      const position = positionIndex === undefined ? undefined : accessors[positionIndex];
      if (!position || position.min?.length !== 3 || position.max?.length !== 3) throw new Error(`Примитив узла ${nodeIndex} не имеет границ POSITION`);
      const positionData = readPositionData(position, gltfDocument, glbBinary);
      const indexAccessor = primitive.indices === undefined ? undefined : accessors[primitive.indices];
      if (primitive.indices !== undefined && !indexAccessor) throw new Error(`Accessor индексов узла ${nodeIndex} не найден`);
      const indices = primitive.indices === undefined
        ? positionData.vertices.map(
          /** Использует все вершины последовательного неиндексированного примитива. */
          (_vertex, index) => index,
        )
        : readTriangleIndices(indexAccessor as NonNullable<GltfDocument["accessors"]>[number], gltfDocument, glbBinary, positionData.vertices.length);
      if (indices.length === 0 || indices.length % 3 !== 0) throw new Error(`Число индексов примитива узла ${nodeIndex} не образует треугольники`);
      triangleCount += indices.length / 3;
      let nonDegenerateTriangles = 0;
      for (let index = 0; index < indices.length; index += 3) {
        const triangleIndices = [indices[index], indices[index + 1], indices[index + 2]];
        if (triangleIndices.some(
          /** Определяет отсутствующие индексы в треугольнике. */
          (vertexIndex) => vertexIndex === undefined,
        )) throw new Error("Accessor содержит неполный треугольник");
        const points = triangleIndices.map(
          /** Преобразует координаты индексированной вершины в мировые. */
          (vertexIndex) => {
            const local = positionData.vertices[vertexIndex as number];
            if (!local) throw new Error(`Вершина треугольника ${String(vertexIndex)} не найдена`);
            return transformPoint(matrix, local);
          },
        );
        const a = points[0] as [number, number, number];
        const b = points[1] as [number, number, number];
        const c = points[2] as [number, number, number];
        const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
        const ac = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
        const cross = [
          (ab[1] ?? 0) * (ac[2] ?? 0) - (ab[2] ?? 0) * (ac[1] ?? 0),
          (ab[2] ?? 0) * (ac[0] ?? 0) - (ab[0] ?? 0) * (ac[2] ?? 0),
          (ab[0] ?? 0) * (ac[1] ?? 0) - (ab[1] ?? 0) * (ac[0] ?? 0),
        ];
        const edgeScale = Math.max(Math.hypot(...ab), Math.hypot(...ac), 1e-12);
        if (Math.hypot(...cross) > edgeScale * edgeScale * 1e-12) nonDegenerateTriangles += 1;
        for (const point of points) {
          for (let axis = 0; axis < 3; axis += 1) {
            minBounds[axis] = Math.min(minBounds[axis] ?? Number.POSITIVE_INFINITY, point[axis] ?? 0);
            maxBounds[axis] = Math.max(maxBounds[axis] ?? Number.NEGATIVE_INFINITY, point[axis] ?? 0);
          }
        }
      }
      if (nonDegenerateTriangles === 0) throw new Error(`Примитив узла ${nodeIndex} содержит только вырожденные треугольники`);
    }
    const nextActive = new Set(active);
    nextActive.add(nodeIndex);
    for (const child of node.children ?? []) visit(child, matrix, nextActive);
  }
  const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  const activeScene = gltfDocument.scenes?.[gltfDocument.scene ?? 0];
  if (!activeScene?.nodes?.length) throw new Error("В GLB отсутствует активная сцена с корневыми узлами");
  for (const rootNode of activeScene.nodes) visit(rootNode, identity, new Set());
  if (!frontAxis) throw new Error("GLB не содержит проверяемую лицевую ось экспортируемого mesh-узла");
  const declaredTextures = gltfDocument.textures ?? [];
  const images = gltfDocument.images ?? [];
  for (const [index, texture] of declaredTextures.entries()) {
    if (texture.source === undefined || !images[texture.source]) throw new Error(`Текстура glTF ${index} не ссылается на встроенное изображение`);
  }
  /** Проверяет, что слот материала ссылается на существующую текстуру. */
  function validateMaterialTexture(info: GltfTextureInfo | undefined, materialIndex: number, slot: string): void {
    if (info === undefined) return;
    if (!Number.isInteger(info.index) || info.index === undefined || !declaredTextures[info.index]) {
      throw new Error(`Материал glTF ${materialIndex} ссылается на отсутствующую текстуру в слоте ${slot}`);
    }
  }
  for (const [materialIndex, material] of materials.entries()) {
    validateMaterialTexture(material.pbrMetallicRoughness?.baseColorTexture, materialIndex, "baseColorTexture");
    validateMaterialTexture(material.pbrMetallicRoughness?.metallicRoughnessTexture, materialIndex, "metallicRoughnessTexture");
    validateMaterialTexture(material.normalTexture, materialIndex, "normalTexture");
    validateMaterialTexture(material.occlusionTexture, materialIndex, "occlusionTexture");
    validateMaterialTexture(material.emissiveTexture, materialIndex, "emissiveTexture");
  }

  const textures = await Promise.all((document.images ?? []).map(
    /** Декодирует одно вложенное изображение и проверяет его MIME. */
    async (image) => {
    if (image.uri !== undefined || image.bufferView === undefined || !image.mimeType) throw new Error("GLB должен содержать только встроенные изображения с MIME-типом");
    const view = gltfDocument.bufferViews?.[image.bufferView];
    if (!view) throw new Error("Ссылка изображения на bufferView не найдена");
    const start = view.byteOffset ?? 0;
    const byteLength = view.byteLength;
    if (byteLength === undefined) throw new Error("Для встроенного изображения не задан размер bufferView");
    const imageBytes = glbBinary.subarray(start, start + byteLength);
    if (!imageBytes || imageBytes.length !== byteLength) throw new Error("Встроенное изображение обрезано в BIN-части");
    const metrics = await inspectRaster(imageBytes);
    const mimeType = metrics.format === "png" ? "image/png" : metrics.format === "jpeg" ? "image/jpeg" : "image/webp";
    if (mimeType !== image.mimeType) throw new Error(`MIME-тип встроенной текстуры ${mimeType} не совпадает с ${image.mimeType}`);
    return { mimeType, width: metrics.width, height: metrics.height };
  }));
  return {
    nodeCount: nodes.length,
    meshCount: meshes.length,
    triangleCount,
    materialCount: materials.length,
    imageCount: textures.length,
    frontAxis,
    dimensions: {
      x: (maxBounds[0] ?? 0) - (minBounds[0] ?? 0),
      y: (maxBounds[1] ?? 0) - (minBounds[1] ?? 0),
      z: (maxBounds[2] ?? 0) - (minBounds[2] ?? 0),
    },
    bounds: {
      min: [minBounds[0] ?? 0, minBounds[1] ?? 0, minBounds[2] ?? 0],
      max: [maxBounds[0] ?? 0, maxBounds[1] ?? 0, maxBounds[2] ?? 0],
    },
    textures,
  };
};

/** Сравнивает независимые метрики GLB с утверждённым размером и текстурами. */
const validateGlbAgainstProfile = async (bytes: Buffer, profile: Model3dProfile): Promise<GlbMetrics> => {
  const metrics = await inspectGlb(bytes);
  if (metrics.frontAxis !== profile.frontAxis) throw new Error(`Лицевая ось GLB ${metrics.frontAxis} не совпадает с профилем ${profile.frontAxis}`);
  const tolerance = profile.sizeTolerancePercent / 100;
  for (const axis of ["x", "y", "z"] as const) {
    const expected = profile.dimensions[axis];
    const actual = metrics.dimensions[axis];
    if (Math.abs(actual - expected) / expected > tolerance) {
      throw new Error(`Размер GLB по оси ${axis} ${actual.toFixed(5)} м вне допуска ${profile.sizeTolerancePercent}% от ${expected} м`);
    }
  }
  if (profile.origin === "bottom-center") {
    const bounds = metrics.bounds;
    const centerX = (bounds.min[0] + bounds.max[0]) / 2;
    const centerZ = (bounds.min[2] + bounds.max[2]) / 2;
    if (
      Math.abs(centerX) > profile.dimensions.x * tolerance
      || Math.abs(bounds.min[1]) > profile.dimensions.y * tolerance
      || Math.abs(centerZ) > profile.dimensions.z * tolerance
    ) throw new Error("Положение GLB не соответствует началу координат bottom-center");
  }
  if (metrics.textures.length !== profile.textures.length) throw new Error(`Число текстур GLB ${metrics.textures.length} не совпадает с профилем ${profile.textures.length}`);
  for (const [index, expected] of profile.textures.entries()) {
    const actual = metrics.textures[index];
    if (!actual || actual.mimeType !== expected.mimeType || actual.width !== expected.width || actual.height !== expected.height) {
      throw new Error(`Текстура ${expected.id} не совпадает с профилем: ожидается ${expected.mimeType} ${expected.width}×${expected.height}, фактически ${actual?.mimeType ?? "нет"} ${actual?.width ?? 0}×${actual?.height ?? 0}`);
    }
  }
  return metrics;
};

/** Проверяет целостность манифеста, GLB, текстур и всех кадров набора. */
export const validateStaticVariantManifest = async (manifestPath: string): Promise<StaticVariantManifest> => {
  const root = dirname(resolve(manifestPath));
  const canonicalRoot = await realpath(root);
  const canonicalManifestPath = await realpath(resolve(manifestPath));
  if (!isPathInsideRoot(canonicalRoot, canonicalManifestPath)) {
    throw new Error(`Манифест разрешается вне корня пакета: ${manifestPath}`);
  }
  const parsed = staticVariantManifestSchema.parse(await readJson(canonicalManifestPath));
  const styleInput = await verifyArtifact(root, parsed.styleInput);
  if (styleInput.length === 0) throw new Error("Стилевое задание пусто");
  const sourceBytes = await verifyArtifact(root, parsed.artifacts.source);
  if (sourceBytes.length < 16) throw new Error("Исходный файл сцены Blender пуст или обрезан");
  const textureBytes = await verifyArtifact(root, parsed.artifacts.texture);
  const sourceTextureMetrics = await inspectRaster(textureBytes);
  if (sourceTextureMetrics.format !== "png" || sourceTextureMetrics.width !== parsed.modelProfile.textures[0]?.width || sourceTextureMetrics.height !== parsed.modelProfile.textures[0]?.height) {
    throw new Error("Файл текстуры рядом с исходной сценой не соответствует профилю");
  }
  const glb = await verifyArtifact(root, parsed.artifacts.glb);
  const metrics = await validateGlbAgainstProfile(glb, parsed.modelProfile);
  const { bounds: actualBounds, ...actualMetrics } = metrics;
  const { bounds: recordedBounds, ...recordedMetrics } = parsed.artifacts.glbMetrics;
  if (
    JSON.stringify(actualMetrics) !== JSON.stringify(recordedMetrics)
    || (recordedBounds !== undefined && JSON.stringify(actualBounds) !== JSON.stringify(recordedBounds))
  ) throw new Error("Метрики GLB в манифесте не совпадают с независимой повторной проверкой");
  const sourceMetrics = parsed.artifacts.sourceMetrics;
  const comparisons: Array<[number, number, string]> = [
    [sourceMetrics.objectCount, metrics.nodeCount, "узлы"],
    [sourceMetrics.meshCount, metrics.meshCount, "меши"],
    [sourceMetrics.triangleCount, metrics.triangleCount, "треугольники"],
    [sourceMetrics.materialCount, metrics.materialCount, "материалы"],
    [sourceMetrics.imageCount, metrics.imageCount, "изображения"],
  ];
  for (const [sourceValue, glbValue, label] of comparisons) {
    if (sourceValue !== glbValue) throw new Error(`Число ${label} Blender (${sourceValue}) не совпадает с GLB (${glbValue})`);
  }
  const frame = await verifyArtifact(root, parsed.artifacts.frame);
  const raster = await validateRaster(frame, {
    format: parsed.frameProfile.format,
    width: parsed.frameProfile.width,
    height: parsed.frameProfile.height,
    alpha: parsed.frameProfile.background === "transparent",
  });
  const frameMetrics = {
    format: raster.format,
    width: raster.width,
    height: raster.height,
    cornerAlpha: raster.cornerAlpha,
    nonOpaquePixels: raster.nonOpaquePixels,
  };
  if (JSON.stringify(frameMetrics) !== JSON.stringify(parsed.artifacts.frameMetrics)) throw new Error("Метрики PNG в манифесте не совпадают с декодированием кадра");
  return parsed;
};

/** Проверяет оценки, ID варианта и контрольные суммы визуальных доказательств. */
export const validateStaticVisualAssessment = async (assessmentPath: string): Promise<StaticVisualAssessment> => {
  const parsed = staticVisualAssessmentSchema.parse(await readJson(resolve(assessmentPath)));
  const root = dirname(resolve(assessmentPath));
  const manifest = await validateStaticVariantManifest(resolve(root, "manifest.json"));
  if (parsed.variantId !== manifest.variantId) throw new Error("Художественная оценка относится к другому варианту");
  if (parsed.glbSha256 !== manifest.artifacts.glb.sha256) throw new Error("Скриншот не связан с GLB из манифеста варианта");
  if (parsed.evidence.frame.sha256 !== manifest.artifacts.frame.sha256) throw new Error("Кадр оценки не совпадает с проверенным PNG варианта");
  await verifyArtifact(root, parsed.evidence.frame);
  await verifyArtifact(root, parsed.evidence.viewerScreenshot);
  return parsed;
};

/** Выполняет Blender и возвращает диагностику процесса при ошибке. */
const runBlender = async (executable: string, script: string, inputPath: string, outputPath: string): Promise<void> => new Promise(
  /** Выполняет Blender, собирает его вывод и ожидает завершения. */
  (resolvePromise, rejectPromise) => {
  const child = spawn(executable, ["--background", "--python-exit-code", "1", "--python", script, "--", "--input", inputPath, "--output", outputPath], { stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  child.stdout.on("data",
    /** Сохраняет stdout процесса для диагностики ошибки. */
    (chunk: Buffer) => { output += chunk.toString("utf8"); });
  child.stderr.on("data",
    /** Сохраняет stderr процесса для диагностики ошибки. */
    (chunk: Buffer) => { output += chunk.toString("utf8"); });
  child.once("error",
    /** Завершает запуск ошибкой ОС, если Blender недоступен. */
    (error) => rejectPromise(new Error(`Не удалось запустить Blender: ${error.message}`)));
  child.once("close",
    /** Проверяет код выхода и возвращает хвост вывода Blender при ошибке. */
    (code) => code === 0
    ? resolvePromise()
    : rejectPromise(new Error(`Blender завершился с кодом ${String(code)}:\n${output.slice(-8000)}`)));
});

/** Создаёт неизменяемые входы восьми условий и запускает синтетический Blender-пилот. */
export const createStaticPilot = async (
  passportPath: string,
  descriptionsPath: string,
  outputPath: string,
  options: StaticPilotOptions = {},
): Promise<StaticVariantManifest[]> => {
  const passport = stylePassportSchema.parse(await readJson(resolve(passportPath))) as StylePassport;
  const descriptionsObject = z.object({
    /** Версия структуры набора свободных описаний. */
    schemaVersion: z.literal("1.0"),
    /** Свободные описания, сопоставленные с брифами. */
    descriptions: z.array(z.object({
      /** Идентификатор текста. */
      id: z.string().min(1),
      /** Редакция текста. */
      revision: z.number().int().positive(),
      /** Идентификатор брифа. */
      briefId: z.string().min(1),
      /** Точный текст задания. */
      text: z.string().min(1),
    }).strict()),
  }).strict();
  const descriptions = descriptionsObject.parse(await readJson(resolve(descriptionsPath))).descriptions as FreeDescription[];
  const descriptionByBrief = new Map(descriptions.map(
    /** Индексирует каждую редакцию текста по ID брифа. */
    (item) => [item.briefId, item],
  ));
  const targetBriefIds = ["bell", "keeper"];
  const selectedBriefs = targetBriefIds.map(
    /** Проверяет наличие паспорта и свободного текста для целевого объекта. */
    (briefId) => {
    const brief = passport.briefs.find(
      /** Находит исходный бриф по стабильному ID. */
      (item) => item.id === briefId,
    );
    if (!brief?.model3d) throw new Error(`В паспорте отсутствует 3D-профиль для брифа ${briefId}`);
    const description = descriptionByBrief.get(briefId);
    if (!description) throw new Error(`Для брифа ${briefId} не задано свободное описание`);
    return { brief, description };
  });
  const root = resolve(outputPath);
  await mkdir(root, { recursive: true });
  if ((await readdir(root)).length > 0) {
    throw new Error(`Каталог пилота уже содержит данные; создайте новый пустой каталог: ${root}`);
  }
  const inputsRoot = resolve(root, "inputs");
  await mkdir(inputsRoot, { recursive: true });
  const variants: Array<Record<string, unknown>> = [];
  const inputRecords: StaticInputRecord[] = [];
  for (const { brief, description } of selectedBriefs) {
    for (const method of ["passport", "free-description"] as const) {
      for (const replicate of [1, 2]) {
        const variantId = `${brief.id}-${method === "passport" ? "passport" : "free"}-v${replicate}`;
        const content = method === "passport" ? createHandoff(passport, brief.id) : description.text;
        const inputId = method === "passport" ? `handoff-${brief.id}-r${passport.revision}` : description.id;
        const inputRevision = method === "passport" ? passport.revision : description.revision;
        const extension = method === "passport" ? "handoff.json" : "free-description.txt";
        const inputRelativePath = `variants/${variantId}/${extension}`;
        const inputAbsolutePath = resolve(root, inputRelativePath);
        await mkdir(dirname(inputAbsolutePath), { recursive: true });
        await writeFile(inputAbsolutePath, content, "utf8");
        const inputHash = sha256Bytes(content);
        inputRecords.push({ briefId: brief.id, variantId, method, id: inputId, revision: inputRevision, path: inputRelativePath, sha256: inputHash, content });
        variants.push({
          variantId,
          briefId: brief.id,
          method,
          replicate,
          profile: brief.model3d,
          styleInput: { method, id: inputId, revision: inputRevision, path: inputRelativePath, sha256: inputHash },
          styleInstruction: content,
        });
      }
    }
  }
  if (variants.length !== 8) throw new Error(`Ожидалось восемь вариантов пилота, подготовлено ${variants.length}`);
  const inputPackagePath = resolve(root, "pilot-input.json");
  const inputPackage = {
    schemaVersion: "1.0",
    planId: "plan-7",
    styleId: passport.styleId,
    revision: passport.revision,
    variants,
  };
  await writeFile(inputPackagePath, `${JSON.stringify(inputPackage, null, 2)}\n`, "utf8");
  const blenderReportPath = resolve(root, "blender-report.json");
  await rm(blenderReportPath, { force: true });
  await runBlender(
    options.blenderExecutable ?? "blender",
    options.blenderScript
      ? resolve(options.blenderScript)
      : fileURLToPath(new URL("../scripts/blender/build_static_pilot.py", import.meta.url)),
    inputPackagePath,
    root,
  );
  const blenderReport = z.object({
    /** Версия исполняемого Blender. */
    blenderVersion: z.string().min(1),
    /** Хэш сборки Blender. */
    blenderBuildHash: z.string().min(1),
    /** Версия встроенного glTF-экспортера. */
    gltfExporterVersion: z.string().min(1),
    /** Число созданных вариантов. */
    variantCount: z.number().int().positive(),
    /** Относительные пути созданных файлов. */
    outputs: z.array(z.object({
      /** Путь исходной сцены относительно каталога пилота. */
      source: z.string().min(1),
      /** Путь GLB относительно каталога пилота. */
      glb: z.string().min(1),
      /** Путь PNG относительно каталога пилота. */
      frame: z.string().min(1),
      /** Путь исходной текстуры относительно каталога пилота. */
      textureFile: z.string().min(1),
      /** Метрики статического объекта Blender до экспорта. */
      sceneMetrics: sourceMetricsSchema,
    }).strict()),
  }).strict().parse(await readJson(blenderReportPath));
  if (blenderReport.variantCount !== 8 || blenderReport.outputs.length !== 8) throw new Error("Blender вернул неполный набор слотов пилота");

  const manifests: StaticVariantManifest[] = [];
  const inputHash = sha256Bytes(await readFile(inputPackagePath));
  for (let index = 0; index < variants.length; index += 1) {
    const variant = variants[index] as Record<string, unknown>;
    const output = blenderReport.outputs[index];
    if (!output) throw new Error(`Blender не создал выход для слота ${index}`);
    const variantId = String(variant.variantId);
    const briefId = String(variant.briefId);
    const sourcePath = output.source;
    const glbPath = output.glb;
    const framePath = output.frame;
    const styleInputRecord = inputRecords.find(
      /** Ищет сохранённый стилевой вход по уникальному варианту. */
      (record) => record.variantId === variantId,
    );
    const brief = passport.briefs.find(
      /** Находит профиль брифа для проверки готового GLB. */
      (item) => item.id === briefId,
    );
    if (!styleInputRecord || !brief?.model3d) throw new Error(`Внутренняя ошибка формирования манифеста ${variantId}`);
    const variantDirectory = resolve(root, "variants", variantId);
    await mkdir(variantDirectory, { recursive: true });
    const artifactPaths = {
      source: resolve(variantDirectory, "source.blend"),
      glb: resolve(variantDirectory, "model.glb"),
      frame: resolve(variantDirectory, "frame.png"),
      texture: resolve(variantDirectory, "roughness.png"),
    };
    await Promise.all([
      copyFile(resolve(root, sourcePath), artifactPaths.source),
      copyFile(resolve(root, glbPath), artifactPaths.glb),
      copyFile(resolve(root, framePath), artifactPaths.frame),
      copyFile(resolve(root, output.textureFile), artifactPaths.texture),
    ]);
    const sourceBytes = await readFile(artifactPaths.source);
    const glbBytes = await readFile(artifactPaths.glb);
    const frameBytes = await readFile(artifactPaths.frame);
    const textureBytes = await readFile(artifactPaths.texture);
    const glbMetrics = await validateGlbAgainstProfile(glbBytes, brief.model3d);
    const renderProfile = brief.model3d.render;
    const raster = await validateRaster(frameBytes, {
      format: renderProfile.format,
      width: renderProfile.width,
      height: renderProfile.height,
      alpha: renderProfile.background === "transparent",
    });
    const manifest: StaticVariantManifest = {
      schemaVersion: "1.0",
      planId: "plan-7",
      variantId,
      styleId: passport.styleId,
      revision: passport.revision,
      briefId,
      jobId: stableUuid(`${passport.styleId}:${passport.revision}:${variantId}:${styleInputRecord.sha256}`),
      method: styleInputRecord.method,
      styleInput: {
        method: styleInputRecord.method,
        id: styleInputRecord.id,
        revision: styleInputRecord.revision,
        path: styleInputRecord.path.split("/").at(-1) ?? styleInputRecord.path,
        sha256: styleInputRecord.sha256,
      },
      blender: { version: blenderReport.blenderVersion, buildHash: blenderReport.blenderBuildHash, exporterVersion: blenderReport.gltfExporterVersion },
      modelProfile: brief.model3d,
      frameProfile: { format: renderProfile.format, width: renderProfile.width, height: renderProfile.height, background: renderProfile.background },
      artifacts: {
        source: { path: "source.blend", sha256: sha256Bytes(sourceBytes) },
        glb: { path: "model.glb", sha256: sha256Bytes(glbBytes) },
        frame: { path: "frame.png", sha256: sha256Bytes(frameBytes) },
        texture: { path: "roughness.png", sha256: sha256Bytes(textureBytes) },
        sourceMetrics: output.sceneMetrics,
        glbMetrics,
        frameMetrics: {
          format: raster.format,
          width: raster.width,
          height: raster.height,
          cornerAlpha: raster.cornerAlpha,
          nonOpaquePixels: raster.nonOpaquePixels,
        },
      },
    };
    const manifestPath = resolve(variantDirectory, "manifest.json");
    await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
    await validateStaticVariantManifest(manifestPath);
    manifests.push(manifest);
  }
  const pilotManifest = {
    schemaVersion: "1.0",
    planId: "plan-7",
    styleId: passport.styleId,
    revision: passport.revision,
    inputManifest: { path: "pilot-input.json", sha256: inputHash },
    blender: { version: blenderReport.blenderVersion, buildHash: blenderReport.blenderBuildHash, exporterVersion: blenderReport.gltfExporterVersion },
    variants: manifests.map(
      /** Формирует короткую ссылку на манифест каждого варианта. */
      (manifest) => ({ id: manifest.variantId, path: `variants/${manifest.variantId}/manifest.json`, method: manifest.method, briefId: manifest.briefId }),
    ),
  };
  await writeFile(resolve(root, "manifest.json"), `${JSON.stringify(pilotManifest, null, 2)}\n`, "utf8");
  return manifests;
};

/** Создаёт пакет воспроизводимого задания для внешнего рендера без сетевого вызова. */
export const prepareStaticExternalJob = async (manifestPath: string, outputPath: string, options: StaticExternalJobOptions = {}): Promise<string> => {
  const manifest = await validateStaticVariantManifest(manifestPath);
  const sourceRoot = dirname(resolve(manifestPath));
  const targetRoot = resolve(outputPath);
  let targetRootExisted = false;
  try {
    const targetInfo = await lstat(targetRoot);
    if (!targetInfo.isDirectory() || targetInfo.isSymbolicLink()) throw new Error(`Каталог внешнего пакета не должен быть ссылкой или файлом: ${targetRoot}`);
    targetRootExisted = true;
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
  }
  await mkdir(targetRoot, { recursive: true });
  if ((await readdir(targetRoot)).length > 0) {
    throw new Error(`Каталог внешнего пакета уже содержит данные; используйте новый каталог: ${targetRoot}`);
  }
  /** Перемещает ссылку на неизменяемый файл запроса в отдельный каталог. */
  const packageArtifact = (artifact: typeof manifest.artifacts.source) => ({ ...artifact, path: `request/${artifact.path}` });
  const packageManifest: StaticVariantManifest = {
    ...manifest,
    styleInput: { ...manifest.styleInput, path: `request/${manifest.styleInput.path}` },
    artifacts: {
      ...manifest.artifacts,
      source: packageArtifact(manifest.artifacts.source),
      glb: packageArtifact(manifest.artifacts.glb),
      frame: packageArtifact(manifest.artifacts.frame),
      texture: packageArtifact(manifest.artifacts.texture),
    },
  };
  const requestManifestBytes = Buffer.from(`${JSON.stringify(packageManifest, null, 2)}\n`, "utf8");
  const requestSha = sha256Bytes(requestManifestBytes);
  const sourceArtifacts = await Promise.all([
    resolveExistingPackagePath(sourceRoot, manifest.artifacts.source.path),
    resolveExistingPackagePath(sourceRoot, manifest.artifacts.glb.path),
    resolveExistingPackagePath(sourceRoot, manifest.artifacts.frame.path),
    resolveExistingPackagePath(sourceRoot, manifest.artifacts.texture.path),
    resolveExistingPackagePath(sourceRoot, manifest.styleInput.path),
  ]);
  const copyArtifact = options.copyFile ?? copyFile;
  try {
    const directoryResults = await Promise.allSettled([
      packageManifest.artifacts.source.path,
      packageManifest.artifacts.glb.path,
      packageManifest.artifacts.frame.path,
      packageManifest.artifacts.texture.path,
      packageManifest.styleInput.path,
    ].map(
      /** Создаёт родительский каталог запроса перед копированием артефакта. */
      (path) => mkdir(dirname(resolvePackagePath(targetRoot, path)), { recursive: true }),
    ));
    const directoryFailure = directoryResults.find(/** Находит первую ошибку подготовки каталогов. */ (result) => result.status === "rejected");
    if (directoryFailure?.status === "rejected") throw directoryFailure.reason;
    const copyResults = await Promise.allSettled([
      copyArtifact(sourceArtifacts[0]!, resolvePackagePath(targetRoot, packageManifest.artifacts.source.path)),
      copyArtifact(sourceArtifacts[1]!, resolvePackagePath(targetRoot, packageManifest.artifacts.glb.path)),
      copyArtifact(sourceArtifacts[2]!, resolvePackagePath(targetRoot, packageManifest.artifacts.frame.path)),
      copyArtifact(sourceArtifacts[3]!, resolvePackagePath(targetRoot, packageManifest.artifacts.texture.path)),
      copyArtifact(sourceArtifacts[4]!, resolvePackagePath(targetRoot, packageManifest.styleInput.path)),
      writeFile(resolve(targetRoot, "request-manifest.json"), requestManifestBytes),
    ]);
    const copyFailure = copyResults.find(/** Находит первую ошибку копирования или записи манифеста. */ (result) => result.status === "rejected");
    if (copyFailure?.status === "rejected") throw copyFailure.reason;
    await validateStaticVariantManifest(resolve(targetRoot, "request-manifest.json"));
    const job = {
      schemaVersion: "1.0",
      planId: manifest.planId,
      variantId: manifest.variantId,
      requestSha256: requestSha,
      styleId: packageManifest.styleId,
      revision: packageManifest.revision,
      briefId: packageManifest.briefId,
      styleInput: packageManifest.styleInput,
      sourceScene: packageManifest.artifacts.source,
      modelProfile: packageManifest.modelProfile,
      frameProfile: packageManifest.frameProfile,
      expectedReturn: ["glb", "frame"],
      externalRenderingPerformed: false,
    };
    const jobPath = resolve(targetRoot, "external-job.json");
    await writeFile(jobPath, `${JSON.stringify(job, null, 2)}\n`, "utf8");
    return jobPath;
  } catch (error) {
    await rm(resolve(targetRoot, "request"), { recursive: true, force: true });
    await Promise.all([
      rm(resolve(targetRoot, "request-manifest.json"), { force: true }),
      rm(resolve(targetRoot, "external-job.json"), { force: true }),
    ]);
    if (!targetRootExisted) await rm(targetRoot, { recursive: true, force: true });
    throw error;
  }
};

/** Проверяет и сохраняет возврат как отдельную версию, не меняя локальный принятый вариант. */
export const importStaticExternalReturn = async (returnManifestPath: string, acceptedRoot: string): Promise<string> => {
  const parsed = staticReturnManifestSchema.parse(await readJson(resolve(returnManifestPath)));
  const returnRoot = dirname(resolve(returnManifestPath));
  const localManifestPath = resolve(returnRoot, "request-manifest.json");
  const localManifest = await validateStaticVariantManifest(localManifestPath);
  const requestManifestBytes = await readFile(localManifestPath);
  const requestSha = sha256Bytes(requestManifestBytes);
  if (parsed.variantId !== localManifest.variantId || parsed.requestSha256 !== requestSha) {
    throw new Error("Возврат относится к другому варианту или изменённому заданию");
  }
  const roleFiles = new Map(parsed.files.map(
    /** Индексирует один возвратный файл по его типу. */
    (file) => [file.role, file],
  ));
  if (roleFiles.size !== 2 || !roleFiles.has("glb") || !roleFiles.has("frame")) throw new Error("Возврат должен содержать один GLB и один PNG-кадр");
  const glbFile = roleFiles.get("glb");
  const frameFile = roleFiles.get("frame");
  if (!glbFile || !frameFile) throw new Error("Возврат не содержит обязательные GLB и PNG");
  const glbBytes = await verifyArtifact(returnRoot, glbFile);
  const frameBytes = await verifyArtifact(returnRoot, frameFile);
  await validateGlbAgainstProfile(glbBytes, localManifest.modelProfile);
  const frameMetrics: RasterMetrics = await validateRaster(frameBytes, {
    format: localManifest.frameProfile.format,
    width: localManifest.frameProfile.width,
    height: localManifest.frameProfile.height,
    alpha: localManifest.frameProfile.background === "transparent",
  });
  const resultSha = sha256Bytes(`${glbFile.sha256}\n${frameFile.sha256}\n`);
  const targetRoot = resolve(acceptedRoot, parsed.variantId, parsed.returnId);
  await mkdir(dirname(targetRoot), { recursive: true });
  let targetExists = true;
  try {
    await readFile(resolve(targetRoot, "return-manifest.json"));
  } catch {
    targetExists = false;
  }
  if (targetExists) {
    const existing = staticReturnManifestSchema.parse(await readJson(resolve(targetRoot, "return-manifest.json")));
    if (existing.variantId === parsed.variantId
      && existing.returnId === parsed.returnId
      && existing.requestSha256 === parsed.requestSha256
      && existing.files.length === roleFiles.size
      && existing.files.every(
      /** Проверяет идемпотентность ранее принятого внешнего ответа. */
      (file) => roleFiles.get(file.role)?.sha256 === file.sha256,
      )) return targetRoot;
    throw new Error(`Идентификатор возврата ${parsed.returnId} уже занят другой версией`);
  }
  const staging = `${targetRoot}.tmp-${randomUUID()}`;
  await mkdir(staging, { recursive: true });
  try {
    await copyFile(resolvePackagePath(returnRoot, glbFile.path), resolve(staging, "model.glb"));
    await copyFile(resolvePackagePath(returnRoot, frameFile.path), resolve(staging, "frame.png"));
    await copyFile(localManifestPath, resolve(staging, "request-manifest.json"));
    const returnRecord = {
      ...parsed,
      files: [
        { role: "glb", path: "model.glb", sha256: glbFile.sha256 },
        { role: "frame", path: "frame.png", sha256: frameFile.sha256 },
      ],
    };
    await writeFile(resolve(staging, "return-manifest.json"), `${JSON.stringify(returnRecord, null, 2)}\n`, "utf8");
    await writeFile(resolve(staging, "return-report.json"), `${JSON.stringify({ resultSha256: resultSha, frameMetrics }, null, 2)}\n`, "utf8");
    await mkdir(dirname(targetRoot), { recursive: true });
    await rename(staging, targetRoot);
  } catch (error) {
    await rm(staging, { recursive: true, force: true });
    throw error;
  }
  return targetRoot;
};
