import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { JSDOM } from "jsdom";
import modelSample from "../examples/matte-enamel/static-3d/passport.json" with { type: "json" };
import { startEditorServer } from "../src/editor-service.js";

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

/** Проверяет импорт и редактирование брифов через публичные точки входа редактора. */
describe("брифы и импорт паспорта",
  /** Содержит независимые локальные сценарии без внешних API. */
  () => {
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
      /** Поле ввода, полученное по селектору формы. */
      const field = (selector: string) => {
        /** DOM элемент обязательного поля тестовой формы. */
        const element = window.document.querySelector(selector) as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement | null;
        if (!element) throw new Error(`Поле не найдено: ${selector}`);
        return element;
      };
      /** Нажимает существующую кнопку редактора. */
      const click = (selector: string) => {
        /** Кнопка из реально созданной разметки. */
        const button = window.document.querySelector(selector) as HTMLButtonElement | null;
        if (!button) throw new Error(`Кнопка не найдена: ${selector}`);
        button.click();
      };
      await vi.waitFor(/** Выполняет действие текущего тестового сценария. */ () => expect(window.document.querySelector("#createStyle")).not.toBeNull());
      field("#newStyleId").value = "brief-ui";
      field("#newTitle").value = "Проверка брифов";
      click("#createStyle");
      await vi.waitFor(/** Выполняет действие текущего тестового сценария. */ () => expect(window.document.querySelectorAll("#briefs .brief"), window.document.querySelector("#message")?.textContent ?? "").toHaveLength(1));
      field(".brief [data-brief-subject]").value = "Первый объект";
      click("#addBrief");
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
