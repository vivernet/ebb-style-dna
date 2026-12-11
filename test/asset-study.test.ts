import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import sharp from "sharp";
import { afterEach, describe, expect, it, vi } from "vitest";
import sample from "../examples/matte-enamel/passport-and-briefs.json" with { type: "json" };
import { assetStudyRatingSchema, prepareAssetStudy } from "../src/asset-study.js";
import { EditorStore } from "../src/editor-store.js";
import { createExecutionManifest, enqueueExecution, importExecutionResponse, canonicalJson, sha256 } from "../src/execution.js";
import { createHandoff } from "../src/operations.js";
import { stylePassportSchema } from "../src/style.js";
import { startEditorServer } from "../src/editor-service.js";

/** Временные каталоги баз и ассетов, которые очищаются после каждого теста. */
const temporaryDirectories: string[] = [];

/** Создаёт 8 брифов с двумя разными игровыми объектами каждой категории. */
const makeEightBriefs = () => {
  const briefs = sample.briefs.flatMap((brief, index) => [
    { ...brief, id: `${brief.id}-a`, subject: `${brief.subject} — объект A`, profile: { format: "PNG", width: brief.profile.width, height: brief.profile.height, background: brief.profile.background } },
    { ...brief, id: `${brief.id}-b`, subject: `${brief.subject} — объект B`, profile: { format: "WebP", width: brief.profile.width, height: brief.profile.height, background: brief.profile.background } },
  ]);
  return stylePassportSchema.parse({ ...sample, styleId: `study-${randomUUID()}`, briefs });
};

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe("слепое исследование ассетов", () => {
  it("готовит чистые синтетические handoff пакеты по четырём категориям без референсов и автора", () => {
    const passport = makeEightBriefs();
    const categories = ["symbol", "character", "environment", "ui"] as const;
    for (const [index, category] of categories.entries()) {
      const brief = passport.briefs.find(
        /** Выбирает тестовый бриф указанной категории. */
        (item) => item.category === category,
      )!;
      const assignment = JSON.parse(createHandoff({
        ...passport,
        briefs: passport.briefs.map(
          /** Подменяет предмет только выбранного тестового брифа. */
          (item) => item.id === brief.id
            ? { ...item, subject: `Синтетический объект ${index + 1} для категории ${category}` }
            : item,
        ),
      }, brief.id)) as { brief: { subject: string; category: string }; references?: unknown; author?: unknown };
      expect(assignment.brief.subject).toContain("Синтетический объект");
      expect(assignment.brief.category).toBe(category);
      expect(assignment).not.toHaveProperty("references");
      expect(assignment).not.toHaveProperty("author");
    }
  });

  it("требует записать осмотр края на обоих фонах и масштабах до сохранения рейтинга", () => {
    expect(() => assetStudyRatingSchema.parse({
      technicalStatus: "pass", edgeNote: "  ", briefScores: [], ruleScores: [],
      artisticDecision: "suitable", artisticNote: "Готово.",
    })).toThrow();
  });

  it("готовит сбалансированные 48 слотов, не запуская внешние вызовы", async () => {
    const dataDirectory = await mkdtemp(join(tmpdir(), "ebb-plan5-study-"));
    temporaryDirectories.push(dataDirectory);
    const passport = makeEightBriefs();
    const store = new EditorStore(dataDirectory);
    const created = store.createStyle(passport.styleId, passport);
    const approved = store.approveRevision(passport.styleId, created.revision, created.version);
    const cases = passport.briefs.map((brief, index) => ({
      caseId: `case-${index + 1}`,
      briefId: brief.id,
      shortStylePrompt: "Мягкий свет и округлые формы.",
      freeStyleDescription: "Матовая эмаль, мягкие блики и чёткий силуэт.",
    }));
    try {
      const { study, slotCount } = await prepareAssetStudy(store, { styleId: passport.styleId, revision: approved.revision, cases });
      const slots = store.listAssetStudySlots(study.id);
      expect(slotCount).toBe(48);
      expect(slots).toHaveLength(48);
      expect(new Set(slots.map((slot) => slot.sortOrder)).size).toBe(48);
      expect(slots.every((slot) => slot.status === "queued" && !store.isStudyExecutionRunnable(slot.attemptId))).toBe(true);
      const passportSlot = slots.find((slot) => slot.condition === "passport")!;
      const passportBrief = passport.briefs.find((brief) => brief.id === passportSlot.briefId)!;
      expect(passportSlot.prompt.split(passportBrief.subject).length - 1).toBe(1);
      for (const category of ["symbol", "character", "environment", "ui"] as const) {
        const categorySlots = slots.filter((slot) => slot.category === category);
        expect(new Set(categorySlots.map((slot) => slot.caseId)).size).toBe(2);
        for (const condition of ["short-prompt", "free-description", "passport"] as const) {
          expect(categorySlots.filter((slot) => slot.condition === condition)).toHaveLength(4);
        }
      }
      expect(() => store.revealAssetStudy(study.id)).toThrow("Сначала оцените доступные результаты");
      const server = await startEditorServer({ dataDirectory, port: 0 });
      try {
        const baseUrl = `http://127.0.0.1:${server.port}`;
        const page = await fetch(`${baseUrl}/studies`);
        const html = await page.text();
        const token = html.match(/const token="([^"]+)"/u)?.[1];
        expect(token).toBeTruthy();
        const headers = { "x-ebb-token": token as string, origin: baseUrl };
        const blindResponse = await fetch(`${baseUrl}/api/studies/${study.id}/blind`, { headers });
        const blindPayload = await blindResponse.json() as { slots: Array<Record<string, unknown>> };
        const blindText = JSON.stringify(blindPayload);
        expect(blindResponse.status).toBe(200);
        const blindSlots = blindPayload.slots as Array<Record<string, unknown> & { acceptanceCriteria?: string[] }>;
        expect(blindSlots.some((slot) => (slot.acceptanceCriteria?.length ?? 0) > 1)).toBe(true);
        expect(blindText).not.toContain("short-prompt");
        expect(blindText).not.toContain("free-description");
        expect(blindText).not.toContain("passport");
        expect(blindText).not.toContain("Стилевое описание:");
        const detailsResponse = await fetch(`${baseUrl}/api/styles/${passport.styleId}`, { headers });
        const details = await detailsResponse.json() as { executionAttempts: unknown[] };
        expect(details.executionAttempts).toHaveLength(0);
        const hiddenAttempt = await fetch(`${baseUrl}/api/executions/${slots[0]!.attemptId}`, { headers });
        expect(hiddenAttempt.status).toBe(404);
      } finally {
        await server.close();
      }
    } finally {
      store.close();
    }
  });

  it("сверяет попытку после перезапуска только через слепой ID", async () => {
    const dataDirectory = await mkdtemp(join(tmpdir(), "ebb-plan5-reconcile-"));
    temporaryDirectories.push(dataDirectory);
    const passport = makeEightBriefs();
    const store = new EditorStore(dataDirectory);
    const created = store.createStyle(passport.styleId, passport);
    const approved = store.approveRevision(passport.styleId, created.revision, created.version);
    const cases = passport.briefs.map((brief, index) => ({
      caseId: `recover-${index + 1}`, briefId: brief.id,
      shortStylePrompt: "Тёплый свет.", freeStyleDescription: "Матовая эмаль и чёткий силуэт.",
    }));
    const { study } = await prepareAssetStudy(store, { styleId: passport.styleId, revision: approved.revision, cases });
    const studySlots = store.listAssetStudySlots(study.id);
    const slot = studySlots[0]!;
    const blockedSlot = studySlots[1]!;
    const expected = (store.getExecutionAttempt(slot.attemptId)?.manifest as { expected: { width: number; height: number; alpha?: boolean } }).expected;
    const attempt = store.getExecutionAttempt(slot.attemptId)!;
    store.authorizeAssetStudy(study.id);
    store.updateExecutionAttempt(slot.attemptId, "needs-reconciliation", { providerResponseId: "resp_masked" });
    store.updateExecutionAttempt(blockedSlot.attemptId, "needs-reconciliation");
    const rgba = Buffer.alloc(expected.width * expected.height * 4);
    if (!expected.alpha) rgba.fill(255);
    const center = ((Math.floor(expected.height / 2) * expected.width) + Math.floor(expected.width / 2)) * 4;
    rgba[center] = 220;
    rgba[center + 1] = 90;
    rgba[center + 2] = 40;
    rgba[center + 3] = 255;
    const png = await sharp(rgba, { raw: { width: expected.width, height: expected.height, channels: 4 } }).png().toBuffer();
    const previousKey = process.env.OPENAI_API_KEY;
    process.env.OPENAI_API_KEY = "synthetic-test-key";
    const nativeFetch = globalThis.fetch;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes("api.openai.com/v1/responses/resp_masked")) {
        return new Response(JSON.stringify({
          id: "resp_masked", status: "completed", output: [{ type: "image_generation_call", result: png.toString("base64") }],
        }), { status: 200, headers: { "content-type": "application/json" } });
      }
      return nativeFetch(input, init);
    });
    try {
      const server = await startEditorServer({ dataDirectory, port: 0 });
      try {
        const baseUrl = `http://127.0.0.1:${server.port}`;
        const page = await fetch(`${baseUrl}/studies`);
        const html = await page.text();
        const token = html.match(/const token="([^"]+)"/u)?.[1];
        const headers = { "x-ebb-token": token as string, origin: baseUrl, "content-type": "application/json" };
        /** Согласие на синтетический ключ для тестового запроса сверки. */
        const consent = await fetch(`${baseUrl}/api/credentials/environment-consent`, {
          method: "POST", headers, body: JSON.stringify({ confirm: true }),
        });
        expect(consent.status).toBe(200);
        const response = await fetch(`${baseUrl}/api/studies/${study.id}/reconcile/${slot.blindId}`, {
          method: "POST", headers, body: "{}",
        });
        const payload = await response.json() as { status?: string };
        expect(response.status).toBe(200);
        expect(payload).toEqual({ status: "succeeded" });
        const blocked = await fetch(`${baseUrl}/api/studies/${study.id}/block/${blockedSlot.blindId}`, {
          method: "POST", headers, body: JSON.stringify({ confirmBlock: true }),
        });
        expect(blocked.status).toBe(200);
        const blind = await fetch(`${baseUrl}/api/studies/${study.id}/blind`, { headers });
        const blindPayload = await blind.json() as { slots: Array<{ blindId: string; status: string }> };
        const blindText = JSON.stringify(blindPayload);
        expect(blindPayload.slots.find((item) => item.blindId === blockedSlot.blindId)?.status).toBe("blocked");
        expect(blindText).not.toContain("passport");
        expect(blindText).not.toContain(attempt.attemptId);
      } finally {
        await server.close();
      }
    } finally {
      vi.unstubAllGlobals();
      if (previousKey === undefined) delete process.env.OPENAI_API_KEY;
      else process.env.OPENAI_API_KEY = previousKey;
      store.close();
    }
  });

  it("мигрирует базу plan-4 без потери PNG результата и повторов", async () => {
    const dataDirectory = await mkdtemp(join(tmpdir(), "ebb-plan5-migration-"));
    temporaryDirectories.push(dataDirectory);
    const passport = stylePassportSchema.parse({ ...sample, styleId: `migration-${randomUUID()}` });
    const store = new EditorStore(dataDirectory);
    const created = store.createStyle(passport.styleId, passport);
    const approved = store.approveRevision(passport.styleId, created.revision, created.version);
    const brief = passport.briefs[0]!;
    const job = store.createJob(passport.styleId, approved.revision, brief.id);
    const manifest = createExecutionManifest({
      jobId: job.id,
      styleId: passport.styleId,
      revision: approved.revision,
      passportVersion: approved.version,
      operation: "generation",
      briefId: brief.id,
      prompt: "Создай непрозрачный тестовый квадрат.",
      inputs: [],
      expected: { format: "image/png", width: 8, height: 8, alpha: false },
    });
    try {
      await enqueueExecution(store, manifest, "agent");
      expect(store.claimAgentAttempt(manifest.attemptId)).toBe(true);
      const png = await sharp({ create: { width: 8, height: 8, channels: 4, background: { r: 40, g: 80, b: 120, alpha: 1 } } }).png().toBuffer();
      const accepted = await importExecutionResponse(store, dataDirectory, {
        jobId: manifest.jobId,
        attemptId: manifest.attemptId,
        manifestSha256: sha256(canonicalJson(manifest)),
        provider: "fixture:plan4",
        assets: [{ filename: "original.png", dataBase64: png.toString("base64"), sha256: sha256(png), mimeType: "image/png" }],
        completedAt: new Date().toISOString(),
      });
      const savedAsset = (accepted.result as { assets: Array<{ path: string; sha256: string }> }).assets[0]!;
      store.close();

      const legacyDatabase = new DatabaseSync(join(dataDirectory, "editor.sqlite"));
      legacyDatabase.exec("DROP TABLE study_events; DROP TABLE study_ratings; DROP TABLE study_slots; DROP TABLE asset_studies; DROP TABLE schema_migrations;");
      legacyDatabase.close();

      const migrated = new EditorStore(dataDirectory);
      const migratedAttempt = migrated.getExecutionAttempt(manifest.attemptId);
      expect(migrated.getRevision(passport.styleId, approved.revision)?.passport.styleId).toBe(passport.styleId);
      expect(migrated.getJob(job.id)?.sha256).toBe(job.sha256);
      expect(migratedAttempt?.status).toBe("succeeded");
      expect(sha256(await readFile(savedAsset.path))).toBe(savedAsset.sha256);
      migrated.close();

      const reopened = new EditorStore(dataDirectory);
      expect(reopened.getExecutionAttempt(manifest.attemptId)?.status).toBe("succeeded");
      const database = new DatabaseSync(join(dataDirectory, "editor.sqlite"));
      const versionRows = database.prepare("SELECT COUNT(*) AS count FROM schema_migrations WHERE version=1").get() as unknown as { count: number };
      expect(versionRows.count).toBe(1);
      database.close();
      reopened.close();
    } finally {
      try { store.close(); } catch { /* Хранилище уже закрыто после проверки первого снимка. */ }
    }
  });
});
