import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { afterEach, describe, expect, it, vi } from "vitest";
import { JSDOM } from "jsdom";
import modelSample from "../examples/matte-enamel/static-3d/passport.json" with { type: "json" };
import { startEditorServer } from "../src/editor-service.js";
import { canonicalJson, sha256 } from "../src/execution.js";

/** Изолированные каталоги, удаляемые после каждого сценария. */
const temporaryDirectories: string[] = [];

/** Удаляет тестовые базы и экспортированные файлы. */
afterEach(/** Выполняет действие текущего тестового сценария. */ async () => {
  await Promise.all(temporaryDirectories.splice(0).map(
    /** Удаляет одну временную папку со всем её содержимым. */
    (directory) => rm(directory, { recursive: true, force: true }),
  ));
});

/** Запускает локальный сервер, выдаёт токен и клиент только для loopback. */
async function createHarness() {
  /** Отдельная база для одного запуска теста. */
  const dataDirectory = await mkdtemp(join(tmpdir(), "ebb-briefs-test-"));
  temporaryDirectories.push(dataDirectory);
  /** Редактор привязан только к локальному случайному порту. */
  const server = await startEditorServer({ dataDirectory, port: 0 });
  /** Источник, соответствующий фактическому порту. */
  const origin = `http://127.0.0.1:${server.port}`;
  /** HTML содержит одноразовый токен текущей сессии. */
  const html = await (await fetch(origin)).text();
  /** Токен позволяет тестировать те же защищённые маршруты, что UI. */
  const token = html.match(/const token = "([a-f0-9]+)"/u)?.[1];
  if (!token) throw new Error("Сервер не выдал токен локальной сессии");
  /** Выполняет HTTP запрос к локальному серверу, не обращаясь к внешним сервисам. */
  const call = (path: string, method = "GET", body?: string) => fetch(`${origin}${path}`, {
    method,
    headers: { origin, "x-ebb-token": token, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    ...(body === undefined ? {} : { body }),
  });
  return { server, origin, html, call, dataDirectory };
}

/** Открывает только доверенную страницу проекта с запросами к одному локальному серверу. */
function createTestWindow(origin: string, html: string) {
  /** DOM исполняет сформированную проектом разметку без внешних скриптов. */
  const dom = new JSDOM(html, { url: origin, runScripts: "dangerously",
    /** Настраивает окружение страницы до запуска её скрипта. */
    beforeParse(window) {
    window.structuredClone = globalThis.structuredClone;
    /** Прокси запрещает любые обращения за пределы тестового loopback сервера. */
    window.fetch = (/** Выполняет действие текущего тестового сценария. */ async (input: unknown, init?: RequestInit) => {
      /** Фактический URL локального запроса. */
      const url = new URL(String(input), origin);
      if (url.origin !== origin) throw new Error("Внешняя сеть запрещена в тесте");
      return await fetch(url, { ...init, headers: { ...init?.headers, origin } });
    }) as typeof window.fetch;
  } });
  return dom.window;
}

/** Находит актуальные поля и кнопки заново после каждой отрисовки страницы. */
function editorControls(window: ReturnType<typeof createTestWindow>) {
  /** Возвращает обязательное поле паспорта или настройки задания. */
  const field = (selector: string) => {
    /** Поле текущей редакции. */
    const element = window.document.querySelector<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(selector);
    if (!element) throw new Error(`Поле не найдено: ${selector}`);
    return element;
  };
  /** Возвращает кнопку для проверки её доступности и нажатия. */
  const button = (selector: string) => {
    /** Кнопка в текущем дереве страницы. */
    const element = window.document.querySelector<HTMLButtonElement>(selector);
    if (!element) throw new Error(`Кнопка не найдена: ${selector}`);
    return element;
  };
  /** Воспроизводит ввод или выбор пункта с уведомлением обработчиков формы. */
  const edit = (selector: string, value: string) => {
    /** Элемент, получающий новое значение и события браузера. */
    const element = field(selector);
    element.value = value;
    element.dispatchEvent(new window.Event("input", { bubbles: true }));
    element.dispatchEvent(new window.Event("change", { bubbles: true }));
  };
  /** Нажимает кнопку через штатный DOM-обработчик. */
  const click = (selector: string) => button(selector).click();
  /** Проверяет действия, для которых форма должна совпадать с сохранённой редакцией. */
  const expectBlocked = () => {
    for (const id of ["#approve", "#exportJson", "#exportMarkdown", "#createJob"]) {
      expect(button(id).disabled, id).toBe(true);
    }
  };
  return { field, button, edit, click, expectBlocked };
}

/** Проверяет импорт и редактирование брифов через публичные точки входа редактора. */
describe("брифы и импорт паспорта",
  /** Содержит независимые локальные сценарии без внешних API. */
  () => {
  it("сравнивает референсы локально и создаёт черновик только с выбранным и авторским правилами", /** Проходит оба шага мастера через настоящий локальный HTTP. */ async () => {
    /** Исходное окно и независимый клиент для проверки библиотеки. */
    const { server, origin, html, call } = await createHarness();
    /** Внешние обращения из тестового окна запрещены. */
    const window = createTestWindow(origin, html);
    /** Поля мастера и основного редактора. */
    const { field, click, edit, button } = editorControls(window);
    /** jsdom отражает атрибут open, но не реализует открытие модального диалога. */
    const dialog = window.document.querySelector<HTMLDialogElement>("#studyDialog")!;
    dialog.showModal = /** Воспроизводит открытие поверх формы. */ () => { dialog.open = true; };
    dialog.close = /** Воспроизводит закрытие диалога. */ () => { dialog.open = false; };
    /** Проверяет освобождение временных ссылок, которых нет в jsdom. */
    const revoke = vi.fn();
    Object.assign(window.URL, { createObjectURL: vi.fn().mockReturnValueOnce("blob:first").mockReturnValueOnce("blob:second"), revokeObjectURL: revoke });
    /** Пользователь сначала отказывается терять ввод в обоих окнах. */
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    try {
      click("#welcomeStudy");
      edit("#studyOrigin", "Свой пример");
      expect(window.dispatchEvent(new window.Event("beforeunload", { cancelable: true }))).toBe(false);
      click("#closeStudy");
      expect(dialog.open).toBe(true);
      expect(field("#studyOrigin").value).toBe("Свой пример");
      confirm.mockReturnValueOnce(true);
      click("#closeStudy");
      expect(dialog.open).toBe(false);
      field("#newStyleId").value = "first-style";
      click("#createStyle");
      await vi.waitFor(/** Ждёт открытия первого стиля. */ () => expect(button("#approve").disabled).toBe(false));
      expect(window.document.querySelector("#rules")?.textContent).toContain("Опишите приёмы");
      click("#addRule");
      expect(window.document.querySelector("#rules")?.textContent).not.toContain("Опишите приёмы");
      click("#rules [data-remove]");
      expect(window.document.querySelector("#rules")?.textContent).toContain("Опишите приёмы");
      expect(button(".steps [aria-current]").dataset.go).toBe("rulesPanel");
      click(".steps [data-go=briefPanel]");
      edit("[data-brief-subject]", "Несохранённый объект");
      click(".steps [data-go=reviewPanel]");
      expect(window.document.querySelectorAll("[data-stage]:not([hidden])")).toHaveLength(1);
      expect(window.document.activeElement?.id).toBe("reviewPanel");
      expect(window.document.querySelector("#recap")?.textContent).toContain("Несохранённый объект");
      expect(button("#approve").disabled).toBe(true);
      click("#recap [data-go=briefPanel]");
      expect(field("[data-brief-subject]").value).toBe("Несохранённый объект");
      click("#libraryStudy");
      expect(field("#studyOrigin").value).toBe("");
      /** Два синтетических файла близких оттенков без обращения к диску. */
      const picture = async (background: string) => {
        /** PNG с собственной контрольной суммой и одинаковым размером. */
        const bytes = await sharp({ create: { width: 8, height: 6, channels: 3, background } }).png().toBuffer();
        return new window.File([new window.Uint8Array(bytes)], "private-shot.png", { type: "image/png" });
      };
      /** Список пользовательского выбора заменяет системное окно открытия файлов. */
      const input = field("#studyFiles");
      Object.defineProperty(input, "files", { value: [await picture("#ac6020"), await picture("#ac6021")] });
      input.dispatchEvent(new window.Event("change", { bubbles: true }));
      expect(dialog.querySelectorAll("#studyPreviews img")).toHaveLength(2);
      edit("#studyPreviews .picture:first-child [data-subject]", "Кувшин");
      edit("#studyPreviews .picture:last-child [data-subject]", "Чаша");
      edit("#studyOrigin", "Учебная сцена");
      edit("#studyTerms", "Только локальный анализ");
      edit("#studyCategory", "ui");
      /** Запросы мастера не должны выдавать имена файлов или начинать анализ до согласия. */
      const requests = vi.spyOn(window, "fetch");
      click("#studyNext");
      expect(requests).not.toHaveBeenCalled();
      click("#studyConsent");
      click("#studyNext");
      await vi.waitFor(/** Для каждого кадра есть три измерения. */ () => expect(dialog.querySelectorAll("#studyMetrics meter")).toHaveLength(6));
      expect(dialog.querySelectorAll("#studyMetrics .colors")).toHaveLength(2);
      click("#studyBack");
      expect(field("[data-subject]").value).toBe("Кувшин");
      expect(dialog.querySelectorAll("[data-choice]")).toHaveLength(0);
      click("#studyNext");
      await vi.waitFor(/** Выбор ограничен подмножеством предложений повторного разбора. */ () => expect(dialog.querySelectorAll("[data-choice]").length).toBeGreaterThan(1));
      /** Вторая подсказка выбрана явно, первая не должна попасть в паспорт. */
      const choice = dialog.querySelectorAll<HTMLInputElement>("[data-choice]")[1]!;
      choice.click();
      edit("#studyRules", "Оставить узкий блик.");
      edit("#studyName", "Медные значки");
      edit("#studyId", "copper");
      edit("#studyTarget", "Кнопка карты");
      confirm.mockClear();
      click("#studyNext");
      expect(confirm).toHaveBeenCalledOnce();
      expect(dialog.open).toBe(true);
      expect(field("[data-brief-subject]").value).toBe("Несохранённый объект");
      expect(field("#studyRules").value).toBe("Оставить узкий блик.");
      expect((await (await call("/api/library")).json()).styles).toHaveLength(1);
      confirm.mockReturnValueOnce(true);
      click("#studyNext");
      await vi.waitFor(/** Открывается созданный черновик с новым брифом. */ () => expect(field("[data-brief-subject]").value).toBe("Кнопка карты"));
      expect(dialog.open).toBe(false);
      expect(revoke).toHaveBeenCalledWith("blob:first");
      expect(revoke).toHaveBeenCalledWith("blob:second");
      expect(JSON.stringify(requests.mock.calls)).not.toContain("private-shot.png");
      expect(button('[data-style="copper"]').getAttribute("aria-current")).toBe("true");
      expect(window.document.querySelectorAll("[data-rule-text]")).toHaveLength(2);
      /** Добавление строки не должно удалять основания, использующие цвет подсказки. */
      const firstEvidence = window.document.querySelector<HTMLDetailsElement>("#rules .rule details")!;
      /** Сохраняем статус и ссылки на оба изображения для сравнения после удаления строки. */
      const beforeAdding = firstEvidence.textContent!;
      expect(beforeAdding).toContain("Повторяется");
      expect(beforeAdding.match(/ref-[a-f0-9]{64}/gu)).toHaveLength(2);
      firstEvidence.open = true;
      click("#addRule");
      click("#rules .rule:last-child [data-remove]");
      expect(firstEvidence.isConnected).toBe(true);
      expect(firstEvidence.open).toBe(true);
      expect(firstEvidence.textContent).toBe(beforeAdding);
      expect(button("#approve").disabled).toBe(false);
      expect((await (await call("/api/styles/copper")).json()).revisions).toMatchObject([{
        status: "draft", passport: {
          rules: [{ id: choice.value, scope: "ui" }, { text: "Оставить узкий блик.", scope: "ui" }],
          briefs: [{ subject: "Кнопка карты", category: "ui" }],
        },
      }]);
    } finally { window.close(); await server.close(); }
  });

  it("защищает изменённый паспорт и сохраняет ввод при обновлении истории", /** Проверяет доступность действий на черновике и утверждённой редакции. */ async () => {
    /** Изолированный редактор и независимый HTTP-клиент для создания записи истории. */
    const { server, origin, html, call } = await createHarness();
    /** Окно редактора без внешней сети. */
    const window = createTestWindow(origin, html);
    /** Действия пользователя и доступ к отрисованным полям. */
    const { field, button, edit, click, expectBlocked } = editorControls(window);
    /** Браузер запрашивает подтверждение ухода при отмене события страницей. */
    const warnsOnLeave = () => !window.dispatchEvent(new window.Event("beforeunload", { cancelable: true }));
    try {
      field("#newStyleId").value = "dirty";
      click("#createStyle");
      await vi.waitFor(/** Ждёт загрузки созданного черновика. */ () => expect(button("#approve").disabled).toBe(false));
      expect(button("#createJob").disabled).toBe(true);
      expect(warnsOnLeave()).toBe(false);
      /** Объект первого брифа до ручного редактирования. */
      const original = field("[data-brief-subject]").value;
      edit("[data-brief-subject]", "Текст до сохранения");
      expectBlocked();
      expect(warnsOnLeave()).toBe(true);
      edit("[data-brief-subject]", original);
      expect(warnsOnLeave()).toBe(false);
      expect(button("#approve").disabled).toBe(false);
      expect(button("#exportJson").disabled).toBe(false);
      expect(button("#exportMarkdown").disabled).toBe(false);

      /** Программная замена текста не отправляет браузерное событие ввода. */
      const requests = vi.spyOn(window, "fetch");
      field("[data-brief-subject]").value = "Правка без события";
      click("#approve");
      expect(requests).not.toHaveBeenCalled();
      expect(field("[data-brief-subject]").value).toBe("Правка без события");
      requests.mockRestore();
      edit("[data-brief-subject]", original);
      click("#addRule");
      expectBlocked();
      click("[data-remove]");
      expect(button("#approve").disabled).toBe(false);
      click("#addRule");
      edit("[data-rule-text]", "Свет сверху");
      edit("[data-brief-subject]", "Новый предмет");
      click("#save");
      await vi.waitFor(/** Повторно открытая форма соответствует сохранённому тексту. */ () => expect(button("#approve").disabled).toBe(false));
      expect(field("[data-brief-subject]").value).toBe("Новый предмет");
      expect(button("#exportJson").disabled).toBe(false);
      expect(button("#exportMarkdown").disabled).toBe(false);
      expect(button("#createJob").disabled).toBe(true);
      click("#approve");
      await vi.waitFor(/** Утверждение открывает создание задания. */ () => expect(button("#createJob").disabled).toBe(false));
      click("[data-brief-source-edit]");
      expectBlocked();
      click("[data-brief-source-edit]");
      expect(button("#createJob").disabled).toBe(false);
      click("[data-remove]");
      expectBlocked();

      /** Вторая сессия создаёт задание по сохранённому брифу, пока первая редактирует форму. */
      const job = await call("/api/styles/dirty/jobs", "POST", JSON.stringify({ revision: 1, briefId: field("#jobBrief").value, mode: "agent" }));
      expect(job.status).toBe(201);
      /** ID доказывает обновление истории с сервера. */
      const { attempt } = await job.json();
      click("#refreshHistory");
      await vi.waitFor(/** Ждёт появления попытки из другой сессии. */ () => expect(window.document.querySelector("#details")?.textContent).toContain(attempt.attemptId));
      expect(window.document.querySelector("[data-rule-text]")).toBeNull();
      expectBlocked();
    } finally { window.close(); await server.close(); }
  });

  it("сохраняет активный стиль при отмене перехода, ошибке загрузки и повторном нажатии", /** Имитирует отказ пользователя и один неудачный запрос. */ async () => {
    /** Сервер с двумя стилями для перехода по библиотеке. */
    const { server, origin, html, call } = await createHarness();
    for (const styleId of ["first", "second"]) {
      expect((await call("/api/styles", "POST", JSON.stringify({ styleId, category: "ui", subject: styleId }))).status).toBe(201);
    }
    /** Окно открывается после заполнения библиотеки. */
    const window = createTestWindow(origin, html);
    /** Доступ к кнопкам стилей и вводу текущего брифа. */
    const { button, click, edit, field, expectBlocked } = editorControls(window);
    try {
      await vi.waitFor(/** Для библиотеки доступны нативные кнопки с клавиатурным управлением. */ () => expect(button('[data-style="first"]').tagName).toBe("BUTTON"));
      click('[data-style="first"]');
      await vi.waitFor(/** Ждёт выбора первой карточки. */ () => expect(button('[data-style="first"]').getAttribute("aria-current")).toBe("true"));
      edit("[data-brief-subject]", "Оставить в форме");
      /** Сначала пользователь отменяет переход, затем разрешает повторную попытку. */
      const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValue(true);
      /** Единственный отказ воспроизводит недоступность второго стиля. */
      const requests = vi.spyOn(window, "fetch").mockResolvedValueOnce(Response.json({ error: "Ошибка загрузки second" }, { status: 404 }));
      click('[data-style="second"]');
      expect(confirm).toHaveBeenCalledOnce();
      expect(requests).not.toHaveBeenCalled();
      expect(field("[data-brief-subject]").value).toBe("Оставить в форме");
      click('[data-style="second"]');
      click('[data-style="second"]');
      await vi.waitFor(/** Интерфейс сообщает об ошибке, не выбрасывая введённый текст. */ () => expect(window.document.querySelector("#message")?.textContent).toContain("Ошибка загрузки second"));
      expect(requests).toHaveBeenCalledOnce();
      expect(button('[data-style="first"]').getAttribute("aria-current")).toBe("true");
      expect(field("[data-brief-subject]").value).toBe("Оставить в форме");
      expectBlocked();
      click('[data-style="second"]');
      await vi.waitFor(/** Следующий переход после завершения запроса работает. */ () => expect(field("[data-brief-subject]").value).toBe("second"));
      expect(button('[data-style="second"]').getAttribute("aria-current")).toBe("true");
      expect(button('[data-style="first"]').getAttribute("aria-current")).not.toBe("true");
    } finally { window.close(); await server.close(); }
  });

  it("сопоставляет правила и брифы по ID и показывает поля только выбранного формата", /** Готовит историю через HTTP и сравнивает сохранённые снимки в DOM. */ async () => {
    /** Сервер с базой для четырёх редакций одного паспорта. */
    const { server, origin, html, call } = await createHarness();
    /** Бриф с переменной шириной для проверки изменения только профиля. */
    const brief = (id: string, subject: string, width = 321) => ({
      id, subject, category: "ui", profile: { format: "PNG", width, height: 128, background: "transparent" },
    });
    /** Базовая редакция с изменяемыми и удаляемыми записями. */
    const first = {
      styleId: "compare", schemaVersion: "0.1-draft", revision: 1,
      rules: [{ id: "lighting", scope: "all", text: "Свет снизу" }, { id: "old-rule", scope: "ui", text: "Тень" }],
      briefs: [brief("shape", "Круг"), brief("old-brief", "Квадрат")],
    };
    /** Текст, похожий на разметку, должен остаться видимым текстом. */
    const literal = "<em>Свет сверху</em>";
    /** Состав и порядок элементов меняются одновременно. */
    const second = {
      ...first, revision: 2,
      rules: [{ id: "new-rule", scope: "all", text: "Блик" }, { id: "lighting", scope: "all", text: literal }],
      briefs: [brief("new-brief", "Треугольник"), brief("shape", "Овал")],
    };
    /** Изменение одной ширины не затрагивает правил и второго объекта. */
    const third = { ...second, revision: 3, briefs: [brief("new-brief", "Треугольник"), brief("shape", "Овал", 654)] };
    /** Записывает очередной черновик поверх утверждённого снимка. */
    const advance = async (base: typeof first, next: typeof first) => {
      /** Полученная при утверждении версия предотвращает устаревшую запись. */
      const approval = await call("/api/styles/compare/approve", "POST", JSON.stringify({ revision: base.revision, baseVersion: 1 }));
      expect(approval.status).toBe(200);
      /** Сохраняет новую версию через тот же маршрут, который использует редактор. */
      const saved = await call("/api/styles/compare", "PUT", JSON.stringify({
        baseRevision: base.revision, baseVersion: (await approval.json()).revision.version, basePassport: base, passport: next,
      }));
      expect(await saved.json()).toMatchObject({ kind: "saved", revision: { revision: next.revision } });
    };
    expect((await call("/api/styles/import", "POST", JSON.stringify(first))).status).toBe(201);
    await advance(first, second);
    await advance(second, third);
    await advance(third, { ...third, revision: 4 });
    /** Открывает текущую редакцию с тем же содержимым, что у третьей. */
    const window = createTestWindow(origin, html);
    /** Кнопки библиотеки и поля профиля и сравнения. */
    const { button, click, field, edit } = editorControls(window);
    try {
      await vi.waitFor(/** Ждёт загрузки библиотеки. */ () => expect(button('[data-style="compare"]')).toBeDefined());
      click('[data-style="compare"]');
      await vi.waitFor(/** Ждёт отображения формы. */ () => expect(field("#compareRevision")).toBeDefined());
      /** Текст результата сравнения для выбранного снимка. */
      const comparison = () => window.document.querySelector("#comparison")?.textContent?.trim();
      edit("#compareRevision", "1");
      await vi.waitFor(/** Ждёт вывода отличий первого снимка. */ () => expect(comparison()).toContain("old-rule"));
      for (const value of ["lighting", "Свет снизу", literal, "old-rule", "new-rule", "shape", "Круг", "Овал", "old-brief", "new-brief"]) {
        expect(comparison()).toContain(value);
      }
      expect(window.document.querySelector("#comparison em")).toBeNull();
      edit("#compareRevision", "2");
      await vi.waitFor(/** Проверяет обновление списка после выбора другой редакции. */ () => expect(comparison()).not.toContain("old-rule"));
      expect(comparison()).toContain("shape");
      expect(comparison()).toContain("321");
      expect(comparison()).toContain("654");
      expect(comparison()).not.toContain("lighting");
      expect(comparison()).not.toContain("new-brief");
      edit("#compareRevision", "3");
      await vi.waitFor(/** При одинаковых снимках исчезает прежнее сравнение профилей. */ () => expect(comparison()).not.toContain("shape"));
      expect(comparison()).toBeTruthy();
      /** Переключение формата влияет на видимость полей только своего брифа. */
      const svgHidden = () => window.document.querySelector<HTMLElement>("[data-svg-fields]")?.hidden;
      expect(svgHidden()).toBe(true);
      edit("[data-brief-format]", "SVG");
      expect(svgHidden()).toBe(false);
      edit("[data-brief-format]", "WebP");
      expect(svgHidden()).toBe(true);
    } finally { window.close(); await server.close(); }
  });

  it("выдаёт точный манифест агента и принимает PNG через историю после исправления файла", /** Проходит обмен через DOM и локальную очередь без внешних вызовов. */ async () => {
    /** Сервер с утверждённой редакцией и ожидающим заданием агента. */
    const { server, origin, html, call } = await createHarness();
    /** Бриф из созданного в редакторе паспорта задаёт прозрачный PNG 512 × 512. */
    const { revision } = await (await call("/api/styles", "POST", JSON.stringify({ styleId: "exchange", category: "ui" }))).json();
    expect((await call("/api/styles/exchange/approve", "POST", JSON.stringify({ revision: 1, baseVersion: revision.version }))).status).toBe(200);
    /** Эталонный манифест взят из ответа сервера до любых действий браузера. */
    const { attempt, manifest } = await (await call("/api/styles/exchange/jobs", "POST", JSON.stringify({
      revision: 1, briefId: revision.passport.briefs[0].id, mode: "agent",
    }))).json();
    /** Локальное окно с синтетическими данными. */
    const window = createTestWindow(origin, html);
    /** Действия пользователя в истории открытого стиля. */
    const { click, button, field, edit } = editorControls(window);
    try {
      await vi.waitFor(/** Ждёт загрузки библиотеки. */ () => expect(button('[data-style="exchange"]')).toBeDefined());
      click('[data-style="exchange"]');
      await vi.waitFor(/** До старта разрешено скачивание пакета. */ () => expect(button("#details [data-download-manifest]").disabled).toBe(false));
      expect(window.document.querySelector("[data-response-file]")).toBeNull();
      /** Перехватывает байты до их сохранения браузером на диск. */
      const createUrl = vi.fn(/** Возвращает адрес локального объекта. */ (_blob: Blob) => "blob:manifest");
      Object.assign(window.URL, { createObjectURL: createUrl, revokeObjectURL: vi.fn() });
      /** Заменяет навигацию при скачивании регистрацией клика. */
      const download = vi.spyOn(window.HTMLAnchorElement.prototype, "click").mockImplementation(/** Оставляет страницу открытой. */ () => undefined);
      /** Отказ от выдачи пакета с вложением должен сработать до создания файла. */
      const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
      /** Подменяет только первое чтение попытки, добавляя пример вложения для подтверждения. */
      const requests = vi.spyOn(window, "fetch").mockResolvedValueOnce(Response.json({
        attempt: { ...attempt, manifest: { ...manifest, operation: "analysis", inputs: [{ id: "image", recipient: "agent:local", dataBase64: "YQ==" }] } },
      }));
      click("[data-download-manifest]");
      await vi.waitFor(/** Предупреждение называет получателя. */ () => expect(confirm).toHaveBeenCalledWith(expect.stringContaining("agent:local")));
      expect(createUrl).not.toHaveBeenCalled();
      expect(download).not.toHaveBeenCalled();
      confirm.mockReturnValue(true);
      click("[data-download-manifest]");
      await vi.waitFor(/** Пакет без вложений скачивается по штатному HTTP-ответу. */ () => expect(download).toHaveBeenCalledOnce());
      expect(await createUrl.mock.calls[0]![0].text()).toBe(`${JSON.stringify(manifest, null, 2)}\n`);

      click("[data-start-attempt]");
      await vi.waitFor(/** После старта можно выбирать файл ответа. */ () => expect(field('input[type="file"][data-response-file]')).toBeDefined());
      edit("[data-brief-subject]", "Ввод во время обмена");
      /** Выбирает файл и запускает проверку. Размер большого файла подменяется без выделения памяти. */
      const importFile = (content: string, size?: number) => {
        /** Локальный файл не должен передавать имя в тело запроса. */
        const file = new window.File([content], "private-name.json", { type: "application/json" });
        if (size !== undefined) Object.defineProperty(file, "size", { value: size });
        /** Считывание файла позволяет проверить ранний отказ по размеру. */
        const read = vi.spyOn(file, "text");
        /** Пользовательский выбор в текущем состоянии истории. */
        const input = field("[data-response-file]");
        Object.defineProperty(input, "files", { value: [file], configurable: true });
        input.dispatchEvent(new window.Event("change", { bubbles: true }));
        click("[data-import-response]");
        return read;
      };
      requests.mockClear();
      /** Лимит в 32 МиБ проверяется до чтения содержимого и обращения к серверу. */
      const readOversized = importFile("{}", 32 * 1024 * 1024 + 1);
      /** Текст диагностики используется для отслеживания следующей ошибки. */
      const message = () => window.document.querySelector("#message")?.textContent?.trim();
      await vi.waitFor(/** Показывает действующий предел пользователю. */ () => expect(message()).toContain("32"));
      expect(readOversized).not.toHaveBeenCalled();
      expect(requests).not.toHaveBeenCalled();
      /** Первое сообщение должно смениться ошибкой чтения JSON. */
      const sizeError = message();
      importFile("{invalid");
      await vi.waitFor(/** Дожидается непустой диагностики разбора. */ () => {
        expect(message()).toBeTruthy();
        expect(message()).not.toBe(sizeError);
      });
      expect(window.document.querySelector('[data-status="succeeded"]')).toBeNull();
      /** Контрольный растр имеет видимое содержимое и прозрачные углы. */
      const png = await sharp({ create: { width: 510, height: 510, channels: 4, background: "#226644" } })
        .extend({ top: 1, left: 1, bottom: 1, right: 1, background: "#00000000" }).png().toBuffer();
      importFile(JSON.stringify({
        jobId: manifest.jobId, attemptId: attempt.attemptId, manifestSha256: sha256(canonicalJson(manifest)),
        provider: "fixture:agent", completedAt: new Date().toISOString(),
        assets: [{ filename: "result.png", mimeType: "image/png", dataBase64: png.toString("base64"), sha256: sha256(png) }],
      }));
      await vi.waitFor(/** Проверяет обновление статуса до перезагрузки страницы. */ () => expect(window.document.querySelector('[data-status="succeeded"]')).not.toBeNull());
      expect(field("[data-brief-subject]").value).toBe("Ввод во время обмена");
      expect(JSON.stringify(requests.mock.calls)).not.toContain("private-name.json");
      /** Открываем свёрнутое задание так же, как при просмотре сохранённой истории. */
      const job = window.document.querySelector<HTMLDetailsElement>('#details [data-job]')!;
      job.open = true;
      /** Скачивание и предпросмотр работают без токена в адресе и без повторного запроса img. */
      const dataUrl = 'data:image/png;base64,' + png.toString('base64');
      await vi.waitFor(/** Ждёт загрузки файла с авторизацией. */ () => expect(window.document.querySelector<HTMLImageElement>('#details img[data-asset]')?.src).toBe(dataUrl));
      /** Ссылка результата содержит исходные байты. */
      const link = window.document.querySelector<HTMLAnchorElement>('#details a[download="result.png"]');
      expect(link?.href).toBe(dataUrl);
      expect(link?.hidden).toBe(false);
      expect((await fetch(origin + '/api/executions/' + attempt.attemptId + '/assets/result.png')).status).toBe(403);
    } finally { window.close(); await server.close(); }
  });

  /** Ошибочные данные брифа не меняют сохранённую редакцию и не стирают форму. */
  it("отклоняет неверные размеры, SVG-профиль и повтор ID", /** Выполняет действие текущего тестового сценария. */ async () => {
    /** Изолированный сервер и интерфейс, открытый как пользователем. */
    const { server, origin, html, call } = await createHarness();
    /** Синтетический паспорт содержит готовый SVG-бриф. */
    const passport = structuredClone(modelSample);
    passport.styleId = "brief-invalid";
    /** Открывает импортированный паспорт через интерфейс библиотеки. */
    expect((await call("/api/styles/import", "POST", JSON.stringify(passport))).status).toBe(201);
    /** DOM выполняет страницу без доступа к внешним ресурсам. */
    const window = createTestWindow(origin, html);
    try {
      await vi.waitFor(/** Выполняет действие текущего тестового сценария. */ () => expect(window.document.querySelector('[data-style="brief-invalid"]')).not.toBeNull());
      (window.document.querySelector('[data-style="brief-invalid"]') as HTMLButtonElement).click();
      await vi.waitFor(/** Выполняет действие текущего тестового сценария. */ () => expect(window.document.querySelector("#save")).not.toBeNull());
      /** Исходная редакция для проверки отсутствия побочных эффектов. */
      const before = await (await call("/api/styles/brief-invalid")).json() as {
        /** Описывает поле revisions проверяемого ответа. */
        revisions: Array<{
        /** Описывает поле revision проверяемого ответа. */
        revision: number;
        /** Описывает поле version проверяемого ответа. */
        version: number;
        /** Описывает поле passport проверяемого ответа. */
        passport: typeof passport }> };
      /** Некорректная ширина должна быть отклонена на стороне формы. */
      const width = window.document.querySelector(".brief [data-brief-width]") as HTMLInputElement;
      width.value = "0";
      (window.document.querySelector("#save") as HTMLButtonElement).click();
      await vi.waitFor(/** Выполняет действие текущего тестового сценария. */ () => expect(window.document.querySelector("#message")?.textContent).toContain("Ширина и высота"));
      expect(width.value).toBe("0");
      width.value = String(passport.briefs[0]!.profile.width);
      /** Начальная группа обязана принадлежать списку обязательных SVG-групп. */
      const svgGroup = window.document.querySelector('[data-brief-original="sound"] [data-brief-default-group]') as HTMLInputElement;
      svgGroup.value = "unknown-group";
      (window.document.querySelector("#save") as HTMLButtonElement).click();
      await vi.waitFor(/** Выполняет действие текущего тестового сценария. */ () => expect(window.document.querySelector("#message")?.textContent).toContain("requiredGroups"));
      expect(svgGroup.value).toBe("unknown-group");
      /** Повтор ID моделирует ошибочный API-клиент; идентификаторы в UI неизменяемы. */
      const duplicate = structuredClone(before.revisions[0]!.passport);
      duplicate.briefs[1]!.id = duplicate.briefs[0]!.id;
      /** Хранит значение, необходимое для тестового сценария. */ const rejected = await call("/api/styles/brief-invalid", "PUT", JSON.stringify({
        baseRevision: before.revisions[0]!.revision,
        baseVersion: before.revisions[0]!.version,
        basePassport: before.revisions[0]!.passport,
        passport: duplicate,
      }));
      expect(rejected.status).toBe(400);
      expect(await (await call("/api/styles/brief-invalid")).json()).toEqual(before);
    } finally { window.close(); await server.close(); }
  });
  /** Проверяет сохранение импортированного паспорта после остановки и повторного запуска сервера. */
  it("повторно открывает сохранённый паспорт после перезапуска", /** Выполняет действие текущего тестового сценария. */ async () => {
    /** Изолированный сервер и каталог с пользовательскими данными. */
    const { server, call, dataDirectory } = await createHarness();
    /** Паспорт с дополнительными профилями для проверки сохранности. */
    const passport = structuredClone(modelSample);
    passport.styleId = "brief-restart";
    /** Брифы после нормализации схемой до перезапуска. */
    let importedBriefs: typeof passport.briefs;
    try {
      /** Ответ импорта содержит фактически записанную редакцию. */
      const imported = await call("/api/styles/import", "POST", JSON.stringify(passport));
      expect(imported.status).toBe(201);
      importedBriefs = ((await imported.json()) as {
        /** Описывает поле revision проверяемого ответа. */
        revision: {
        /** Описывает поле passport проверяемого ответа. */
        passport: typeof passport } }).revision.passport.briefs;
    } finally { await server.close(); }
    /** Новый процесс сервера открывает ту же базу без миграции данных. */
    const restarted = await startEditorServer({ dataDirectory, port: 0 });
    try {
      /** Новый запуск выдаёт новый локальный токен доступа. */
      const restartedOrigin = `http://127.0.0.1:${restarted.port}`;
      /** HTML новой сессии служит источником её токена. */
      const restartedHtml = await (await fetch(restartedOrigin)).text();
      /** Токен защищённого HTTP API для нового запуска. */
      const restartedToken = restartedHtml.match(/const token = "([a-f0-9]+)"/u)?.[1];
      if (!restartedToken) throw new Error("Сервер не выдал токен после перезапуска");
      /** Повторное чтение выполняется обычным HTTP API. */
      const response = await fetch(`${restartedOrigin}/api/styles/brief-restart`, { headers: { origin: restartedOrigin, "x-ebb-token": restartedToken } });
      expect(response.status).toBe(200);
      /** Сохранённая редакция содержит все брифы и их профили. */
      const detail = await response.json() as {
        /** Описывает поле revisions проверяемого ответа. */
        revisions: Array<{
        /** Описывает поле passport проверяемого ответа. */
        passport: typeof passport }> };
      expect(detail.revisions[0]!.passport.briefs).toEqual(importedBriefs);
    } finally { await restarted.close(); }
  });
  /** Проверяет импорт на границе ограничения и защиту существующих данных. */
  it("принимает паспорт до 1 МиБ и отклоняет ошибочные импорты без перезаписи", /** Выполняет действие текущего тестового сценария. */ async () => {
    /** Сервер и клиент для изолированной тестовой базы. */
    const { server, call } = await createHarness();
    try {
      /** Пример с валидным 3D-профилем и отдельным SVG-брифом. */
      const passport = structuredClone(modelSample);
      passport.styleId = "import-3d-svg";
      expect(passport.briefs.some(
        /** Проверяет наличие SVG-профиля в выбранном примере. */
        (brief) => brief.profile.format === "SVG",
      )).toBe(true);
      /** Сериализация дополняется пробелами до точной байтовой границы. */
      const json = JSON.stringify(passport);
      /** Валидный JSON ровно в 1 МиБ, без передачи пути к файлу. */
      const exact = json + " ".repeat(1024 * 1024 - Buffer.byteLength(json));
      expect(Buffer.byteLength(exact)).toBe(1024 * 1024);
      /** Импортирует паспорт с максимальным разрешённым размером. */
      const imported = await call("/api/styles/import", "POST", exact);
      if (imported.status !== 201) throw new Error(`Импорт отклонён: ${await imported.text()}`);
      expect(imported.status).toBe(201);
      /** Сохранённая черновая редакция должна содержать исходные данные профиля. */
      const created = await imported.json() as {
        /** Описывает поле revision проверяемого ответа. */
        revision: {
        /** Описывает поле status проверяемого ответа. */
        status: string;
        /** Описывает поле revision проверяемого ответа. */
        revision: number;
        /** Описывает поле version проверяемого ответа. */
        version: number;
        /** Описывает поле passport проверяемого ответа. */
        passport: typeof passport } };
      expect(created.revision.status).toBe("draft");
      expect(created.revision.passport.briefs).toMatchObject(passport.briefs);
      /** Копия паспорта с изменённой формулировкой первого объекта. */
      const changed = structuredClone(created.revision.passport);
      changed.briefs[0]!.subject = "Изменённый объект";
      /** Сохранение импортированного паспорта не должно удалять SVG и model3d. */
      const saved = await call("/api/styles/import-3d-svg", "PUT", JSON.stringify({
        baseRevision: created.revision.revision,
        baseVersion: created.revision.version,
        basePassport: created.revision.passport,
        passport: changed,
      }));
      expect(saved.status).toBe(200);
      /** Повторное чтение извлекает сохранённые профили из SQLite. */
      const reopened = await (await call("/api/styles/import-3d-svg")).json() as {
        /** Описывает поле revisions проверяемого ответа. */
        revisions: Array<{
        /** Описывает поле passport проверяемого ответа. */
        passport: typeof passport }> };
      expect(reopened.revisions[0]!.passport.briefs[0]!.model3d).toEqual(passport.briefs[0]!.model3d);
      expect(reopened.revisions[0]!.passport.briefs.find(
        /** Выбирает сохранённый SVG-бриф по устойчивому ID. */
        (brief) => brief.id === "sound",
      )?.profile).toEqual(passport.briefs.find(
        /** Находит исходный SVG-профиль для сравнения. */
        (brief) => brief.id === "sound",
      )?.profile);
      expect((await call("/api/styles/import", "POST", exact)).status).toBe(400);
      expect((await call("/api/styles/import", "POST", exact + " ")).status).toBe(400);
      expect((await call("/api/styles/import", "POST", "{invalid")).status).toBe(400);
      expect((await call("/api/styles/import", "POST", JSON.stringify({ ...passport, styleId: "bad", revision: 0 }))).status).toBe(400);
      /** После ошибок остаётся одна исходная запись, а не частичные стили. */
      const library = await (await call("/api/library")).json() as {
        /** Описывает поле styles проверяемого ответа. */
        styles: Array<{
        /** Описывает поле styleId проверяемого ответа. */
        styleId: string }> };
      expect(library.styles.map(
        /** Выбирает только идентификаторы для проверки отсутствия перезаписи. */
        (style) => style.styleId,
      )).toEqual(["import-3d-svg"]);
    } finally { await server.close(); }
  });

  /** Проверяет реальные формы редактора, сохранение и выбор брифа через DOM. */
  it("редактирует несколько брифов и использует выбранный для задания", /** Выполняет действие текущего тестового сценария. */ async () => {
    /** Локальный сервер и HTML интерфейса для отдельной базы. */
    const { server, origin, html, call } = await createHarness();
    /** DOM браузера выполняет тот же встроенный JavaScript, который получает пользователь. */
    const window = createTestWindow(origin, html);
    try {
      /** Элементы управления для создания и удаления брифа. */
      const { field, click, expectBlocked } = editorControls(window);
      await vi.waitFor(/** Выполняет действие текущего тестового сценария. */ () => expect(window.document.querySelector("#createStyle")).not.toBeNull());
      field("#newStyleId").value = "brief-ui";
      field("#newTitle").value = "Проверка брифов";
      click("#createStyle");
      await vi.waitFor(/** Выполняет действие текущего тестового сценария. */ () => expect(window.document.querySelectorAll("#briefs .brief"), window.document.querySelector("#message")?.textContent ?? "").toHaveLength(1));
      field(".brief [data-brief-subject]").value = "Первый объект";
      click("#addBrief");
      expectBlocked();
      expect(window.document.querySelectorAll("#briefs .brief")).toHaveLength(2);
      field(".brief:nth-of-type(2) [data-brief-subject]").value = "Второй объект";
      field(".brief:nth-of-type(2) [data-brief-width]").value = "320";
      field(".brief:nth-of-type(2) [data-brief-height]").value = "240";
      click("#save");
      await vi.waitFor(/** Выполняет действие текущего тестового сценария. */ () => expect(window.document.querySelector("#message")?.textContent).toContain("Черновик сохранён"));
      click("#approve");
      await vi.waitFor(/** Выполняет действие текущего тестового сценария. */ () => expect(window.document.querySelector("#message")?.textContent).toContain("утверждена"));
      /** Два сохранённых брифа доступны для выбора после утверждения. */
      const options = window.document.querySelectorAll("#jobBrief option");
      expect(options).toHaveLength(2);
      /** Первый бриф должен создавать собственное задание и манифест. */
      const firstBriefId = (options[0] as HTMLOptionElement).value;
      /** ID второго брифа, который должен оказаться в задании и манифесте. */
      const selectedBriefId = (options[1] as HTMLOptionElement).value;
      field("#jobBrief").value = firstBriefId;
      click("#createJob");
      await vi.waitFor(/** Ждёт завершения первого задания перед выбором следующего брифа. */ () => expect(window.document.querySelector("#message")?.textContent).toContain("Задание сохранено"));
      field("#jobBrief").value = selectedBriefId;
      click("#createJob");
      await vi.waitFor(/** Ждёт формирования истории обоих заданий. */ () => expect(window.document.querySelector("#details")?.textContent).toContain("Второй объект"));
      /** Снимок созданного задания до удаления брифа из новой редакции. */
      const before = await (await call("/api/styles/brief-ui")).json() as {
        /** Описывает поле jobs проверяемого ответа. */
        jobs: Array<{
        /** Описывает поле briefId проверяемого ответа. */
        briefId: string;
        /** Описывает поле content проверяемого ответа. */
        content: string }>;
        /** Описывает поле executionAttempts проверяемого ответа. */
        executionAttempts: Array<{
        /** Описывает поле manifest проверяемого ответа. */
        manifest: {
        /** Описывает поле briefId проверяемого ответа. */
        briefId: string;
        /** Описывает поле expected проверяемого ответа. */
        expected: {
        /** Описывает поле width проверяемого ответа. */
        width: number;
        /** Описывает поле height проверяемого ответа. */
        height: number } } }> };
      expect(before.jobs).toHaveLength(2);
      expect(before.jobs.find(/** Находит задание второго брифа. */ (job) => job.briefId === selectedBriefId)?.content).toContain("Второй объект");
      expect(before.executionAttempts.find(/** Находит манифест второго брифа. */ (attempt) => attempt.manifest.briefId === selectedBriefId)?.manifest).toMatchObject({ briefId: selectedBriefId, expected: { width: 320, height: 240 } });
      expect(before.executionAttempts.find(/** Находит манифест первого брифа. */ (attempt) => attempt.manifest.briefId === firstBriefId)?.manifest).toMatchObject({ briefId: firstBriefId, expected: { width: 512, height: 512 } });
      click(".brief:nth-of-type(2) [data-remove-brief]");
      expectBlocked();
      click("#save");
      await vi.waitFor(/** Выполняет действие текущего тестового сценария. */ () => expect(window.document.querySelector("#message")?.textContent).toContain("Черновик сохранён"));
      /** Актуальные и предыдущие редакции вместе с уже созданным заданием. */
      const after = await (await call("/api/styles/brief-ui")).json() as {
        /** Описывает поле revisions проверяемого ответа. */
        revisions: Array<{
        /** Описывает поле revision проверяемого ответа. */
        revision: number;
        /** Описывает поле passport проверяемого ответа. */
        passport: {
        /** Описывает поле briefs проверяемого ответа. */
        briefs: unknown[] } }>;
        /** Описывает поле jobs проверяемого ответа. */
        jobs: unknown[] };
      expect(after.revisions[0]!.passport.briefs).toHaveLength(1);
      expect(after.revisions.find(
        /** Выбирает прежнюю утверждённую редакцию. */
        (revision) => revision.revision === 1,
      )!.passport.briefs).toHaveLength(2);
      expect(after.jobs).toEqual(before.jobs);
    } finally { window.close(); await server.close(); }
  });

  /** Проверяет импорт выбранного файла и сохранность конфликтующего ввода брифа. */
  it("импортирует файл без пути и сохраняет брифы при разрешении конфликта", /** Выполняет действие текущего тестового сценария. */ async () => {
    /** Сервер и клиент для изолированного паспорта. */
    const { server, origin, html, call } = await createHarness();
    /** Браузер с разрешённым доступом только к локальному серверу. */
    const window = createTestWindow(origin, html);
    try {
      /** Копия синтетического паспорта с SVG и 3D-профилями. */
      const passport = structuredClone(modelSample);
      passport.styleId = "brief-conflict";
      /** JSON выбранного файла без передачи имени или пути серверу. */
      const content = JSON.stringify(passport);
      /** Подготовленный браузером список выбранных файлов. */
      const selectedFile = new window.File([content], "passport.json", { type: "application/json" });
      Object.defineProperty(selectedFile, "text", { value: /** Выполняет действие текущего тестового сценария. */ async () => content });
      /** Поле выбора файла на созданной странице. */
      const file = window.document.querySelector("#passportFile") as HTMLInputElement;
      Object.defineProperty(file, "files", { value: [selectedFile], configurable: true });
      (window.document.querySelector("#importPassport") as HTMLButtonElement).click();
      await vi.waitFor(/** Выполняет действие текущего тестового сценария. */ () => expect(window.document.querySelector("#message")?.textContent).toContain("импортирован"));
      /** Отображаемое поле сохранённого SVG-брифа. */
      const importedSvg = window.document.querySelector('[data-brief-original="sound"] [data-brief-format]') as HTMLSelectElement;
      expect(importedSvg.value, importedSvg.closest(".brief")?.outerHTML).toBe("SVG");
      /** Первая форма брифа из импортированной редакции. */
      const proposedSubject = window.document.querySelector(".brief [data-brief-subject]") as HTMLTextAreaElement;
      proposedSubject.value = "Предложенный объект";
      /** Исходная сохранённая редакция для имитации другого окна. */
      const before = await (await call("/api/styles/brief-conflict")).json() as {
        /** Описывает поле revisions проверяемого ответа. */
        revisions: Array<{
        /** Описывает поле revision проверяемого ответа. */
        revision: number;
        /** Описывает поле version проверяемого ответа. */
        version: number;
        /** Описывает поле passport проверяемого ответа. */
        passport: typeof passport }> };
      /** Параллельная правка меняет сохранённую версию, не затрагивая форму. */
      const concurrent = structuredClone(before.revisions[0]!.passport);
      concurrent.briefs[0]!.subject = "Сохранённый объект";
      expect((await call("/api/styles/brief-conflict", "PUT", JSON.stringify({
        baseRevision: before.revisions[0]!.revision,
        baseVersion: before.revisions[0]!.version,
        basePassport: before.revisions[0]!.passport,
        passport: concurrent,
      }))).status).toBe(200);
      (window.document.querySelector("#save") as HTMLButtonElement).click();
      await vi.waitFor(/** Выполняет действие текущего тестового сценария. */ () => expect(window.document.querySelector("[data-conflict]")).not.toBeNull());
      (window.document.querySelector("[data-conflict]") as HTMLButtonElement).click();
      await vi.waitFor(/** Выполняет действие текущего тестового сценария. */ () => expect((window.document.querySelector("#save") as HTMLButtonElement).disabled).toBe(true));
      editorControls(window).expectBlocked();
      expect((window.document.querySelector(".brief [data-brief-subject]") as HTMLTextAreaElement).value).toBe("Предложенный объект");
      /** Формат SVG должен оставаться выбранным при разрешении конфликта. */
      const svgFormat = window.document.querySelector('[data-brief-original="sound"] [data-brief-format]') as HTMLSelectElement;
      expect(svgFormat.value, svgFormat.outerHTML).toBe("SVG");
      (window.document.querySelector("[data-resolve]") as HTMLButtonElement).click();
      await vi.waitFor(/** Выполняет действие текущего тестового сценария. */ () => expect(window.document.querySelector("#message")?.textContent).toContain("Конфликт разрешён"));
      /** Разрешённая редакция должна сохранить выбранные брифы и дополнительные профили. */
      const resolved = await (await call("/api/styles/brief-conflict")).json() as {
        /** Описывает поле revisions проверяемого ответа. */
        revisions: Array<{
        /** Описывает поле passport проверяемого ответа. */
        passport: typeof passport }> };
      expect(resolved.revisions[0]!.passport.briefs[0]!.subject).toBe("Предложенный объект");
      expect(resolved.revisions[0]!.passport.briefs[0]!.model3d).toEqual(passport.briefs[0]!.model3d);
      expect(resolved.revisions[0]!.passport.briefs.find(
        /** Выбирает SVG-бриф в новой редакции. */
        (brief) => brief.id === "sound",
      )?.profile).toEqual(passport.briefs.find(
        /** Выбирает исходный SVG-профиль. */
        (brief) => brief.id === "sound",
      )?.profile);
    } finally { window.close(); await server.close(); }
  });
});
