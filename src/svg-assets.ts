/** Ожидаемые ограничения принятого векторного изображения. */
export interface SvgExpectation {
  /** Ширина холста в логических единицах. */
  width: number;
  /** Высота холста в логических единицах. */
  height: number;
  /** Требуемый viewBox в формате «x y width height». */
  viewBox?: string;
  /** ID групп, которые обязаны быть в SVG. */
  requiredGroups?: string[];
  /** Единственная видимая группа из requiredGroups при открытии. */
  defaultVisibleGroup?: string;
}

/** Подробные технические сведения о прошедшем проверку SVG. */
export interface SvgMetrics {
  /** Фактическая ширина холста. */
  width: number;
  /** Фактическая высота холста. */
  height: number;
  /** Фактическое значение viewBox. */
  viewBox: string;
  /** Уникальные ID в документе в порядке появления. */
  ids: string[];
  /** ID именованных групп `g`. */
  groups: string[];
  /** Элементы, имеющие редактируемый fill или stroke. */
  editableElements: SvgEditableElement[];
}

/** Редактируемые свойства одного именованного элемента. */
export interface SvgEditableElement {
  /** ID элемента в SVG. */
  id: string;
  /** Наличие атрибута fill. */
  fill: boolean;
  /** Наличие атрибута stroke. */
  stroke: boolean;
}

/** Диапазон атрибута внутри исходного XML-текста. */
interface SvgAttributeRange {
  /** Начальная позиция значения без кавычек. */
  start: number;
  /** Конечная позиция значения без кавычек. */
  end: number;
  /** Значение атрибута после XML-декодирования. */
  value: string;
}

/** Элемент SVG, нужный для проверки и точечного изменения. */
interface SvgElementNode {
  /** Имя тега. */
  name: string;
  /** Значения проверенных атрибутов. */
  attributes: Map<string, SvgAttributeRange>;
  /** Начало открывающего тега. */
  start: number;
  /** Конец открывающего тега. */
  end: number;
  /** Является ли открывающий тег самозакрывающимся. */
  selfClosing: boolean;
  /** Видим ли элемент с учётом предков в исходном SVG. */
  effectivelyVisible: boolean;
  /** Может ли группа стать видимой изменением только собственного display. */
  toggleableByDisplayChange: boolean;
  /** Находится ли группа в отрисовываемом дереве SVG. */
  renderable: boolean;
  /** ID обязательных групп, внутри которых вложен этот элемент. */
  ancestorGroupIds: string[];
}

/** Результат разбора безопасного профиля SVG. */
interface ParsedSvg {
  /** Исходная UTF-8 строка. */
  source: string;
  /** Проверенные публичные метрики. */
  metrics: SvgMetrics;
  /** Узлы для ограниченного редактирования. */
  nodes: SvgElementNode[];
}

/** Изменение диапазона текста для временного векторного предпросмотра. */
interface SvgTextEdit {
  /** Начальная позиция заменяемого фрагмента. */
  start: number;
  /** Конечная позиция заменяемого фрагмента. */
  end: number;
  /** Новый фрагмент XML. */
  value: string;
}

/** Допустимые элементы минимального редактируемого SVG-профиля. */
const ALLOWED_ELEMENTS = new Set([
  "svg", "g", "path", "rect", "circle", "ellipse", "line", "polyline", "polygon",
  "defs", "linearGradient", "radialGradient", "stop", "title", "desc",
]);

/** Допустимые атрибуты SVG-профиля. */
const ALLOWED_ATTRIBUTES = new Set([
  "xmlns", "id", "width", "height", "viewBox", "x", "y", "x1", "y1", "x2", "y2",
  "cx", "cy", "r", "rx", "ry", "d", "points", "fill", "stroke", "stroke-width",
  "stroke-linecap", "stroke-linejoin", "fill-rule", "clip-rule", "opacity", "fill-opacity",
  "stroke-opacity", "transform", "gradientUnits", "gradientTransform", "offset", "stop-color",
  "stop-opacity", "display", "visibility", "role", "aria-label",
]);

/** Проверяет допустимый диапазон символов XML 1.0.
 * @param codePoint Кодовая точка Unicode.
 * @returns `true`, если символ разрешён в XML 1.0.
 */
function isXml10Character(codePoint: number): boolean {
  return codePoint === 0x9
    || codePoint === 0xa
    || codePoint === 0xd
    || (codePoint >= 0x20 && codePoint <= 0xd7ff)
    || (codePoint >= 0xe000 && codePoint <= 0xfffd)
    || (codePoint >= 0x10000 && codePoint <= 0x10ffff);
}

/** Отвергает символы, которые нельзя сериализовать как XML 1.0.
 * @param value Проверяемая строка XML.
 * @returns Ничего не возвращает для допустимой строки.
 * @throws Ошибка, если найдена недопустимая для XML 1.0 кодовая точка.
 */
function assertXml10Characters(value: string): void {
  if ([...value].some(
    /** Проверяет каждую кодовую точку строки. */
    (character) => !isXml10Character(character.codePointAt(0)!),
  )) {
    throw new Error("SVG содержит символ, запрещённый XML 1.0");
  }
}

/** Распознаёт четыре символа XML-разделителя S. */
function isXmlWhitespace(character: string): boolean {
  return character === " " || character === "\t" || character === "\r" || character === "\n";
}

/** Разбирает и проверяет XML-ссылки без пользовательских объявлений сущностей.
 * @param value Значение атрибута или текстовый узел.
 * @returns Значение после декодирования пяти встроенных XML-сущностей.
 * @throws Ошибка для неизвестной или некорректной сущности.
 */
const decodeXmlReferences = (value: string): string => {
  if (value.replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|apos|quot);/giu, "").includes("&")) {
    throw new Error("SVG содержит неизвестную или незавершённую XML-сущность");
  }
  const decoded = value.replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|apos|quot);/giu,
    /** Декодирует только встроенные сущности без внешнего разрешения. */
    (reference) => {
    if (reference === "&amp;") return "&";
    if (reference === "&lt;") return "<";
    if (reference === "&gt;") return ">";
    if (reference === "&apos;") return "'";
    if (reference === "&quot;") return '"';
    const body = reference.slice(1, -1);
    const codePoint = body.startsWith("#x") || body.startsWith("#X")
      ? Number.parseInt(body.slice(2), 16)
      : Number.parseInt(body.slice(1), 10);
    if (!Number.isInteger(codePoint) || codePoint <= 0 || codePoint > 0x10ffff || (codePoint >= 0xd800 && codePoint <= 0xdfff)) {
      throw new Error("SVG содержит недопустимую числовую XML-сущность");
    }
    return String.fromCodePoint(codePoint);
    },
  );
  assertXml10Characters(decoded);
  return decoded;
};

/** Находит конец инструкции или комментария с заданным завершающим маркером.
 * @param source Полный XML-текст.
 * @param start Позиция поиска.
 * @param closing Маркер конца секции.
 * @returns Позиция сразу после маркера.
 * @throws Ошибка, если маркер отсутствует.
 */
const findClosingMarker = (source: string, start: number, closing: string): number => {
  const index = source.indexOf(closing, start);
  if (index < 0) throw new Error("SVG содержит незавершённую XML-секцию");
  return index + closing.length;
};

/** Разбирает проверенный XML-поднабор и сохраняет позиции атрибутов.
 * @param bytes Исходные байты SVG.
 * @returns Разобранный XML и технические метрики.
 * @throws Ошибка при неверном XML или содержимом вне SVG-профиля.
 */
const parseSvg = (bytes: Buffer): ParsedSvg => {
  if (bytes.length === 0 || bytes.length > 2 * 1024 * 1024) throw new Error("Размер SVG должен быть от 1 байта до 2 МиБ");
  let source: string;
  try {
    source = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new Error("SVG должен быть закодирован в UTF-8");
  }
  if (source.charCodeAt(0) === 0xfeff) source = source.slice(1);
  assertXml10Characters(source);
  if (/<!\s*(?:DOCTYPE|ENTITY)\b/iu.test(source)) throw new Error("SVG не может содержать DOCTYPE или объявления XML-сущностей");
  const stack: string[] = [];
  const visibilityStack: boolean[] = [];
  const exposureStack: boolean[] = [];
  const renderabilityStack: boolean[] = [];
  const groupAncestorsStack: string[][] = [];
  const nodes: SvgElementNode[] = [];
  const ids = new Set<string>();
  const groups: string[] = [];
  const references = new Set<string>();
  const rootAttributes = new Map<string, string>();
  let cursor = 0;
  let rootCount = 0;
  let declarationSeen = false;
  /** Проверяет, находится ли парсер внутри текстового заголовка SVG. */
  const textElement = (): boolean => stack.at(-1) === "title" || stack.at(-1) === "desc";

  while (cursor < source.length) {
    const open = source.indexOf("<", cursor);
    const textEnd = open < 0 ? source.length : open;
    const text = source.slice(cursor, textEnd);
    const hasForbiddenTextTerminator = text.includes("]]>");
    if (hasForbiddenTextTerminator) throw new Error("SVG содержит запрещённую последовательность ]]> вне CDATA");
    if (stack.length === 0 && [...text].some(
      /** Отвергает любой не-XML-пробел вне корневого элемента. */
      (character) => !isXmlWhitespace(character),
    )) throw new Error("XML содержит текст вне корневого элемента");
    if (!textElement() && [...text].some(
      /** Отвергает текст, который не является структурным XML-пробелом. */
      (character) => !isXmlWhitespace(character),
    )) throw new Error("SVG содержит текст вне title или desc");
    decodeXmlReferences(text);
    if (open < 0) { cursor = source.length; break; }
    if (source.startsWith("<!--", open)) {
      const end = findClosingMarker(source, open + 4, "-->");
      if (source.slice(open + 4, end - 3).includes("--")) throw new Error("SVG содержит некорректный XML-комментарий");
      cursor = end;
      continue;
    }
    if (source.startsWith("<?", open)) {
      const end = findClosingMarker(source, open + 2, "?>");
      const instruction = source.slice(open, end);
      if (open !== 0 || declarationSeen || !/^<\?xml[ \t\r\n]+version=(['"])1\.0\1(?:[ \t\r\n]+encoding=(['"])(?:UTF-8|utf-8)\2)?(?:[ \t\r\n]+standalone=(['"])(?:yes|no)\3)?[ \t\r\n]*\?>$/u.test(instruction)) {
        throw new Error("SVG содержит неподдерживаемую XML-инструкцию");
      }
      declarationSeen = true;
      cursor = end;
      continue;
    }
    if (source.startsWith("<!", open)) throw new Error("SVG содержит запрещённое XML-объявление");
    if (source.startsWith("</", open)) {
      let end = open + 2;
      const nameStart = end;
      while (/[A-Za-z0-9._-]/u.test(source[end] ?? "")) end += 1;
      const name = source.slice(nameStart, end);
      while (isXmlWhitespace(source[end] ?? "")) end += 1;
      if (!name || source[end] !== ">" || stack.pop() !== name) throw new Error("SVG содержит неверную или несбалансированную закрывающую метку");
      visibilityStack.pop();
      exposureStack.pop();
      renderabilityStack.pop();
      groupAncestorsStack.pop();
      cursor = end + 1;
      continue;
    }

    let end = open + 1;
    const nameStart = end;
    while (/[A-Za-z0-9._-]/u.test(source[end] ?? "")) end += 1;
    const name = source.slice(nameStart, end);
    if (!/^[A-Za-z][A-Za-z0-9._-]*$/u.test(name) || !ALLOWED_ELEMENTS.has(name)) {
      throw new Error(`SVG содержит неподдерживаемый элемент ${name || "без имени"}`);
    }
    if (name.includes(".")) throw new Error("SVG содержит недопустимое имя элемента");
    const attributes = new Map<string, SvgAttributeRange>();
    let selfClosing = false;
    while (end < source.length) {
      const beforeWhitespace = end;
      while (isXmlWhitespace(source[end] ?? "")) end += 1;
      if (source.startsWith("/>", end)) { selfClosing = true; end += 2; break; }
      if (source[end] === ">") { end += 1; break; }
      if (beforeWhitespace === end) throw new Error("Атрибуты XML должны разделяться пробелом");
      const attributeStart = end;
      while (/[A-Za-z0-9._:-]/u.test(source[end] ?? "")) end += 1;
      const attributeName = source.slice(attributeStart, end);
      if (!/^[A-Za-z_][A-Za-z0-9._-]*$/u.test(attributeName) || !ALLOWED_ATTRIBUTES.has(attributeName)) {
        throw new Error(`SVG содержит неподдерживаемый атрибут ${attributeName || "без имени"}`);
      }
      if (attributes.has(attributeName)) throw new Error(`Атрибут ${attributeName} повторяется в SVG`);
      while (isXmlWhitespace(source[end] ?? "")) end += 1;
      if (source[end] !== "=") throw new Error(`Атрибут ${attributeName} должен иметь значение`);
      end += 1;
      while (isXmlWhitespace(source[end] ?? "")) end += 1;
      const quote = source[end];
      if (quote !== "'" && quote !== '"') throw new Error(`Значение ${attributeName} должно быть заключено в кавычки`);
      end += 1;
      const valueStart = end;
      while (end < source.length && source[end] !== quote) {
        if (source[end] === "<") throw new Error(`Атрибут ${attributeName} содержит запрещённый символ`);
        end += 1;
      }
      if (end >= source.length) throw new Error(`Атрибут ${attributeName} не закрыт`);
      const rawValue = source.slice(valueStart, end);
      const value = decodeXmlReferences(rawValue);
      if (attributeName === "xmlns" && value !== "http://www.w3.org/2000/svg") throw new Error("SVG использует неподдерживаемое пространство имён");
      if (attributeName.startsWith("on") || (attributeName !== "xmlns" && /(?:javascript:|https?:|data:|file:|url\(\s*['"]?(?!#))/iu.test(value))) {
        throw new Error(`Атрибут ${attributeName} содержит активное или внешнее содержимое`);
      }
      const reference = value.match(/^url\(#([\w.-]+)\)$/u);
      if (value.includes("url(") && !reference) throw new Error("SVG содержит внешнюю или неверную ссылку на ресурс");
      if (reference?.[1]) references.add(reference[1]);
      if (attributeName === "id") {
        if (!/^[\w.-]{1,120}$/u.test(value)) throw new Error("SVG содержит недопустимый ID");
        if (ids.has(value)) throw new Error(`ID ${value} повторяется в SVG`);
        ids.add(value);
      }
      attributes.set(attributeName, { start: valueStart, end, value });
      end += 1;
    }
    if (end > source.length || source[end - 1] !== ">") throw new Error("SVG содержит незакрытый открывающий тег");
    if (stack.length === 0) {
      rootCount += 1;
      if (name !== "svg") throw new Error("Корневым элементом SVG должен быть svg");
      for (const [key, value] of attributes) rootAttributes.set(key, value.value);
    }
    if (name === "g") {
      const groupId = attributes.get("id")?.value;
      if (groupId) groups.push(groupId);
    }
    const displayValue = attributes.get("display")?.value.trim().toLowerCase();
    const visibilityValue = attributes.get("visibility")?.value.trim().toLowerCase();
    const opacityValue = attributes.get("opacity")?.value.trim().toLowerCase();
    const opacityNumber = opacityValue?.endsWith("%")
      ? Number(opacityValue.slice(0, -1)) / 100
      : Number(opacityValue);
    if (opacityValue !== undefined && (!Number.isFinite(opacityNumber) || opacityNumber < 0 || opacityNumber > 1)) {
      throw new Error("Атрибут opacity должен быть числом от 0 до 1 или долей процента от 0% до 100%");
    }
    const ownVisibility = displayValue !== "none"
      && !["hidden", "collapse"].includes(visibilityValue ?? "visible")
      && opacityNumber !== 0;
    const effectivelyVisible = (visibilityStack.at(-1) ?? true) && ownVisibility;
    const ownVisibilityCanBeShown = !["hidden", "collapse"].includes(visibilityValue ?? "visible") && opacityNumber !== 0;
    const renderable = (renderabilityStack.at(-1) ?? true) && (name === "svg" || name === "g");
    const toggleableByDisplayChange = (exposureStack.at(-1) ?? true) && ownVisibilityCanBeShown && renderable;
    const ancestorGroupIds = groupAncestorsStack.at(-1) ?? [];
    const groupId = name === "g" ? attributes.get("id")?.value : undefined;
    nodes.push({ name, attributes, start: open, end, selfClosing, effectivelyVisible: effectivelyVisible && renderable, toggleableByDisplayChange, renderable, ancestorGroupIds });
    if (!selfClosing) {
      stack.push(name);
      visibilityStack.push(effectivelyVisible);
      exposureStack.push((exposureStack.at(-1) ?? true) && ownVisibility);
      renderabilityStack.push(renderable);
      groupAncestorsStack.push(groupId ? [...ancestorGroupIds, groupId] : ancestorGroupIds);
    }
    cursor = end;
  }
  if (rootCount !== 1 || stack.length !== 0) throw new Error("SVG содержит незавершённый или лишний корневой элемент");
  if (rootAttributes.get("xmlns") !== "http://www.w3.org/2000/svg") throw new Error("Корневой SVG должен объявлять пространство имён SVG");
  for (const reference of references) if (!ids.has(reference)) throw new Error(`Внутренняя SVG-ссылка #${reference} не найдена`);
  const width = parseCanvasDimension(rootAttributes.get("width"), "ширина");
  const height = parseCanvasDimension(rootAttributes.get("height"), "высота");
  const viewBox = rootAttributes.get("viewBox");
  if (!viewBox) throw new Error("SVG должен задавать viewBox");
  const editableElements = nodes.flatMap(
    /** Выбирает именованные элементы с доступным цветовым атрибутом. */
    (node) => {
      const id = node.attributes.get("id")?.value;
      const fill = node.attributes.has("fill");
      const stroke = node.attributes.has("stroke");
      return id && (fill || stroke) ? [{ id, fill, stroke }] : [];
    },
  );
  return {
    source,
    nodes,
    metrics: { width, height, viewBox, ids: [...ids], groups, editableElements },
  };
};

/** Разбирает ширину или высоту SVG и принимает только пиксельные значения.
 * @param value Атрибут ширины/высоты.
 * @param label Название измерения для диагностики.
 * @returns Положительное целое число.
 * @throws Ошибка для отсутствующего или неподдерживаемого измерения.
 */
const parseCanvasDimension = (value: string | undefined, label: string): number => {
  const match = value?.match(/^(\d+)(?:px)?$/u);
  const dimension = match?.[1] ? Number(match[1]) : Number.NaN;
  if (!Number.isSafeInteger(dimension) || dimension <= 0) throw new Error(`SVG должен задавать целую ${label} в пикселях`);
  return dimension;
};

/** Проверяет SVG по профилю и возвращает безопасные метрики.
 * @param bytes Исходные байты SVG.
 * @param expected Ожидаемый векторный профиль.
 * @returns Фактические метрики валидированного SVG.
 * @throws Ошибка для несоответствия формата, размера, ID или групп.
 */
export const inspectSvg = (bytes: Buffer, expected: SvgExpectation): SvgMetrics => {
  const parsed = parseSvg(bytes);
  const expectedViewBox = expected.viewBox ?? `0 0 ${expected.width} ${expected.height}`;
  const normalizedViewBox = parsed.metrics.viewBox.trim().split(/[\s,]+/u).map(Number);
  const targetViewBox = expectedViewBox.trim().split(/[\s,]+/u).map(Number);
  if (parsed.metrics.width !== expected.width || parsed.metrics.height !== expected.height) throw new Error("Размер холста SVG не совпадает с брифом");
  if (normalizedViewBox.length !== 4 || normalizedViewBox.some(
    /** Сравнивает каждую координату viewBox с профилем. */
    (value, index) => value !== targetViewBox[index],
  )) {
    throw new Error("viewBox SVG не совпадает с брифом");
  }
  const expectedGroups = expected.requiredGroups ?? [];
  for (const group of expectedGroups) if (!parsed.metrics.groups.includes(group)) throw new Error(`В SVG отсутствует обязательная группа ${group}`);
  if (expected.defaultVisibleGroup) {
    if (!expectedGroups.includes(expected.defaultVisibleGroup)) throw new Error("Начальная видимая группа должна входить в список обязательных групп");
    for (const node of parsed.nodes.filter(
      /** Оставляет только обязательные именованные группы. */
      (item) => item.name === "g" && expectedGroups.includes(item.attributes.get("id")?.value ?? ""),
    )) {
      const id = node.attributes.get("id")?.value;
      if (!node.toggleableByDisplayChange) throw new Error(`Обязательная группа ${id} должна переключаться без скрывающего предка, visibility или opacity`);
      if (node.ancestorGroupIds.some(
        /** Проверяет вложенность в другую обязательную группу. */
        (ancestorId) => expectedGroups.includes(ancestorId),
      )) {
        throw new Error("Обязательные переключаемые группы не должны быть вложены друг в друга");
      }
      if (node.effectivelyVisible !== (id === expected.defaultVisibleGroup)) throw new Error(`При открытии должна быть видна только группа ${expected.defaultVisibleGroup}`);
    }
  }
  return parsed.metrics;
};

/** Перекрашивает только один ID и только существующий fill/stroke.
 * @param bytes Исходный SVG.
 * @param expected Профиль, с которым проверяется результат.
 * @param elementId ID редактируемой детали.
 * @param attribute Имя меняемого свойства.
 * @param color Новый цвет формата `#RRGGBB`.
 * @returns Валидные байты производного SVG.
 * @throws Ошибка для отсутствующего ID/атрибута или неверного цвета.
 */
export const recolorSvgElement = (
  bytes: Buffer,
  expected: SvgExpectation,
  elementId: string,
  attribute: "fill" | "stroke",
  color: string,
): Buffer => {
  if (!/^#[0-9a-f]{6}$/iu.test(color)) throw new Error("Цвет должен иметь формат #RRGGBB");
  const parsed = parseSvg(bytes);
  const node = parsed.nodes.find(
    /** Находит SVG-элемент по точному ID. */
    (item) => item.attributes.get("id")?.value === elementId,
  );
  const range = node?.attributes.get(attribute);
  if (!node || !range) throw new Error(`Для элемента ${elementId} не найден атрибут ${attribute}`);
  const recolored = Buffer.from(`${parsed.source.slice(0, range.start)}${color.toLowerCase()}${parsed.source.slice(range.end)}`, "utf8");
  inspectSvg(recolored, expected);
  return recolored;
};

/** Создаёт временный SVG-предпросмотр с одной видимой именованной группой.
 * @param bytes Исходный SVG.
 * @param expected Профиль SVG.
 * @param visibleGroup ID группы, которую нужно показать.
 * @returns Временные байты предпросмотра; исходный файл не изменяется.
 * @throws Ошибка, если группа не объявлена в профиле.
 */
export const renderSvgGroup = (bytes: Buffer, expected: SvgExpectation, visibleGroup: string): Buffer => {
  inspectSvg(bytes, expected);
  const parsed = parseSvg(bytes);
  const requiredGroups = expected.requiredGroups ?? [];
  if (!requiredGroups.includes(visibleGroup)) throw new Error("Выбранная группа не объявлена в профиле SVG");
  const edits: SvgTextEdit[] = [];
  for (const node of parsed.nodes.filter(
    /** Оставляет только обязательные именованные группы. */
    (item) => item.name === "g" && requiredGroups.includes(item.attributes.get("id")?.value ?? ""),
  )) {
    const id = node.attributes.get("id")?.value;
    const display = node.attributes.get("display");
    const value = id === visibleGroup ? "inline" : "none";
    if (display) edits.push({ start: display.start, end: display.end, value });
    else {
      const insertAt = node.selfClosing ? node.end - 2 : node.end - 1;
      edits.push({ start: insertAt, end: insertAt, value: ` display="${value}"` });
    }
  }
  let output = parsed.source;
  for (const edit of edits.sort(
    /** Применяет изменения справа налево, сохраняя исходные позиции XML. */
    (a, b) => b.start - a.start,
  )) output = `${output.slice(0, edit.start)}${edit.value}${output.slice(edit.end)}`;
  const result = Buffer.from(output, "utf8");
  inspectSvg(result, { ...expected, defaultVisibleGroup: visibleGroup });
  return result;
};
