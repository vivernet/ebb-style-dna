import { createHash } from "node:crypto";
import { mkdir, readFile, realpath, rename, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import sharp from "sharp";
import { z } from "zod";
import { ruleScopeSchema } from "./style.js";

/** Поддерживаемые категории референсов. */
export const referenceCategorySchema = ruleScopeSchema.exclude(["all"]);

/** Манифест одной регистрации с происхождением и условиями использования. */
export const referenceManifestEntrySchema = z.object({
  /** Путь к изображению относительно файла манифеста. */
  path: z.string().min(1),
  /** Категория, к которой относится изображённый объект. */
  category: referenceCategorySchema,
  /** Уникальный объект, показанный на изображении. */
  subject: z.string().min(1),
  /** Происхождение файла или описание синтетического материала. */
  origin: z.string().min(1),
  /** Лицензия, согласие владельца или иные условия использования. */
  usageTerms: z.string().min(1),
  /** Разрешает ли указанное условие передачу изображения внешнему анализатору. */
  externalAnalysisAllowed: z.boolean(),
});

/** Входной манифест набора референсов. */
export const referenceManifestSchema = z.object({
  /** Идентификатор стиля из паспорта, с которым сопоставляются референсы. */
  styleId: z.string().min(1),
  /** Объект, зарезервированный до анализа набора. */
  reservedSubject: z.string().min(1),
  /** Описания всех изображений для регистрации. */
  references: z.array(referenceManifestEntrySchema).min(1),
});

/** Цвет и доля его видимых пикселей после квантования. */
export const referenceColorSchema = z.object({
  /** Представительный HEX-цвет квантованной корзины. */
  hex: z.string().regex(/^#[0-9a-f]{6}$/i),
  /** Процент видимых пикселей в корзине. */
  percentage: z.number().min(0).max(100),
});

/** Зарегистрированный референс с измерениями и происхождением. */
export const referenceEntrySchema = z.object({
  /** Стабильный ID, производный от полного SHA-256 исходных байтов. */
  id: z.string().min(1),
  /** Полный SHA-256 исходных байтов. */
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  /** Абсолютный путь к исходному файлу, хранимый только в локальном каталоге. */
  sourcePath: z.string().min(1),
  /** MIME-тип распознанного формата. */
  mimeType: z.string().min(1),
  /** Ширина декодированного изображения в пикселях. */
  width: z.number().int().positive(),
  /** Высота декодированного изображения в пикселях. */
  height: z.number().int().positive(),
  /** Наличие ненулевой прозрачности в исходных данных. */
  hasAlpha: z.boolean(),
  /** Частые квантованные цвета видимых пикселей. */
  colors: z.array(referenceColorSchema),
  /** Категория изображённого объекта. */
  category: referenceCategorySchema,
  /** Уникальный предмет на изображении. */
  subject: z.string().min(1),
  /** Происхождение файла. */
  origin: z.string().min(1),
  /** Условия использования файла. */
  usageTerms: z.string().min(1),
  /** Разрешает ли владелец условий внешнюю передачу для анализа. */
  externalAnalysisAllowed: z.boolean(),
});

/** Локальный каталог одного проекта. */
export const referenceCatalogSchema = z.object({
  /** Версия формы каталога. */
  schemaVersion: z.literal("1.0"),
  /** Идентификатор стиля, к которому относится набор. */
  styleId: z.string().min(1),
  /** Новый объект, зарезервированный до анализа референсов. */
  reservedSubject: z.string().min(1),
  /** Зарегистрированные изображения и их локальные метаданные. */
  references: z.array(referenceEntrySchema),
});

/** Тип одного описания из манифеста регистрации. */
export type ReferenceManifestEntry = z.infer<typeof referenceManifestEntrySchema>;

/** Тип зарегистрированного изображения. */
export type ReferenceEntry = z.infer<typeof referenceEntrySchema>;

/** Тип локального каталога референсов. */
export type ReferenceCatalog = z.infer<typeof referenceCatalogSchema>;

/** Итог идемпотентной регистрации набора. */
export interface ImportReferencesResult {
  /** Идентификатор набора, вычисленный из отсортированных контрольных сумм. */
  catalogId: string;
  /** ID новых референсов, добавленных в каталог. */
  addedIds: string[];
  /** ID уже зарегистрированных референсов, распознанных повторно. */
  duplicateIds: string[];
  /** Общее число записей после импорта. */
  referenceCount: number;
}

/** Каталог хранится здесь относительно корня проекта, не рядом с пользовательским изображением. */
const CATALOG_RELATIVE_PATH = ".ebb-style-dna/reference-catalog.json";

/** Поддерживаемые MIME-типы для корректной записи результата декодирования. */
const IMAGE_MIME_TYPES: Record<string, string> = {
  /** Обозначение PNG из метаданных декодера. */
  png: "image/png",
  /** Обозначение JPEG из метаданных декодера. */
  jpeg: "image/jpeg",
  /** Обозначение WebP из метаданных декодера. */
  webp: "image/webp",
  /** Обозначение SVG из метаданных декодера. */
  svg: "image/svg+xml",
  /** Обозначение GIF из метаданных декодера. */
  gif: "image/gif",
  /** Обозначение TIFF из метаданных декодера. */
  tiff: "image/tiff",
  /** Обозначение AVIF из метаданных декодера. */
  avif: "image/avif",
  /** Обозначение HEIF из метаданных декодера. */
  heif: "image/heif",
};

/** Проверяет, что путь остаётся внутри корня проекта. */
const isInsideProject = (projectRoot: string, filePath: string): boolean => {
  const projectRelativePath = relative(projectRoot, filePath);
  return projectRelativePath !== "" && projectRelativePath !== ".." &&
    !projectRelativePath.startsWith(`..${sep}`) && !isAbsolute(projectRelativePath);
};

/** Возвращает пустой каталог, если локальное хранилище ещё не создано. */
export const readReferenceCatalog = async (projectRoot = process.cwd()): Promise<ReferenceCatalog> => {
  const resolvedRoot = await realpath(resolve(projectRoot));
  const catalogPath = resolve(resolvedRoot, CATALOG_RELATIVE_PATH);
  try {
    const storageDirectory = await realpath(dirname(catalogPath));
    if (!isInsideProject(resolvedRoot, storageDirectory)) {
      throw new Error("Локальная папка каталога не должна вести за пределы проекта");
    }
    const raw = await readFile(catalogPath, "utf8");
    return referenceCatalogSchema.parse(JSON.parse(raw));
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return { schemaVersion: "1.0", styleId: "unassigned", reservedSubject: "Не установлено", references: [] };
    }
    throw new Error(`Не удалось прочитать локальный каталог ${CATALOG_RELATIVE_PATH}: ${String(error)}`);
  }
};

/** Сохраняет каталог целиком атомарной заменой файла. */
const writeReferenceCatalog = async (catalog: ReferenceCatalog, projectRoot: string): Promise<void> => {
  const resolvedRoot = await realpath(resolve(projectRoot));
  const catalogPath = resolve(resolvedRoot, CATALOG_RELATIVE_PATH);
  await mkdir(dirname(catalogPath), { recursive: true });
  const storageDirectory = await realpath(dirname(catalogPath));
  if (!isInsideProject(resolvedRoot, storageDirectory)) {
    throw new Error("Локальная папка каталога не должна вести за пределы проекта");
  }
  const temporaryPath = `${catalogPath}.tmp-${process.pid}`;
  await writeFile(temporaryPath, `${JSON.stringify(catalog, null, 2)}\n`, "utf8");
  await rename(temporaryPath, catalogPath);
};

/** Вычисляет топ-5 корзин RGB для видимых пикселей с квантованием до 5 бит на канал. */
const calculateFrequentColors = (pixels: Buffer, channels: number): ReferenceEntry["colors"] => {
  const histogram = new Map<number, number>();
  let visiblePixels = 0;
  for (let offset = 0; offset < pixels.length; offset += channels) {
    const alpha = channels >= 4 ? pixels[offset + 3] ?? 255 : 255;
    if (alpha === 0) continue;
    const red = (pixels[offset] ?? 0) >> 3;
    const green = (pixels[offset + 1] ?? 0) >> 3;
    const blue = (pixels[offset + 2] ?? 0) >> 3;
    const key = (red << 10) | (green << 5) | blue;
    histogram.set(key, (histogram.get(key) ?? 0) + 1);
    visiblePixels += 1;
  }
  if (visiblePixels === 0) return [];
  return [...histogram.entries()]
    .filter(
      /** Отбрасывает редкие цвета с долей меньше установленного порога. */
      ([, count]) => count / visiblePixels >= 0.01,
    )
    .sort(
      /** Сортирует цвета по частоте и затем по устойчивому числовому ключу. */
      ([leftKey, leftCount], [rightKey, rightCount]) => rightCount - leftCount || leftKey - rightKey,
    )
    .slice(0, 5)
    .map(
      /** Преобразует пять наиболее частых корзин в публичное представление. */
      ([key, count]) => {
      const red = ((key >> 10) & 31) * 8 + 4;
      const green = ((key >> 5) & 31) * 8 + 4;
      const blue = (key & 31) * 8 + 4;
      const hex = `#${[red, green, blue].map(
        /** Представляет канал RGB двумя шестнадцатеричными цифрами. */
        (channel) => channel.toString(16).padStart(2, "0"),
      ).join("")}`;
      return { hex, percentage: Math.round((count / visiblePixels) * 10000) / 100 };
      },
    );
};

/** Декодирует изображение и вычисляет его технические свойства. */
const inspectImage = async (filePath: string): Promise<Pick<ReferenceEntry, "mimeType" | "width" | "height" | "hasAlpha" | "colors">> => {
  try {
    const metadata = await sharp(filePath, { failOn: "error" }).metadata();
    const decoded = await sharp(filePath, { failOn: "error" }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const format = metadata.format ? IMAGE_MIME_TYPES[metadata.format] : undefined;
    if (!format) throw new Error(`Формат ${metadata.format ?? "не определён"} не поддерживается`);
    return {
      mimeType: format,
      width: decoded.info.width,
      height: decoded.info.height,
      hasAlpha: metadata.hasAlpha ?? false,
      colors: calculateFrequentColors(decoded.data, decoded.info.channels),
    };
  } catch (error) {
    throw new Error(`Файл не удалось декодировать: ${error instanceof Error ? error.message : String(error)}`);
  }
};

/** Вычисляет стабильный ID набора из полного списка его контрольных сумм. */
export const getReferenceCatalogId = (catalog: ReferenceCatalog): string => {
  const checksums = catalog.references.map(
    /** Собирает контрольные суммы для детерминированного ID набора. */
    (reference) => reference.sha256,
  ).sort().join("\n");
  return `catalog-${createHash("sha256").update(checksums).digest("hex")}`;
};

/** Читает локальное изображение и проверяет, что после импорта его байты не изменились. */
export const readVerifiedReferenceBytes = async (reference: ReferenceEntry): Promise<Buffer> => {
  const filePath = await realpath(reference.sourcePath).catch(
    /** Преобразует ошибку поиска в диагностику с ID референса. */
    (error: unknown) => {
      throw new Error(`Референс ${reference.id} недоступен: ${String(error)}`);
    },
  );
  const bytes = await readFile(filePath);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  if (sha256 !== reference.sha256) {
    throw new Error(`Байты референса ${reference.id} изменились; импортируйте обновлённый файл заново`);
  }
  return bytes;
};

/** Импортирует манифест, декодирует изображения и безопасно устраняет дубликаты по SHA-256. */
export const importReferenceManifest = async (
  manifestPathInput: string,
  projectRootInput = process.cwd(),
): Promise<ImportReferencesResult> => {
  const projectRoot = await realpath(resolve(projectRootInput));
  const unresolvedManifestPath = resolve(projectRoot, manifestPathInput);
  const manifestPath = await realpath(unresolvedManifestPath).catch(
    /** Указывает, что манифест не может быть разрешён в существующий файл. */
    (error: unknown) => {
      throw new Error(`Не удалось открыть манифест: ${String(error)}`);
    },
  );
  let manifestInput: unknown;
  try {
    manifestInput = JSON.parse(await readFile(manifestPath, "utf8"));
  } catch (error) {
    throw new Error(`Не удалось прочитать манифест ${manifestPath}: ${String(error)}`);
  }
  const manifest = referenceManifestSchema.parse(manifestInput);
  const catalog = await readReferenceCatalog(projectRoot);
  if (catalog.references.length > 0 && (catalog.reservedSubject !== manifest.reservedSubject || catalog.styleId !== manifest.styleId)) {
    throw new Error("Каталог уже связан с другим стилем или зарезервированным объектом; создайте отдельный проект для нового набора");
  }
  const byChecksum = new Map(catalog.references.map(
    /** Индексирует существующие записи по контрольной сумме. */
    (reference) => [reference.sha256, reference],
  ));
  const addedIds: string[] = [];
  const duplicateIds: string[] = [];
  const manifestDirectory = dirname(manifestPath);
  for (const [index, input] of manifest.references.entries()) {
    if (isAbsolute(input.path)) {
      throw new Error(`references.${index}.path: укажите путь относительно файла манифеста`);
    }
    const unresolvedFilePath = resolve(manifestDirectory, input.path);
    const filePath = await realpath(unresolvedFilePath).catch(
      /** Привязывает ошибку разрешения пути к строке манифеста. */
      (error: unknown) => {
        throw new Error(`references.${index}.path (${input.path}): ${String(error)}`);
      },
    );
    const bytes = await readFile(filePath).catch(
      /** Добавляет индекс и путь манифеста к ошибке чтения файла. */
      (error: unknown) => {
        throw new Error(`references.${index}.path (${input.path}): ${String(error)}`);
      },
    );
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const id = `ref-${sha256}`;
    const existing = byChecksum.get(sha256);
    if (existing) {
      const metadataMatches = existing.category === input.category && existing.subject === input.subject &&
        existing.origin === input.origin && existing.usageTerms === input.usageTerms &&
        existing.externalAnalysisAllowed === input.externalAnalysisAllowed;
      if (!metadataMatches) {
        throw new Error(`references.${index}: SHA-256 уже зарегистрирован с другими метаданными; условия не заменены`);
      }
      try {
        await readVerifiedReferenceBytes(existing);
      } catch {
        existing.sourcePath = filePath;
      }
      duplicateIds.push(existing.id);
      continue;
    }
    const imageMetadata = await inspectImage(filePath).catch(
      /** Указывает запись манифеста, для которой не удалось декодировать файл. */
      (error: unknown) => {
        throw new Error(`references.${index}.path (${input.path}): ${String(error)}`);
      },
    );
    const reference: ReferenceEntry = {
      id,
      sha256,
      sourcePath: filePath,
      ...imageMetadata,
      category: input.category,
      subject: input.subject,
      origin: input.origin,
      usageTerms: input.usageTerms,
      externalAnalysisAllowed: input.externalAnalysisAllowed,
    };
    const validReference = referenceEntrySchema.parse(reference);
    catalog.references.push(validReference);
    byChecksum.set(sha256, validReference);
    addedIds.push(id);
  }
  if (catalog.references.length === 0) throw new Error("Манифест не содержит новых или ранее зарегистрированных изображений");
  catalog.reservedSubject = manifest.reservedSubject;
  catalog.styleId = manifest.styleId;
  catalog.references.sort(
    /** Сортирует каталог по стабильным ID, независимо от порядка импорта. */
    (left, right) => left.id.localeCompare(right.id),
  );
  await writeReferenceCatalog(catalog, projectRoot);
  return {
    catalogId: getReferenceCatalogId(catalog),
    addedIds,
    duplicateIds,
    referenceCount: catalog.references.length,
  };
};
