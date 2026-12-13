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
  return { field, button, edit, click };
}

/** Проверяет импорт и создание изображений через публичные точки входа редактора. */
describe("брифы и импорт паспорта",
  /** Содержит независимые локальные сценарии без внешних API. */
  () => {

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
    const { click, button, field } = editorControls(window);
    try {
      await vi.waitFor(/** Ждёт загрузки библиотеки. */ () => expect(button('[data-open="exchange"]')).toBeDefined());
      click('[data-open="exchange"]');
      await vi.waitFor(/** До старта разрешено скачивание пакета. */ () => expect(button("#history [data-download-manifest]").disabled).toBe(false));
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
      expect(JSON.stringify(requests.mock.calls)).not.toContain("private-name.json");
      /** Скачивание и предпросмотр работают без токена в адресе и без повторного запроса img. */
      const dataUrl = 'data:image/png;base64,' + png.toString('base64');
      await vi.waitFor(/** Ждёт загрузки файла с авторизацией. */ () => expect(window.document.querySelector<HTMLImageElement>('#history figure img')?.src).toBe(dataUrl));
      /** Ссылка результата содержит исходные байты. */
      const link = window.document.querySelector<HTMLAnchorElement>('#history a[download="result.png"]');
      expect(link?.href).toBe(dataUrl);
      expect(link?.hidden).toBe(false);
      expect((await fetch(origin + '/api/executions/' + attempt.attemptId + '/assets/result.png')).status).toBe(403);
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

  it("проходит от скриншотов до двух игр и отдельных заданий", /** Мастер работает с реальной локальной БД. */ async () => {
    /** Изолированный процесс. */
    const { server, origin, html, call } = await createHarness();
    /** Окно студии без внешней сети. */
    const window = createTestWindow(origin, html);
    /** Действия пользователя. */
    const { click, field, edit, button } = editorControls(window);
    /** Ждёт снятия блокировки после записи в SQLite. */
    const idle = async () => vi.waitFor(/** Разблокировка при завершении операции. */ () => expect(window.document.getElementById("progress")?.hidden).toBe(true));
    /** Нажимает и дожидается ответа. */
    const press = async (selector: string) => { click(selector); await idle(); };
    try {
      await idle();
      expect(html).not.toMatch(/welcomeCreate|data-brief-subject|data-rule-text|editorSteps/);
      /** Два разных PNG в одном цветовом диапазоне. */
      const files = [];
      for (const background of ["#243a55", "#253b54"]) {
        /** Тестовые байты без внешнего источника. */
        const image = await sharp({ create: { width: 40, height: 30, channels: 3, background } }).png().toBuffer();
        files.push(new window.File([new Uint8Array(image)], "secret.png", { type: "image/png" }));
      }
      Object.defineProperty(field("#files"), "files", { value: files });
      field("#files").dispatchEvent(new window.Event("change"));
      await idle();
      expect(button("#inspect").disabled).toBe(true);
      edit("#origin","private-origin");
      click("#consent");
      click("#deep");
      /** Отказ от оплаты сохраняет локальный результат. */
      const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
      await press("#inspect");
      expect(confirm).toHaveBeenCalledWith(expect.stringContaining("OpenAI"));
      expect(window.document.body.textContent).toContain("Измерения на Mac");
      await press("#base");
      edit("#title", "Игра 1");
      edit("#world", "Сад <b>на Луне</b>");
      click('[value="cozy"]');
      click('[value="#329983"]');
      expect(window.document.querySelector("#decisions b")).toBeNull();
      await press("#back");
      expect(field("#title").value).toBe("Игра 1");
      await press("#game");
      edit("#objects","Сумка\nЧасы");
      await press("#images");
      edit("#objects","Черновой ввод");
      await press("#refresh");
      expect(field("#objects").value).toBe("Черновой ввод");
      await press("#generate");
      expect(window.document.querySelector("[data-status]")).toBeNull();
      await press("#agent");
      click('[value="character"]');
      edit("#objects","Лиса");
      await press("#images");
      await press("#agent");
      await press("#back");
      /** Записи после повторного открытия. */
      const { styles } = await (await call("/api/library")).json();
      /** ID созданного эталона и игры. */
      const base = styles.find(/** Ищет эталон. */ (s: {
        /** Название в библиотеке. */
        title:string}) => s.title==="Эталон 1");
      /** Утверждённая игра с тремя объектами. */
      const game = styles.find(/** Ищет первую игру. */ (s: {
        /** Название в библиотеке. */
        title:string}) => s.title==="Игра 1");
      expect(base.latest.passport.briefs).toEqual([]);
      expect(game.latest.studio).toEqual({kind:"game",parent:base.styleId,revision:1});
      expect(game.latest.passport.briefs).toHaveLength(3);
      /** История содержит только выбранные объекты. */
      const detail = await (await call("/api/styles/"+game.styleId)).json();
      expect(detail.jobs).toHaveLength(2);
      for(const job of detail.jobs){
        expect(job.content).toContain("Сад");
        expect(job.content).toContain("#329983");
        expect(job.content).not.toMatch(/Часы|private-origin|secret.png/);
        expect(job.content.includes("Лиса")).not.toBe(job.content.includes("Сумка"));
      }
      expect((await call("/api/studio/images","POST",JSON.stringify({styleId:game.styleId,revision:1,category:"ui",objects:["Новый"],approve:true}))).status).toBe(400);
      await press('[data-open="'+base.styleId+'"]');
      expect(window.document.body.textContent).toContain("№ 1, 2");
      edit("#title", "Игра 2");
      edit("#world", "Море");
      await press("#game");
      /** Первая игра не изменяется. */
      const second = await (await call("/api/library")).json();
      expect(second.styles).toHaveLength(3);
      expect(second.styles).toContainEqual(game);
      expect(second.styles).toContainEqual(base);
      await press("#preferences");
      expect(window.document.getElementById("settings")?.hidden).toBe(false);
    } finally { window.close(); await server.close(); }
  });

  it("открывает импортированный паспорт и отклоняет неверные изменения API", /** Ручных форм нет, защита API остаётся. */ async () => {
    /** Реальный сервер и браузер. */
    const { server, origin, html, call } = await createHarness();
    /** Импортируем локальный пример. */
    const window = createTestWindow(origin, html);
    /** Выбор файла без передачи пути. */
    const { field, click } = editorControls(window);
    try {
      await vi.waitFor(/** Готовая библиотека. */ () => expect(window.document.getElementById("progress")?.hidden).toBe(true));
      Object.defineProperty(field("#importFile"), "files", {value:[new window.File([JSON.stringify(modelSample)],"private.json")]});
      field("#importFile").dispatchEvent(new window.Event("change"));
      await vi.waitFor(/** Паспорт виден и доступен для утверждения. */ () => expect(window.document.querySelector("#approve")).toBeTruthy());
      /** Проверяем неизменность текущего снимка. */
      const url="/api/styles/"+modelSample.styleId;
      /** Исходное состояние до попыток подмены. */
      const before=await (await call(url)).json();
      /** Сохранённая версия. */
      const base=before.revisions[0];
      for(const error of ["size","svg","duplicate"]){
        /** Каждый запрос меняет ровно одно условие. */
        const passport=structuredClone(base.passport);
        if(error==="size") passport.briefs[0].profile.width=-1;
        if(error==="svg") passport.briefs.find(/** Находит векторный профиль. */ (b:{
          /** Идентификатор объекта. */
          id:string}) => b.id==="sound").profile.defaultVisibleGroup="unknown";
        if(error==="duplicate") passport.briefs[1].id=passport.briefs[0].id;
        expect((await call(url,"PUT",JSON.stringify({baseRevision:base.revision,baseVersion:base.version,basePassport:base.passport,passport}))).status).toBe(400);
        expect(await (await call(url)).json()).toEqual(before);
      }
      click("#approve");
      await vi.waitFor(/** После утверждения можно выбрать существующий объект. */ () => expect(field("#brief")).toBeDefined());
    } finally { window.close(); await server.close(); }
  });
});

it("показывает основания и исходники ранее сохранённых результатов", /** Проверяет чтение без старых форм. */ async () => {
  /** Студия в изолированном окне. */
  const { server, origin, html, call } = await createHarness();
  await call("/api/styles","POST",JSON.stringify({styleId:"previous",category:"ui"}));
  /** Открывает запись обычной кнопкой библиотеки. */
  const window=createTestWindow(origin,html);
  try{
    await vi.waitFor(/** Библиотека прочитана. */ ()=>expect(window.document.querySelector("[data-open]")).toBeTruthy());
    /** Контрольные байты исходника. */
    const bytes=await sharp({create:{width:8,height:8,channels:3,background:"#e98f43"}}).png().toBuffer();
    /** Поддерживаемые старые и новые статусы наблюдений. */
    const observations=[
      {id:"a",ruleId:"light",status:"established",text:"Свет слева",value:"слева",conflictIds:["b"],referenceIds:["first"]},
      {id:"b",status:"established",text:"Свет справа",value:"справа",referenceIds:["second"]},
      {id:"c",status:"hypothesis",text:"Гипотетическая форма",referenceIds:["second"]},
      {id:"d",status:"not-established",text:"Цвет материала",referenceIds:[]},
    ];
    /** Данные попытки с отдельным исходником и производным SVG. */
    const result={
      assets:[{filename:"new.svg",mimeType:"image/svg+xml",svgMetrics:{width:64,height:64,viewBox:"0 0 64 64"},sha256:"hash-svg",derivedFrom:{filename:"old.svg",sha256:"hash-old"}}],
      parentAsset:{id:"source-id",filename:"original.png",mimeType:"image/png",width:8,height:8,sha256:sha256(bytes),pages:1,rasterMetrics:{format:"png",hasAlpha:false,nonOpaquePixels:0,transparentPixels:0,cornerAlpha:[255,255,255,255]}},
    };
    /** Симулирует ответ старой базы, затем тот же набор с типами наблюдений студии. */
    let base=false;
    vi.spyOn(window,"fetch").mockImplementation(/** Никаких внешних запросов. */ async url=>{
      if(String(url).includes("/assets/"))return new Response(new Uint8Array(bytes),{headers:{"content-type":"image/png"}});
      if(String(url)==="/api/library")return Response.json({styles:[{styleId:"previous",title:"Ранее",latest:{}}]});
      return Response.json({
        revisions:[{revision:3,status:"approved",studio:base?{kind:"base",colors:[]}:undefined,
          passport:{styleId:"previous",rules:[{id:"light",text:"Основной свет"}],briefs:[]},
          analysis:{references:[{id:"first"},{id:"second"}],observations:base?[
            {...observations[0],conflictIds:[],kind:"metric"},{...observations[1],kind:"conflict"},{...observations[2],kind:"hypothesis"},{...observations[3],kind:"unknown"},
          ]:observations}}],
        jobs:[{id:"job-previous",revision:3,content:"Пакет"}],
        executionAttempts:[{jobId:"job-previous",attemptId:"attempt-previous",mode:"agent",status:"succeeded",result}],
      });
    });
    /** Действия пользователя на главной странице. */
    const { click }=editorControls(window);
    click("[data-open]");
    await vi.waitFor(/** Доступна точная копия без перекодирования. */ ()=>expect(window.document.querySelector<HTMLAnchorElement>('[download="original.png"]')?.href).toBe("data:image/png;base64,"+bytes.toString("base64")));
    for(const text of ["Гипотеза","Расхождение","Не установлено","Основной свет","first","second","слева","справа","Версия паспорта 3","attempt-previous","job-previous","0 0 64 64","image/svg+xml","hash-old","old.svg","source-id","8 × 8","Альфа в углах","Статичный кадр",sha256(bytes)]){
      expect(window.document.getElementById("work")?.textContent).toContain(text);
    }
    base=true;
    click("#back");
    await vi.waitFor(/** Возврат на главную. */ ()=>expect(window.document.getElementById("start")?.hidden).toBe(false));
    click("[data-open]");
    await vi.waitFor(/** Эталон открывается сразу для новой игры. */ ()=>expect(window.document.querySelector("#world")).toBeTruthy());
    for(const text of ["Измерено","Гипотеза","Расхождение","Не установлено","Основной свет","№ 1","№ 2"]){
      expect(window.document.getElementById("work")?.textContent).toContain(text);
    }
  }finally{window.close();await server.close();}
});
