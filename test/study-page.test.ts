import { JSDOM } from "jsdom";
import { expect, it, vi } from "vitest";
import { assetStudyPage } from "../src/asset-study-page.js";
import { assetStudyRatingSchema, createAssetStudySchema } from "../src/asset-study.js";

/** Сервер заменён закрытым набором ответов, включая генерации и графические файлы. */
it("проводит серию от выбора восьми брифов до раскрытия без переноса согласия и потери оценки", async () => {
  /** Две пары описаний для каждой из четырёх категорий. */
  const briefs = ["symbol", "character", "environment", "ui"].flatMap(category => [1, 2].map(n => ({
    category, id: category + n, subject: category + n, profile: { format: "PNG", width: 64, height: 64 },
  })));
  /** Порядок запросов позволяет обнаружить преждевременное раскрытие или запуск. */
  const calls: string[] = [];
  /** Состояние, изменяемое только явным подтверждением на экране. */
  let authorized = false, revealed = false, prepared = false;
  /** Снимок ровно того, что получила бы служба оценок. */
  let submitted: ReturnType<typeof createAssetStudySchema.parse> | undefined;
  /** Сохранённая оценка для повторного чтения. */
  let rating: ReturnType<typeof assetStudyRatingSchema.parse> | undefined;
  /** Единственный доступный результат, остальные попытки завершились без файлов. */
  const first = { ...briefs[0], blindId: "blind-1", status: "succeeded", assets: [{ url: "/image", mimeType: "image/png" }],
    rules: [{ id: "warm-light", text: "Свет" }], acceptanceCriteria: ["Форма"] };
  /** Обслуживает только перечисленные маршруты. */
  const request = async (path: string, init?: RequestInit) => {
    calls.push(path);
    const body = JSON.parse(String(init?.body ?? "{}"));
    if (path === "/api/library") return Response.json({ styles: [{ styleId: "one", title: "Тест" }] });
    if (path === "/api/styles/one") return Response.json({ revisions: [briefs.slice(1), briefs].map((items, i) =>
      ({ revision: i + 1, status: "approved", passport: { briefs: items } })) });
    if (path === "/api/studies?styleId=one") return Response.json({ studies: prepared ? [{ id: "item", revision: 2 }] : [] });
    if (path === "/api/studies") {
      submitted = createAssetStudySchema.parse(body);
      prepared = submitted.revision === 2;
      return Response.json({ study: { id: "item" }, slotCount: 48 });
    }
    if (path === "/api/studies/item/blind") return Response.json({
      study: { id: "item", authorizedAt: authorized, revealedAt: revealed },
      slots: [{ ...first, rating }, ...Array.from({ length: 47 }, () => ({ status: "failed", assets: [] }))],
    });
    if (path === "/api/studies/item/authorize") authorized = body.confirm48ImageRun === true;
    else if (path === "/image") return new Response(new Uint8Array(), { headers: { "content-type": "image/png" } });
    else if (path === "/api/studies/item/ratings/blind-1") rating = assetStudyRatingSchema.parse(body);
    else if (path === "/api/studies/item/reveal") revealed = body.confirmReveal === true;
    else if (path === "/api/studies/item/report" && revealed) return Response.json({ slots: [{ ...first, condition: "passport", prompt: "Закрытый текст" }] });
    else throw new Error(path);
    return Response.json({});
  };
  /** Реальное выполнение обработчиков страницы в изолированном DOM. */
  const { window } = new JSDOM(assetStudyPage("test"), { runScripts: "dangerously", beforeParse(w) {
    w.fetch = request as typeof w.fetch;
    w.confirm = () => true;
  } });
  /** Поле или кнопка активной формы. */
  const get = (selector: string) => window.document.querySelector<HTMLInputElement>(selector)!;
  /** Выбор с событием изменения. */
  const select = (selector: string, value: string) => {
    get(selector).value = value;
    get(selector).dispatchEvent(new window.Event("change", { bubbles: true }));
  };
  /** Ждёт завершения обработчика, не привязываясь к задержке имитации сети. */
  const ready = () => vi.waitFor(() => expect(get("#studyMain").inert).toBe(false));
  try {
    await ready();
    expect(get("#guide").textContent).toContain("Символы (1 из 2)");
    expect(get("#prepare").disabled).toBe(true);
    select("#revision", "2");
    await ready();
    expect(window.document.querySelectorAll("[data-case]")).toHaveLength(8);
    for (const field of window.document.querySelectorAll<HTMLInputElement>("[data-short],[data-long]")) {
      field.value = "Палитра";
      field.dispatchEvent(new window.Event("input", { bubbles: true }));
    }
    const json = get("#cases").value;
    get("#cases").value = "[";
    get("#cases").dispatchEvent(new window.Event("input", { bubbles: true }));
    get("#apply").click();
    await ready();
    expect(get("#prepare").disabled).toBe(true);
    expect(get("[data-long]").value).toBe("Палитра");
    /** Оба описания могут содержать абзацы, отступы и разметку как текст. */
    const rows = JSON.parse(json);
    rows[0].shortStylePrompt = " Мягкий свет\nТёплый фон ";
    rows[0].freeStyleDescription = "\nТёплый свет\r\n</textarea> и тени ";
    get("#cases").value = JSON.stringify(rows);
    get("#apply").click();
    await ready();
    expect(get("[data-short]").value).toBe(rows[0].shortStylePrompt);
    expect(JSON.parse(get("#cases").value)).toEqual(rows);
    get("#prepare").click();
    await ready();
    expect(prepared).toBe(true);
    expect(submitted?.cases).toEqual(rows);
    get("#confirmRun").click();
    select("#study", "");
    await ready();
    select("#study", "item");
    await ready();
    expect(get("#confirmRun").checked).toBe(false);
    expect(get("#authorize").disabled).toBe(true);
    expect(authorized).toBe(false);
    get("#confirmRun").click();
    get("#authorize").click();
    await ready();
    expect(authorized).toBe(true);
    expect(get("#reveal").disabled).toBe(true);
    get("#slots summary").click();
    await vi.waitFor(() => expect(get("form")).toBeTruthy());
    select("[name=artisticDecision]", "suitable");
    get("[name=edgeNote]").value = "Край чистый";
    for (const item of window.document.querySelectorAll<HTMLSelectElement>(".ratingrow select")) item.value = "2";
    get("[type=submit]").click();
    await ready();
    expect(rating?.briefScores).toHaveLength(2);
    expect(rating?.ruleScores[0]).toMatchObject({ ruleId: "warm-light", score: 2 });
    expect(get("#reveal").disabled).toBe(false);
    expect(calls).not.toContain("/api/studies/item/report");
    get("#reveal").click();
    await ready();
    expect(get("#report").textContent).toContain("Закрытый текст");
    get("#slots summary").click();
    await vi.waitFor(() => expect(get("[name=edgeNote]")?.disabled).toBe(true));
    expect(get("[name=edgeNote]").value).toBe("Край чистый");
    expect(get("[name=ruleScores-warm-light]").value).toBe("2");
  } finally {
    window.close();
  }
});
