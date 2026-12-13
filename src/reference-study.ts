/** Локальное сравнение скриншотов в памяти. Оригиналы не регистрируются в файловом каталоге. */
import { createHash } from "node:crypto";
import sharp from "sharp";
import { z } from "zod";
import { referenceCategorySchema } from "./reference-catalog.js";
import { analysisRecordSchema, stylePassportSchema } from "./style.js";

/** Размер одного изображения до кодирования в base64, в байтах. */
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
/** Суммарный размер исходных файлов, в байтах. */
const MAX_TOTAL_BYTES = 20 * 1024 * 1024;
/** Предельная площадь декодированного кадра в пикселях. */
const MAX_PIXELS = 24_000_000;

/** Метаданные набора и право на локальный разбор проверяются до декодирования. */
const studySchema = z.object({
  /** Общая категория для всех источников и целевого объекта. */
  category: referenceCategorySchema,
  /** Описание происхождения, доступное только в локальной записи. */
  origin: z.string().trim().min(1),
  /** Условия использования подтверждённого набора. */
  usageTerms: z.string().trim().min(1),
  /** Обязательно осознанное разрешение локального анализа. */
  consent: z.literal(true),
  /** Независимые предметы задаются пользователем, а не выводятся из имени файла. */
  references: z.array(z.object({
    /** Краткое описание показанного предмета. */
    subject: z.string().trim().min(1),
    /** Байты до 8 МиБ в стандартном base64 без префикса data URL. */
    dataBase64: z.string().min(1),
  })).min(1).max(6),
});

/** Дополнительные поля, обязательные только при явном создании паспорта. */
const choicesSchema = z.object({
  /** Короткий ID, пригодный для имени экспортируемого файла. */
  styleId: z.string().trim().regex(/^[A-Za-z0-9_-]{1,120}$/u),
  /** Название стиля для библиотеки. */
  title: z.string().trim().min(1),
  /** Новый объект будущего брифа. */
  subject: z.string().trim().min(1),
  /** Идентификаторы предложений, которые нужно пересчитать на сервере. */
  selectedRuleIds: z.array(z.string().min(1)),
  /** Авторские правила записываются отдельно от измеренных наблюдений. */
  customRules: z.array(z.string().trim().min(1)),
});

/** Один кадр в безопасном ответе редактора. */
interface ImageMetrics {
  /** Ширина видимого холста в пикселях после учёта ориентации. */
  width: number;
  /** Высота холста в пикселях после учёта ориентации. */
  height: number;
  /** До пяти наиболее частых оттенков и их доли от всех видимых пикселей. */
  colors: Array<{
    /** Средний цвет укрупнённой группы в sRGB. */
    hex: string;
    /** Доля группы в процентах. */
    percentage: number;
  }>;
  /** Средняя взвешенная яркость sRGB по шкале 0–100. */
  brightness: number;
  /** Средняя насыщенность HSV в процентах. */
  saturation: number;
  /** Размах между 10-м и 90-м процентилями яркости по шкале 0–100. */
  contrast: number;
}

/** Пояснение к предложенному правилу или расхождению. */
interface Suggestion {
  /** Стабильный ID предлагаемого правила. */
  id: string;
  /** Отображаемое название признака. */
  feature: string;
  /** Формулировка для паспорта либо пояснение о расхождении. */
  text: string;
  /** Достаточность оснований до решения пользователя. */
  status: "established" | "hypothesis" | "conflict";
}

/** Ключ группы RGB из трёх старших битов каждого канала. */
const colorKey = (red: number, green: number, blue: number): number =>
  ((red >> 5) << 6) | ((green >> 5) << 3) | (blue >> 5);

/** Округляет значение по шкале 0–100 до сотых для показа и сравнения. */
const rounded = (value: number): number => Math.round(value * 100) / 100;

/**
 * Измеряет по одному разу каждый пиксель с ненулевым alpha.
 * @param pixels Плотно упакованный буфер RGBA с восемью битами на канал.
 * @returns Палитра и численные характеристики без исходных байтов.
 * @throws Если все пиксели изображения полностью прозрачны.
 */
function measureColors(pixels: Buffer): Omit<ImageMetrics, "width" | "height"> {
  /** В каждой группе накапливаем сумму каналов для среднего цвета. */
  const groups = Array.from({ length: 512 },
    /** Числовые суммы каналов могут превосходить предел 32-битного целого. */
    (_, key) => ({ key, count: 0, red: 0, green: 0, blue: 0 }),
  );
  /** Гистограмма яркости с шагом в один уровень sRGB. */
  const histogram = new Uint32Array(256);
  /** Число учтённых пикселей, включая частично прозрачные. */
  let visible = 0;
  /** Сумма яркостей по шкале 0–255. */
  let lightSum = 0;
  /** Сумма насыщенностей по шкале 0–1. */
  let saturationSum = 0;
  for (let offset = 0; offset < pixels.length; offset += 4) {
    if (pixels[offset + 3] === 0) continue;
    /** Каналы одного видимого пикселя sRGB. */
    const red = pixels[offset]!, green = pixels[offset + 1]!, blue = pixels[offset + 2]!;
    /** Суммы компонент в группе близких цветов. */
    const group = groups[colorKey(red, green, blue)]!;
    group.count += 1;
    group.red += red;
    group.green += green;
    group.blue += blue;
    /** Коэффициенты Rec. 709 применяются к кодированным каналам sRGB. */
    const light = 0.2126 * red + 0.7152 * green + 0.0722 * blue;
    /** Для чёрного насыщенность полагается нулевой. */
    const maximum = Math.max(red, green, blue);
    lightSum += light;
    saturationSum += maximum ? (maximum - Math.min(red, green, blue)) / maximum : 0;
    histogram[Math.round(light)]! += 1;
    visible += 1;
  }
  if (!visible) throw new Error("Скриншот полностью прозрачен. Выберите кадр с видимым изображением.");
  /** Находит первый уровень, на котором накоплена указанная доля видимых пикселей. */
  const percentile = (fraction: number): number => {
    /** Сколько пикселей осталось до нужного ранга. */
    let remaining = Math.ceil(visible * fraction);
    for (const [level, count] of histogram.entries()) {
      remaining -= count;
      if (remaining <= 0) return level;
    }
    return 255;
  };
  /** При одинаковых частотах порядок определяется ключом цвета. */
  const colors = groups.filter(
    /** Убирает группы без пикселей. */
    (group) => group.count > 0,
  ).sort(
    /** Ставит самые частые цвета на первое место. */
    (left, right) => right.count - left.count || left.key - right.key,
  ).slice(0, 5).map(
    /** Возвращает реальный средний оттенок группы и её долю. */
    ({ red, green, blue, count }) => {
      /** По два шестнадцатеричных разряда на канал. */
      const hex = [red, green, blue].map(
        /** Округляет средний канал до ближайшего уровня. */
        (sum) => Math.round(sum / count).toString(16).padStart(2, "0"),
      ).join("");
      return { hex: `#${hex}`, percentage: rounded(100 * count / visible) };
    },
  );
  return {
    colors, brightness: rounded(100 * lightSum / (255 * visible)),
    saturation: rounded(100 * saturationSum / visible),
    contrast: rounded(100 * (percentile(0.9) - percentile(0.1)) / 255),
  };
}

/**
 * Проверяет управляющий блок APNG, когда декодер видит только первый кадр.
 * @param bytes Исходные байты PNG.
 * @returns Истину при наличии блока acTL перед данными изображения.
 */
function hasAnimationControl(bytes: Buffer): boolean {
  // Длина PNG-блока исключает поля длины, типа и контрольной суммы.
  for (let offset = 8; offset + 12 <= bytes.length; offset += bytes.readUInt32BE(offset) + 12) {
    /** Тип очередного блока, не произвольное совпадение внутри сжатых данных. */
    const type = bytes.toString("latin1", offset + 4, offset + 8);
    if (type === "acTL") return true;
    if (type === "IDAT") break;
  }
  return false;
}

/**
 * Проверяет контейнер и декодирует отдельный кадр без записи на диск.
 * @param bytes Проверенные по размеру байты.
 * @returns Метрики, MIME-тип и признак исходного альфа-канала.
 * @throws При неподдерживаемом формате, анимации, избытке пикселей или ошибке декодирования.
 */
async function inspectScreenshot(bytes: Buffer) {
  /** Ошибка не раскрывает технических сообщений декодера и содержимого кадра. */
  const unreadable = new Error("Выберите читаемый статичный PNG, JPEG или WebP.");
  /** Проверяем сигнатуры до вызова декодера других форматов. */
  const recognized = bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))
    || bytes.subarray(0, 3).equals(Buffer.from("ffd8ff", "hex"))
    || (bytes.toString("latin1", 0, 4) === "RIFF" && bytes.toString("latin1", 8, 12) === "WEBP");
  if (!recognized) throw unreadable;
  /** Ограничитель декодера срабатывает до выделения буфера полного разрешения. */
  const image = sharp(bytes, { limitInputPixels: MAX_PIXELS, failOn: "error" });
  /** Заголовок даёт возможность отсеять анимации до обработки первого кадра. */
  const metadata = await image.metadata().catch(
    /** Подменяет непереносимую диагностику libvips понятной ошибкой. */
    (error: unknown) => {
      if (error instanceof Error && error.message.includes("pixel limit")) throw new Error("Допустимо до 24 000 000 пикселей на скриншот.");
      throw unreadable;
    },
  );
  if (!["png", "jpeg", "webp"].includes(metadata.format)) throw unreadable;
  if ((metadata.pages ?? 1) !== 1 || metadata.delay?.length || (metadata.format === "png" && hasAnimationControl(bytes))) {
    throw new Error("Анимация не поддерживается. Выберите один неподвижный кадр.");
  }
  /** Декодируем в едином цветовом пространстве, включая серые снимки и JPEG с ориентацией EXIF. */
  const { data, info } = await image.autoOrient().toColourspace("srgb").ensureAlpha().raw().toBuffer({ resolveWithObject: true }).catch(
    /** Ошибка декодирования одного файла отклоняет весь набор. */
    () => { throw unreadable; },
  );
  return {
    metrics: { width: info.width, height: info.height, ...measureColors(data) },
    mimeType: `image/${metadata.format}`, hasAlpha: metadata.hasAlpha,
  };
}

/** Сравнивает предметы без различий в регистре, типографике и повторных пробелах. */
const normalizeSubject = (value: string): string => value.normalize("NFKC").trim().replace(/\s+/gu, " ").toLowerCase();

/** Находит укрупнённую группу для среднего HEX-оттенка палитры. */
function paletteKey(hex: string): number {
  /** Цвет в числовом виде RRGGBB. */
  const rgb = Number.parseInt(hex.slice(1), 16);
  return colorKey(rgb >>> 16, (rgb >>> 8) & 255, rgb & 255);
}

/**
 * Сравнивает одни и те же признаки на всём наборе.
 * @param images Измерения в порядке загрузки.
 * @param repeated Присутствуют ли разные предметы минимум на двух разных изображениях.
 * @returns Подтверждённые совпадения, гипотезы и расхождения.
 */
export function compareScreenshots(images: ImageMetrics[], repeated: boolean): Suggestion[] {
  /** Статус совпадающего диапазона или общей палитры. */
  const status = repeated ? "established" : "hypothesis";
  /** Шкалы признаков с двумя порогами, верхнее значение каждой границы относится к следующей группе. */
  const scales = [
    {
      key: "brightness", feature: "Яркость", bounds: [35, 65],
      rules: ["Сделайте основную массу тонов тёмной", "Опирайтесь на средние тона", "Сохраните светлую основу изображения"],
    },
    {
      key: "saturation", feature: "Насыщенность", bounds: [25, 60],
      rules: ["Используйте приглушённые оттенки", "Сохраняйте умеренную насыщенность цвета", "Используйте насыщенные цвета на крупных формах"],
    },
    {
      key: "contrast", feature: "Контраст", bounds: [30, 60],
      rules: ["Сблизьте светлые и тёмные тона", "Сохраните умеренный перепад между светом и тенью", "Явно разделите светлые и тёмные массы"],
    },
  ] as const;
  /** Рекомендации рассчитаны по всем изображениям, в том числе при повторном запросе создания. */
  const suggestions = scales.map(
    /** Противоречащие диапазоны нельзя свести к одному правилу автоматически. */
    ({ key, feature, bounds, rules }): Suggestion => {
      /** Наблюдаемые значения по шкале 0–100. */
      const values = images.map(/** Выбирает одну метрику для всех кадров. */ (image) => image[key]);
      /** Группы низких, средних и высоких значений. */
      const groups = new Set(values.map(
        /** Обе границы входят в более высокую группу. */
        (value) => value < bounds[0] ? 0 : value < bounds[1] ? 1 : 2,
      ));
      /** Наименьшее и наибольшее измерения для пояснения разброса. */
      const low = Math.min(...values), high = Math.max(...values);
      if (groups.size > 1) {
        return { id: `study-${key}`, feature, status: "conflict", text: `Значения от ${low} до ${high} попали в разные диапазоны. Общий ориентир не определён.` };
      }
      /** Все кадры попали в одну группу. */
      const group = groups.values().next().value!;
      /** Числовой ориентир относится к композиции целиком. */
      const target = low === high ? String(low) : `${low}–${high}`;
      return { id: `study-${key}`, feature, status, text: `${rules[group]}. Ориентир по шкале «${feature}» — ${target} из 100.` };
    },
  );
  /** Из наиболее частых оттенков первого кадра оставляем только общие для всех кадров группы. */
  const common = images[0]!.colors.filter(
    /** Учитывает близкие оттенки, не требуя идентичных байтов цвета в JPEG. */
    (color) => images.every(
      /** Ищет ту же группу среди пяти самых частых цветов каждого снимка. */
      (image) => image.colors.some(
        /** Отсекает очень редкие оттенки при выборе ориентира. */
        (other) => other.percentage >= 1 && paletteKey(other.hex) === paletteKey(color.hex),
      ),
    ),
  );
  if (common.length) {
    /** HEX первого примера служат ориентиром для всех найденных групп. */
    const swatches = common.map(/** Берёт только текст цвета без метаданных снимка. */ (color) => color.hex);
    suggestions.push({ id: "study-palette", feature: "Палитра", status, text: `Используйте близкие оттенки в основной палитре — ${swatches.join(", ")}.` });
  }
  return suggestions;
}

/**
 * Выполняет локальное исследование и при явном выборе подготавливает черновик для одной транзакции редактора.
 * @param input Снимки и метаданные от браузера, при создании также выбранные правила и новый объект.
 * @param create Признак явной команды создания, без неё возвращаются только безопасные измерения.
 * @returns Измерения и предложения, для создания также паспорт и отдельные локальные основания без путей и файлов.
 * @throws При ошибке входных данных, недопустимом изображении или выборе недоступного предложения.
 */
export async function analyzeScreenshots(input: unknown, create: boolean) {
  /** Проверка общих прав и полей, не сохраняющая дополнительные клиентские данные. */
  const parsed = studySchema.safeParse(input);
  if (!parsed.success) {
    /** Сообщение не копирует некорректное значение, в том числе двоичные данные. */
    const field = parsed.error.issues[0]?.path[0];
    if (field === "consent") throw new Error("Подтвердите право локального анализа скриншотов.");
    if (field === "references") throw new Error("Выберите от 1 до 6 скриншотов и опишите предмет каждого.");
    throw new Error("Укажите общую категорию, источник и условия использования скриншотов.");
  }
  /** Проверенные поля сохраняются только после принятия всего набора. */
  const { category, references, origin, usageTerms } = parsed.data;
  /** Поля черновика не участвуют в предварительном анализе. */
  const choices = create ? choicesSchema.safeParse(input) : undefined;
  if (choices && !choices.success) {
    if (choices.error.issues[0]?.path[0] === "styleId") throw new Error("Для ID стиля используйте от 1 до 120 латинских букв, цифры, дефис или подчёркивание.");
    throw new Error("Укажите название стиля, новый объект и выбранные правила без пустых строк.");
  }
  /** Нормализация исключает ложное подтверждение из-за разных пробелов и регистра. */
  const subjects = new Set(references.map(/** Сравнивает описания предметов. */ (entry) => normalizeSubject(entry.subject)));
  if (choices && subjects.has(normalizeSubject(choices.data.subject))) throw new Error("Для брифа нужен новый объект, которого нет на скриншотах.");
  /** Общая валидация байтов для ручного разбора и нового мастера. */
  const { images, sources } = await measureCollection(references, { category, origin, usageTerms });
  /** Изображения и правила для показа до записи в базу. */
  const preview = { images, suggestions: compareScreenshots(images, subjects.size >= 2) };
  if (!choices) return { preview };
  /** Авторские поля не смешиваются с описаниями исходных предметов. */
  const { styleId, title, subject, selectedRuleIds, customRules } = choices.data;
  /** Переносимые формулировки, отдельно от локальной информации об источниках. */
  const rules: z.infer<typeof stylePassportSchema>["rules"] = [];
  /** Замеры и ссылки на правила предназначены только для локального просмотра. */
  const observations: z.infer<typeof analysisRecordSchema>["observations"] = [];
  for (const id of selectedRuleIds) {
    /** Напрямую принимать клиентские формулировки от имени системы нельзя. */
    const suggestion = preview.suggestions.find(/** Проверяет ссылку на вычисленный сервером признак. */ (item) => item.id === id);
    if (!suggestion || suggestion.status === "conflict" || rules.some(/** Проверяет повторный выбор. */ (rule) => rule.id === id)) {
      throw new Error("Выберите только доступные предложения без расхождений и повторов.");
    }
    rules.push({ id, scope: category, text: suggestion.text });
    observations.push({
      id: `basis-${id}`, ruleId: id, scope: category, text: suggestion.text, status: suggestion.status,
      feature: suggestion.feature, value: suggestion.text, method: "Сопоставление локальных измерений",
      referenceIds: sources.map(/** Перечисляет опорные снимки. */ (source) => source.id),
    });
  }
  for (const [index, text] of customRules.entries()) rules.push({ id: `author-${index + 1}`, scope: category, text });
  for (const [index, image] of images.entries()) {
    /** Воспроизводимая сводка метрик после повторного открытия паспорта. */
    const swatches = image.colors.map(/** Форматирует локальные доли оттенков. */ (color) => `${color.hex} (${color.percentage}%)`);
    /** Все значения относятся к одному кадру без полностью прозрачных пикселей. */
    const value = `${image.width} × ${image.height} px. Яркость ${image.brightness}, насыщенность ${image.saturation}, контраст ${image.contrast}. Палитра ${swatches.join(", ")}.`;
    observations.push({
      id: `measurement-${index + 1}`, referenceIds: [sources[index]!.id], scope: category,
      feature: `Скриншот ${index + 1}`, text: value, value, status: "established",
      method: "Видимые пиксели sRGB. Яркость по Rec. 709, насыщенность HSV, контраст P90 − P10, шкала 0–100. Палитра RGB по 3 бита на канал.",
    });
  }
  /** Обычный черновик с начальным брифом, доступный штатному редактору. */
  const passport = stylePassportSchema.parse({
    schemaVersion: "0.1-draft", styleId, revision: 1, rules,
    briefs: [{ id: "brief-1", category, subject, profile: { format: "PNG", width: 512, height: 512, background: "transparent" } }],
  });
  // Снимки не регистрируются в каталоге. Форма без analysisVersion допускает отсутствие sourcePath.
  /** Локальные измерения без визуальной интерпретации и разрешений на внешнюю отправку. */
  const analysis = analysisRecordSchema.parse({
    styleId, reservedSubject: subject, references: sources, observations, analysisStatus: "not-run",
    analysisNote: "Выполнены только локальные измерения. Внешний визуальный анализ не запускался.", transferApprovals: [],
  });
  return { preview, draft: { title, passport, analysis } };
}


/**
 * Декодирует набор целиком, не сохраняя оригиналы или имена файлов.
 * @param references Проверяемые изображения, с описаниями только при ручном разборе.
 * @param metadata Общее происхождение и категория, если она задана.
 * @returns Измерения и локальные основания с хэшами.
 * @throws При недопустимом размере, формате или повторе кадра.
 */
export async function measureCollection(
  references: Array<{
    /** Байты кадра. */
    dataBase64: string;
    /** Необязательная подпись. */
    subject?: string;
  }>,
  metadata: Pick<z.infer<typeof analysisRecordSchema>["references"][number], "origin" | "usageTerms" | "category">,
) {
  if (!references.length || references.length > 6) throw new Error("Выберите от одного до шести изображений.");
  /** Отдельная коллекция измерений для безопасного ответа браузеру. */
  const images: ImageMetrics[] = [];
  /** Локальные основания не содержат исходных байтов или файловых путей. */
  const sources: z.infer<typeof analysisRecordSchema>["references"] = [];
  /** Суммарное число байтов до декодирования в пиксели. */
  let total = 0;
  for (const [index, reference] of references.entries()) {
    /** Позиция изображения в форме для понятной диагностики. */
    const label = `Скриншот ${index + 1}`;
    if (reference.dataBase64.length > 4 * Math.ceil(MAX_IMAGE_BYTES / 3)) throw new Error(`${label} превышает 8 МиБ.`);
    /** Проверяем стандартное кодирование повторным преобразованием без эвристик Buffer.from. */
    const bytes = Buffer.from(reference.dataBase64, "base64");
    if (bytes.length > MAX_IMAGE_BYTES) throw new Error(`${label} превышает 8 МиБ.`);
    if (!bytes.length || bytes.toString("base64") !== reference.dataBase64) throw new Error(`${label} повреждён. Выберите файл заново.`);
    total += bytes.length;
    if (total > MAX_TOTAL_BYTES) throw new Error("Общий размер скриншотов превышает 20 МиБ.");
    /** Одни и те же байты не считаются независимыми основаниями. */
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    if (sources.some(/** Сверяет оригиналы до обработки. */ (entry) => entry.sha256 === sha256)) {
      throw new Error(`${label} повторяет уже выбранный файл.`);
    }
    /** Декодируется только один кадр за раз, чтобы не удерживать пиксели всего набора в памяти. */
    const { metrics, mimeType, hasAlpha } = await inspectScreenshot(bytes).catch(
      /** Указывает конкретную позицию недопустимого кадра. */
      (error: Error) => { throw new Error(`${label}. ${error.message}`); },
    );
    images.push(metrics);
    sources.push({
      id: `ref-${sha256}`, sha256, ...metadata, ...(reference.subject ? { subject: reference.subject } : {}), mimeType, hasAlpha,
      width: metrics.width, height: metrics.height, colors: metrics.colors, externalAnalysisAllowed: false,
    });
  }
  return { images, sources };
}
