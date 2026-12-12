/** Синтетические проверки измерений, выбора правил и локальных ограничений на скриншоты. */
import { crc32 } from "node:zlib";
import sharp from "sharp";
import { expect, it } from "vitest";
import { createHandoff, validateAnalysisRecord } from "../src/operations.js";
import { analyzeScreenshots } from "../src/reference-study.js";

/** Создаёт небольшой статичный PNG заданного цвета или синтетический кадр для проверки предела. */
const png = (background: string, width = 4, height = 4) =>
  sharp({ create: { background, width, height, channels: 4 } }).png().toBuffer();

/** Создаёт разрешённый набор, каждый файл из которого относится к отдельному предмету. */
const study = (...files: Buffer[]) => ({
  category: "ui", origin: "Синтетический источник", usageTerms: "Только локальные измерения", consent: true,
  references: files.map(
    /** Имена файлов в запросе не нужны. */
    (bytes, index) => ({ subject: `Панель ${index + 1}`, dataBase64: bytes.toString("base64") }),
  ),
});

/** Поля создания нового черновика без заимствования предметов из референсов. */
const draftFields = { title: "Новый стиль", styleId: "test-UI_1", subject: "Часы", customRules: ["Скруглить края."], selectedRuleIds: [] };

it("учитывает только видимые пиксели и измеряет доли, яркость, насыщенность и контраст",
  /** Один серый пиксель невидим, красный виден частично, белый полностью. */
  async () => {
    /** Граничная прозрачность в один уровень по-прежнему входит в расчёт. */
    const rgba = Buffer.from([80, 80, 80, 0, 255, 0, 0, 1, 255, 255, 255, 255]);
    /** Синтетический кадр без потерь при кодировании. */
    const source = await sharp(rgba, { raw: { width: 3, height: 1, channels: 4 } }).png().toBuffer();
    /** Единственный предмет не подтверждает обобщение. */
    const { preview, draft } = await analyzeScreenshots(study(source), false);
    expect(draft).toBeUndefined();
    expect(preview.images[0]).toMatchObject({ width: 3, height: 1, saturation: 50 });
    expect(preview.images[0]!.colors).toEqual([{ hex: "#ff0000", percentage: 50 }, { hex: "#ffffff", percentage: 50 }]);
    expect(preview.images[0]!.brightness).toBeCloseTo(60.63, 1);
    expect(preview.images[0]!.contrast).toBeCloseTo(78.82, 1);
    for (const suggestion of preview.suggestions) expect(suggestion.status).toBe("hypothesis");
  },
);

it("сравнивает PNG, JPEG и WebP, отличает разные предметы и включает только выбранные правила",
  /** Проверяет межформатное сравнение и чистоту переносимого текста. */
  async () => {
    /** Один синтетический тон сохранён в трёх форматах с разными хэшами. */
    const source = await png("#222222");
    /** Набор из трёх предметов одной категории. */
    const request = study(source, await sharp(source).jpeg().toBuffer(), await sharp(source).webp().toBuffer());
    /** Совпадение всех групп подтверждается тремя разными предметами. */
    const { preview } = await analyzeScreenshots(request, false);
    expect(preview.images).toHaveLength(3);
    expect(preview.suggestions).toHaveLength(4);
    for (const suggestion of preview.suggestions) expect(suggestion.status).toBe("established");
    /** Предложенная общая палитра применяется только после выбора. */
    const palette = preview.suggestions.find(/** Ищет предложенный общий оттенок. */ (item) => item.text.includes("#"));
    expect(palette).toBeDefined();
    /** Ответ сохраняет происхождение и измерения только в локальных основаниях. */
    const { draft } = await analyzeScreenshots({ ...request, ...draftFields, selectedRuleIds: [palette!.id] }, true);
    expect(draft?.passport.rules).toEqual([
      { id: palette!.id, scope: "ui", text: palette!.text }, expect.objectContaining({ text: "Скруглить края.", scope: "ui" }),
    ]);
    expect(draft?.passport.briefs[0]).toMatchObject({ category: "ui", subject: "Часы", sourceEditAllowed: false });
    expect(validateAnalysisRecord(draft!.analysis, draft!.passport)).toEqual([]);
    expect(draft!.analysis.references[0]).toMatchObject({ origin: request.origin, usageTerms: request.usageTerms, externalAnalysisAllowed: false });
    expect(draft!.analysis.observations).toContainEqual(expect.objectContaining({ ruleId: palette!.id, status: "established" }));
    expect(JSON.stringify(draft)).not.toContain(source.toString("base64"));
    /** Оба варианта переносимого текста должны исключать исходные описания и локальные хэши. */
    const exported = JSON.stringify(draft!.passport) + createHandoff(draft!.passport, draft!.passport.briefs[0]!.id);
    for (const reference of draft!.analysis.references) {
      expect(exported).not.toContain(reference.sha256);
      expect(exported).not.toContain(reference.subject);
      expect(exported).not.toContain(reference.origin);
      expect(exported).not.toContain(reference.usageTerms);
    }
    request.references[1]!.subject = "  ПАНЕЛЬ    1 ";
    request.references[2]!.subject = "Панель 1";
    for (const item of (await analyzeScreenshots(request, false)).preview.suggestions) expect(item.status).toBe("hypothesis");
  },
);

it("не позволяет выбрать расхождение, отсутствующее предложение или подменить новый предмет",
  /** Контрастные предметы расходятся по яркости, сохраняя общую низкую насыщенность. */
  async () => {
    /** Чёрный и белый кадры с разными предметами. */
    const request = study(await png("#000000"), await png("#ffffff"));
    /** Сервер сам вычисляет доступные предложения. */
    const { preview } = await analyzeScreenshots(request, false);
    /** Единственный конфликт связан с яркостью, общих оттенков нет. */
    const conflict = preview.suggestions.find(/** Находит конкретное расхождение. */ (item) => item.status === "conflict");
    expect(conflict?.feature).toContain("Яркость");
    expect(preview.suggestions).toHaveLength(3);
    /** Общая насыщенность и контраст должны остаться доступными. */
    const valid = preview.suggestions.find(/** Выбирает подтверждённое предложение. */ (item) => item.status === "established");
    for (const selectedRuleIds of [[conflict!.id], ["unknown"], [valid!.id, valid!.id]]) {
      await expect(analyzeScreenshots({ ...request, ...draftFields, selectedRuleIds }, true)).rejects.toThrow();
    }
    await expect(analyzeScreenshots({ ...request, ...draftFields, subject: "панель  1" }, true)).rejects.toThrow();
    await expect(analyzeScreenshots({ ...request, ...draftFields, styleId: "../test" }, true)).rejects.toThrow();
  },
);

it("отказывает при неподтверждённом праве, неполных описаниях, дублях, пустом и слишком большом наборе",
  /** Максимум шесть уникальных изображений, подписи и разрешение обязательны. */
  async () => {
    /** Изображения различаются размером и содержат один видимый цвет. */
    const files = await Promise.all(Array.from({ length: 6 },
      /** Создаёт разные байты для проверки числа референсов. */
      (_, index) => png("#888888", index + 1),
    ));
    /** Согласованный набор максимальной длины принимается. */
    const request = study(...files);
    expect((await analyzeScreenshots(request, false)).preview.images).toHaveLength(6);
    for (const invalid of [
      { consent: false }, { consent: "true" }, { origin: " " }, { usageTerms: "" }, { category: "all" },
      { references: [] }, { references: [...request.references, request.references[0]] },
      { references: [{ ...request.references[0], subject: "  " }] },
      { references: [{ ...request.references[0], dataBase64: "???" }] },
    ]) {
      await expect(analyzeScreenshots({ ...request, ...invalid }, false)).rejects.toThrow();
    }
    await expect(analyzeScreenshots(study(files[0]!, files[0]!), false)).rejects.toThrow(/повтор|одинаков/iu);
  },
);

it("отклоняет повреждённые, неподдерживаемые, анимированные и полностью прозрачные файлы",
  /** Даже если первый кадр допустим, весь набор проверяется до подготовки черновика. */
  async () => {
    /** Статичный кадр, допустимый в одиночку. */
    const still = await png("#141414");
    /** Два синтетических кадра в одном контейнере WebP. */
    const animated = await sharp(Buffer.from([255, 0, 0, 0, 255, 0]), {
      raw: { width: 1, height: 2, channels: 3, pageHeight: 1 },
    }).webp({ lossless: true, delay: [100, 100] }).toBuffer();
    /** Блок управления анимацией PNG, который декодер первого кадра может проигнорировать. */
    const animationControl = Buffer.from("000000086163544c000000020000000000000000", "hex");
    animationControl.writeUInt32BE(crc32(animationControl.subarray(4, 16)), 16);
    /** Блок acTL следует после IHDR исходного PNG. */
    const apng = Buffer.concat([still.subarray(0, 33), animationControl, still.subarray(33)]);
    for (const invalid of [still.subarray(0, 32), await sharp(still).gif().toBuffer(), await png("#ffffff00"), animated, apng]) {
      await expect(analyzeScreenshots({ ...study(still, invalid), ...draftFields }, true)).rejects.toThrow();
    }
  },
);

it("включает граничные значения 8 МиБ на изображение и 20 МиБ на набор",
  /** Для точного размера файла добавляет неиспользуемое заполнение после PNG. */
  async () => {
    /** В двоичном мегабайте 1 048 576 байт. */
    const mib = 1024 * 1024;
    /** Проверяем длину исходных байтов, не длину строки base64. */
    const padded = async (color: string, bytes: number) => {
      /** Буфер заполнен нулевыми байтами после изображения. */
      const buffer = Buffer.alloc(bytes);
      (await png(color)).copy(buffer);
      return buffer;
    };
    /** Максимальный набор без повторяющихся байтов. */
    const files = [await padded("#777777", 8 * mib), await padded("#eeeeee", 8 * mib), await padded("#aaaaaa", 4 * mib)];
    expect((await analyzeScreenshots(study(...files), false)).preview.images).toHaveLength(3);
    await expect(analyzeScreenshots(study(await padded("#111111", 8 * mib + 1)), false)).rejects.toThrow("8 МиБ");
    await expect(analyzeScreenshots(study(files[0]!, files[1]!, await padded("#111111", 4 * mib + 1)), false)).rejects.toThrow("20 МиБ");
  },
);

it("принимает 24 миллиона пикселей и отклоняет больший кадр",
  /** Декодер должен ограничивать и сильно сжатые растры. */
  async () => {
    expect((await analyzeScreenshots(study(await png("#123456", 6000, 4000)), false)).preview.images[0]?.height).toBe(4000);
    await expect(analyzeScreenshots(study(await png("#123456", 6001, 4000)), false)).rejects.toThrow("24");
  },
);
