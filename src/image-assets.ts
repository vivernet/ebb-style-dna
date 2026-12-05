import sharp from "sharp";

/** Поддерживаемые форматы растрового результата. */
export type RasterFormat = "PNG" | "WebP";

/** Ожидаемые ограничения принятого файла. */
export interface RasterExpectation {
  /** Формат файла из утверждённого брифа. */
  format: RasterFormat;
  /** Точная ширина файла в пикселях. */
  width: number;
  /** Точная высота файла в пикселях. */
  height: number;
  /** Требуется ли прозрачный фон. */
  alpha: boolean;
}

/** Границы видимых пикселей по alpha-каналу. */
export interface RasterBounds {
  /** Первая колонка с alpha больше нуля. */
  left: number;
  /** Первая строка с alpha больше нуля. */
  top: number;
  /** Последняя колонка с alpha больше нуля. */
  right: number;
  /** Последняя строка с alpha больше нуля. */
  bottom: number;
}

/** Измеренные свойства декодированного файла. */
export interface RasterMetrics {
  /** Декодированный формат контейнера. */
  format: "png" | "webp" | "jpeg";
  /** Фактическая ширина в пикселях. */
  width: number;
  /** Фактическая высота в пикселях. */
  height: number;
  /** Число страниц или кадров файла. */
  pages: number;
  /** Наличие канала alpha в контейнере. */
  hasAlpha: boolean;
  /** Число пикселей с alpha, отличным от 255. */
  nonOpaquePixels: number;
  /** Число полностью прозрачных пикселей. */
  transparentPixels: number;
  /** Границы неполностью прозрачного силуэта или null для пустого изображения. */
  alphaBounds: RasterBounds | null;
  /** Значения alpha в четырёх углах по часовой стрелке. */
  cornerAlpha: [number, number, number, number];
}

/** Проверенные байты принятого файла и их метрики. */
export interface ValidatedRaster {
  /** Нормализованные или проверенные байты итогового файла. */
  bytes: Buffer;
  /** Метрики после декодирования сохранённого файла. */
  metrics: RasterMetrics;
}

/** Исходные и итоговые байты нормализованного изображения. */
export interface NormalizedRaster {
  /** Проверенный целевой файл. */
  accepted: ValidatedRaster;
  /** Исходные байты, полученные от провайдера. */
  sourceBytes: Buffer;
  /** Метрики декодированного исходного файла до изменения размера. */
  sourceMetrics: RasterMetrics;
  /** Описание операции преобразования. */
  transformation: string;
  /** Число пикселей с изменённой alpha после целевого кодирования. */
  alphaMismatchPixels: number;
  /** Изменение границ alpha относительно нормализованного промежуточного PNG. */
  alphaBoundsDeltaPx: number;
}

/** Декодирует PNG/WebP и вычисляет границу видимого alpha-силуэта. */
export const inspectRaster = async (bytes: Buffer): Promise<RasterMetrics> => {
  const image = sharp(bytes, { failOn: "error", animated: true });
  const metadata = await image.metadata();
  if ((metadata.format !== "png" && metadata.format !== "webp" && metadata.format !== "jpeg") || metadata.width === undefined || metadata.height === undefined) {
    throw new Error("Результат не является декодируемым PNG или WebP");
  }
  const pages = metadata.pages ?? 1;
  if (pages !== 1) throw new Error("Многокадровый или анимированный WebP не поддерживается");
  const { data, info } = await image.ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  let transparentPixels = 0;
  let nonOpaquePixels = 0;
  let left = info.width;
  let top = info.height;
  let right = -1;
  let bottom = -1;
  for (let y = 0; y < info.height; y += 1) {
    for (let x = 0; x < info.width; x += 1) {
      const alpha = data[(y * info.width + x) * info.channels + 3] ?? 255;
      if (alpha === 0) transparentPixels += 1;
      if (alpha < 255) nonOpaquePixels += 1;
      if (alpha > 0) {
        left = Math.min(left, x);
        top = Math.min(top, y);
        right = Math.max(right, x);
        bottom = Math.max(bottom, y);
      }
    }
  }
  const cornerAlpha = [
    data[3] ?? 255,
    data[((info.width - 1) * info.channels) + 3] ?? 255,
    data[((info.height - 1) * info.width * info.channels) + 3] ?? 255,
    data[(info.height * info.width * info.channels) - info.channels + 3] ?? 255,
  ] as [number, number, number, number];
  return {
    format: metadata.format,
    width: metadata.width,
    height: metadata.height,
    pages,
    hasAlpha: Boolean(metadata.hasAlpha),
    nonOpaquePixels,
    transparentPixels,
    alphaBounds: right < 0 ? null : { left, top, right, bottom },
    cornerAlpha,
  };
};

/** Сравнивает все alpha-пиксели двух файлов одинакового размера. */
export const countAlphaMismatches = async (first: Buffer, second: Buffer): Promise<number> => {
  const a = await sharp(first, { failOn: "error" }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const b = await sharp(second, { failOn: "error" }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  if (a.info.width !== b.info.width || a.info.height !== b.info.height) return a.info.width * a.info.height;
  let mismatches = 0;
  for (let pixel = 0; pixel < a.info.width * a.info.height; pixel += 1) {
    if (a.data[pixel * a.info.channels + 3] !== b.data[pixel * b.info.channels + 3]) mismatches += 1;
  }
  return mismatches;
};

/** Возвращает максимальное смещение четырёх координат alpha bounds. */
export const alphaBoundsDelta = (first: RasterMetrics["alphaBounds"], second: RasterMetrics["alphaBounds"]): number => {
  if (!first && !second) return 0;
  if (!first || !second) return Number.MAX_SAFE_INTEGER;
  return Math.max(
    Math.abs(first.left - second.left), Math.abs(first.top - second.top),
    Math.abs(first.right - second.right), Math.abs(first.bottom - second.bottom),
  );
};

/** Проверяет декодированные размеры и реальное состояние alpha по профилю. */
export const validateRaster = async (bytes: Buffer, expected: RasterExpectation): Promise<RasterMetrics> => {
  const metrics = await inspectRaster(bytes);
  const expectedFormat = expected.format === "PNG" ? "png" : "webp";
  if (metrics.format !== expectedFormat) throw new Error(`Формат ${metrics.format} не совпадает с брифом ${expected.format}`);
  if (metrics.width !== expected.width || metrics.height !== expected.height) throw new Error("Размер изображения не совпадает с брифом");
  if (expected.alpha) {
    if (!metrics.hasAlpha || metrics.cornerAlpha.some(
      /** Проверяет каждый угол результата на полную прозрачность. */
      (alpha) => alpha !== 0,
    )) throw new Error("Прозрачный профиль требует alpha-канал и прозрачные углы");
    if (metrics.nonOpaquePixels === 0 || !metrics.alphaBounds) throw new Error("Прозрачный профиль не содержит границы силуэта");
  } else if (metrics.nonOpaquePixels !== 0) {
    throw new Error("Непрозрачный профиль содержит прозрачные пиксели");
  }
  return metrics;
};

/** Нормализует PNG провайдера и сохраняет исходник при смене формата. */
export const normalizeProviderPng = async (sourceBytes: Buffer, expected: RasterExpectation): Promise<NormalizedRaster> => {
  const sourceMetrics = await inspectRaster(sourceBytes);
  if (sourceMetrics.format !== "png") throw new Error("OpenAI должен вернуть PNG перед локальной нормализацией");
  let image = sharp(sourceBytes, { failOn: "error" });
  const transformations: string[] = [];
  if (sourceMetrics.width !== expected.width || sourceMetrics.height !== expected.height) {
    image = image.resize(expected.width, expected.height, {
      fit: "contain",
      background: expected.alpha ? { r: 0, g: 0, b: 0, alpha: 0 } : "#ffffff",
    });
    transformations.push(`resize-contain:${sourceMetrics.width}x${sourceMetrics.height}->${expected.width}x${expected.height}`);
  }
  if (!expected.alpha && sourceMetrics.nonOpaquePixels > 0) {
    image = image.flatten({ background: "#ffffff" });
    transformations.push("flatten:opaque-white");
  }
  const normalizedPng = transformations.length ? await image.png().toBuffer() : sourceBytes;
  const acceptedBytes = expected.format === "PNG" && transformations.length === 0
    ? sourceBytes
    : expected.format === "PNG"
      ? normalizedPng
      : await sharp(normalizedPng, { failOn: "error" }).webp(expected.alpha ? { lossless: true } : {}).toBuffer();
  if (expected.format === "WebP") transformations.push(expected.alpha ? "encode:webp-lossless-alpha" : "encode:webp");
  const acceptedMetrics = await validateRaster(acceptedBytes, expected);
  const normalizedMetrics = await inspectRaster(normalizedPng);
  const alphaMismatchPixels = expected.alpha ? await countAlphaMismatches(normalizedPng, acceptedBytes) : 0;
  const alphaBoundsDeltaPx = expected.alpha ? alphaBoundsDelta(normalizedMetrics.alphaBounds, acceptedMetrics.alphaBounds) : 0;
  if (alphaMismatchPixels !== 0 || alphaBoundsDeltaPx !== 0) throw new Error("Кодирование WebP изменило альфа-границу");
  return {
    accepted: { bytes: acceptedBytes, metrics: acceptedMetrics },
    sourceBytes,
    sourceMetrics,
    transformation: transformations.length ? transformations.join("|") : "identity",
    alphaMismatchPixels,
    alphaBoundsDeltaPx,
  };
};
