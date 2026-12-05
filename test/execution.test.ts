import { createHash, randomUUID } from "node:crypto";
import { access, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { createServer } from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import sample from "../examples/matte-enamel/passport-and-briefs.json" with { type: "json" };
import { EditorStore } from "../src/editor-store.js";
import { canonicalJson, enqueueExecution, importExecutionResponse, recoverInterruptedExecutions, sha256 } from "../src/execution.js";
import { extractResponseText, reconcileOpenAiAttempt, runOpenAiAttempt } from "../src/openai-adapter.js";
import { stylePassportSchema } from "../src/style.js";
import { startEditorServer } from "../src/editor-service.js";

/** Каталоги временных баз, удаляемые после каждого набора проверок. */
const temporaryDirectories: string[] = [];

/** Создаёт PNG с прозрачными углами и видимым синтетическим силуэтом. */
const makeTransparentTestPng = async (width: number, height: number): Promise<Buffer> => {
  const pixels = Buffer.alloc(width * height * 4);
  const left = Math.max(1, Math.floor(width / 4));
  const top = Math.max(1, Math.floor(height / 4));
  const right = Math.min(width - 2, Math.ceil(width * 3 / 4));
  const bottom = Math.min(height - 2, Math.ceil(height * 3 / 4));
  for (let y = top; y <= bottom; y += 1) {
    for (let x = left; x <= right; x += 1) {
      const offset = (y * width + x) * 4;
      pixels[offset] = 12;
      pixels[offset + 1] = 34;
      pixels[offset + 2] = 56;
      pixels[offset + 3] = 255;
    }
  }
  return sharp(pixels, { raw: { width, height, channels: 4 } }).png().toBuffer();
};

/** Удаляет базы SQLite и синтетические файлы после теста. */
afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe("очередь исполнения plan-4", () => {
  it("читает текст из вложенного Responses API message.content", () => {
    expect(extractResponseText({ output: [{ type: "message", content: [{ type: "output_text", text: "наблюдения" }] }] }))
      .toBe("наблюдения");
  });

  it("делает отмену compare-and-set, сверяет режим импорта и удаляет незаписанные PNG", async () => {
    const dataDirectory = await mkdtemp(join(tmpdir(), "ebb-plan4-atomic-"));
    temporaryDirectories.push(dataDirectory);
    const passport = stylePassportSchema.parse({ ...sample, styleId: `atomic-${randomUUID()}` });
    const store = new EditorStore(dataDirectory);
    const created = store.createStyle(passport.styleId, passport);
    const approved = store.approveRevision(passport.styleId, created.revision, created.version);
    const makeAttempt = async (mode: "agent" | "openai") => {
      const job = store.createJob(passport.styleId, approved.revision, passport.briefs[0]!.id);
      const manifest = {
        manifestVersion: 1 as const, jobId: job.id, attemptId: randomUUID(), styleId: passport.styleId,
        revision: approved.revision, passportVersion: approved.version, operation: "generation" as const,
        briefId: passport.briefs[0]!.id, prompt: "Сгенерируй контрольный PNG", inputs: [],
        expected: { format: "image/png" as const, width: 8, height: 8 }, createdAt: new Date().toISOString(),
      };
      return { manifest, attempt: await enqueueExecution(store, manifest, mode) };
    };
    try {
      const running = await makeAttempt("agent");
      expect(store.claimAgentAttempt(running.attempt.attemptId)).toBe(true);
      expect(store.cancelQueuedExecutionAttempt(running.attempt.attemptId)).toBe(false);
      expect(store.getExecutionAttempt(running.attempt.attemptId)?.status).toBe("running");

      const cancelled = await makeAttempt("agent");
      expect(store.cancelQueuedExecutionAttempt(cancelled.attempt.attemptId)).toBe(true);
      expect(store.cancelQueuedExecutionAttempt(cancelled.attempt.attemptId)).toBe(false);

      const openAi = await makeAttempt("openai");
      const invalidResponse = {
        jobId: openAi.manifest.jobId, attemptId: openAi.manifest.attemptId,
        manifestSha256: sha256(canonicalJson(openAi.manifest)), provider: "fixture:forged",
        assets: [], text: "подделка", completedAt: new Date().toISOString(),
      };
      await expect(importExecutionResponse(store, dataDirectory, invalidResponse))
        .rejects.toThrow("Попытка OpenAI принимает только ответ");
      await expect(importExecutionResponse(store, dataDirectory, {
        ...invalidResponse,
        provider: "openai:responses",
        providerResponseId: "resp_forged",
      })).rejects.toThrow("ID ответа OpenAI не совпадает с сохранённым внешним вызовом");

      const failed = await makeAttempt("agent");
      expect(store.failExecutionAttempt(failed.attempt.attemptId, "synthetic failure")).toBe(true);
      const image = await sharp({ create: { width: 8, height: 8, channels: 4, background: "#203040" } }).png().toBuffer();
      const filePath = join(dataDirectory, "results", failed.manifest.attemptId, "orphan.png");
      const failedResponse = {
        jobId: failed.manifest.jobId, attemptId: failed.manifest.attemptId,
        manifestSha256: sha256(canonicalJson(failed.manifest)), provider: "fixture:test",
        assets: [{ filename: "orphan.png", dataBase64: image.toString("base64"), sha256: sha256(image), mimeType: "image/png" }],
        completedAt: new Date().toISOString(),
      };
      await expect(importExecutionResponse(store, dataDirectory, failedResponse)).rejects.toThrow("со статусом failed");
      await expect(access(filePath)).rejects.toThrow();

      await mkdir(join(dataDirectory, "results", running.manifest.attemptId), { recursive: true });
      await writeFile(join(dataDirectory, "results", running.manifest.attemptId, "crash-orphan.png"), image);
      await recoverInterruptedExecutions(store, dataDirectory);
      await expect(access(join(dataDirectory, "results", running.manifest.attemptId, "crash-orphan.png"))).rejects.toThrow();
      expect(store.getExecutionAttempt(running.attempt.attemptId)?.status).toBe("needs-reconciliation");
    } finally {
      store.close();
    }
  });

  it("фиксирует отказ обработки изображения OpenAI и сохраняет ID ответа", async () => {
    const dataDirectory = await mkdtemp(join(tmpdir(), "ebb-plan4-openai-image-error-"));
    temporaryDirectories.push(dataDirectory);
    const passport = stylePassportSchema.parse({ ...sample, styleId: `openai-image-${randomUUID()}` });
    const store = new EditorStore(dataDirectory);
    const created = store.createStyle(passport.styleId, passport);
    const approved = store.approveRevision(passport.styleId, created.revision, created.version);
    const brief = passport.briefs[0]!;
    const job = store.createJob(passport.styleId, approved.revision, brief.id);
    const manifest = {
      manifestVersion: 1 as const, jobId: job.id, attemptId: randomUUID(), styleId: passport.styleId,
      revision: approved.revision, passportVersion: approved.version, operation: "generation" as const,
      briefId: brief.id, prompt: "Сгенерируй PNG", inputs: [],
      expected: { format: "image/png" as const }, createdAt: new Date().toISOString(),
    };
    try {
      const attempt = await enqueueExecution(store, manifest, "openai");
      vi.stubEnv("OPENAI_API_KEY", "synthetic-test-key");
      vi.stubGlobal("fetch", async () => new Response(JSON.stringify({
        id: "resp_synthetic", output: [{ type: "image_generation_call", result: "bm90LWEtcG5n" }],
      }), { status: 200, headers: { "content-type": "application/json" } }));
      await expect(runOpenAiAttempt(store, dataDirectory, attempt)).rejects.toThrow();
      const stored = store.getExecutionAttempt(attempt.attemptId);
      expect(stored?.status).toBe("failed");
      expect(stored?.providerResponseId).toBe("resp_synthetic");
      expect(stored?.errorMessage).toBeTruthy();
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
      store.close();
    }
  });

  it("фиксирует отказ декодирования PNG при повторной сверке OpenAI", async () => {
    const dataDirectory = await mkdtemp(join(tmpdir(), "ebb-plan4-openai-reconcile-error-"));
    temporaryDirectories.push(dataDirectory);
    const passport = stylePassportSchema.parse({ ...sample, styleId: `openai-reconcile-${randomUUID()}` });
    const store = new EditorStore(dataDirectory);
    const created = store.createStyle(passport.styleId, passport);
    const approved = store.approveRevision(passport.styleId, created.revision, created.version);
    const brief = passport.briefs[0]!;
    const job = store.createJob(passport.styleId, approved.revision, brief.id);
    const manifest = {
      manifestVersion: 1 as const, jobId: job.id, attemptId: randomUUID(), styleId: passport.styleId,
      revision: approved.revision, passportVersion: approved.version, operation: "generation" as const,
      briefId: brief.id, prompt: "Сверь PNG", inputs: [],
      expected: { format: "image/png" as const }, createdAt: new Date().toISOString(),
    };
    try {
      const attempt = await enqueueExecution(store, manifest, "openai");
      vi.stubEnv("OPENAI_API_KEY", "synthetic-test-key");
      store.updateExecutionAttempt(attempt.attemptId, "needs-reconciliation", { providerResponseId: "resp_reconcile" });
      vi.stubGlobal("fetch", async () => new Response(JSON.stringify({
        id: "resp_reconcile", status: "completed", output: [{ type: "image_generation_call", result: "bm90LWEtcG5n" }],
      }), { status: 200, headers: { "content-type": "application/json" } }));
      await expect(reconcileOpenAiAttempt(store, dataDirectory, store.getExecutionAttempt(attempt.attemptId)!)).rejects.toThrow();
      const stored = store.getExecutionAttempt(attempt.attemptId);
      expect(stored?.status).toBe("failed");
      expect(stored?.providerResponseId).toBe("resp_reconcile");
      expect(stored?.errorMessage).toBeTruthy();
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
      store.close();
    }
  });

  it("выполняет создание и импорт ответа через HTTP API редактора", async () => {
    const dataDirectory = await mkdtemp(join(tmpdir(), "ebb-plan4-http-"));
    temporaryDirectories.push(dataDirectory);
    const reservation = createServer();
    await new Promise<void>((resolve) => reservation.listen(0, "127.0.0.1", resolve));
    const address = reservation.address();
    if (!address || typeof address === "string") throw new Error("Не удалось выбрать тестовый порт");
    const port = address.port;
    await new Promise<void>((resolve, reject) => reservation.close((error) => error ? reject(error) : resolve()));
    const server = await startEditorServer({ dataDirectory, port });
    const origin = `http://127.0.0.1:${port}`;
    try {
      const page = await fetch(origin);
      const html = await page.text();
      const token = html.match(/const token = "([a-f0-9]+)";/u)?.[1];
      if (!token) throw new Error("Локальная сессия не выдала токен");
      const call = async (path: string, method = "GET", body?: unknown) => fetch(`${origin}${path}`, {
        method,
        headers: { origin, "x-ebb-token": token, ...(body ? { "content-type": "application/json" } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      const createdResponse = await call("/api/styles", "POST", { styleId: `http-${randomUUID()}`, category: "symbol", subject: "HTTP fixture" });
      expect(createdResponse.status).toBe(201);
      const created = await createdResponse.json() as { revision: { styleId: string; revision: number; version: number; passport: { briefs: Array<{ id: string }> } } };
      const styleId = created.revision.styleId;
      await call(`/api/styles/${encodeURIComponent(styleId)}/approve`, "POST", { revision: created.revision.revision, baseVersion: created.revision.version });
      const jobResponse = await call(`/api/styles/${encodeURIComponent(styleId)}/jobs`, "POST", { revision: 1, briefId: created.revision.passport.briefs[0]!.id, mode: "agent" });
      const job = await jobResponse.json() as { job: { id: string }; attempt: { attemptId: string }; manifest: Record<string, unknown> };
      const started = await call(`/api/executions/${job.attempt.attemptId}/start`, "POST", {});
      expect(started.status).toBe(200);
      const png = await makeTransparentTestPng(512, 512);
      const response = {
        jobId: job.job.id,
        attemptId: job.attempt.attemptId,
        manifestSha256: sha256(canonicalJson(job.manifest)),
        provider: "fixture:http",
        assets: [{ filename: "http-result.png", dataBase64: png.toString("base64"), sha256: sha256(png), mimeType: "image/png" }],
        completedAt: new Date().toISOString(),
      };
      const imported = await call(`/api/executions/${job.attempt.attemptId}/import`, "POST", response);
      expect(imported.status).toBe(200);
      const result = await call(`/api/executions/${job.attempt.attemptId}/assets/http-result.png`);
      expect(result.headers.get("content-type")).toBe("image/png");
      expect(Buffer.from(await result.arrayBuffer())).toEqual(png);
    } finally {
      await server.close();
    }
  });

  it("принимает один PNG ответ идемпотентно и отклоняет другой ответ той же попытки", async () => {
    const dataDirectory = await mkdtemp(join(tmpdir(), "ebb-plan4-"));
    temporaryDirectories.push(dataDirectory);
    const passport = stylePassportSchema.parse({ ...sample, styleId: `execution-${randomUUID()}` });
    const store = new EditorStore(dataDirectory);
    const created = store.createStyle(passport.styleId, passport);
    const approved = store.approveRevision(passport.styleId, created.revision, created.version);
    const job = store.createJob(passport.styleId, approved.revision, passport.briefs[0]!.id);
    const manifest = {
      manifestVersion: 1 as const,
      jobId: job.id,
      attemptId: randomUUID(),
      styleId: passport.styleId,
      revision: approved.revision,
      passportVersion: approved.version,
      operation: "generation" as const,
      briefId: passport.briefs[0]!.id,
      prompt: "Синтетический контрольный PNG",
      inputs: [],
      expected: { format: "image/png" as const, width: 8, height: 8, alpha: true },
      createdAt: new Date().toISOString(),
    };
    const attempt = await enqueueExecution(store, manifest, "agent");
    expect((await enqueueExecution(store, manifest, "agent")).attemptId).toBe(attempt.attemptId);
    const imageBytes = await makeTransparentTestPng(8, 8);
    const response = {
      jobId: job.id,
      attemptId: attempt.attemptId,
      manifestSha256: sha256(canonicalJson(manifest)),
      provider: "fixture:plan-4",
      text: "PNG готов",
      assets: [{ filename: "result.png", dataBase64: imageBytes.toString("base64"), sha256: createHash("sha256").update(imageBytes).digest("hex"), mimeType: "image/png" as const }],
      completedAt: new Date().toISOString(),
    };
    const accepted = await importExecutionResponse(store, dataDirectory, response);
    const repeated = await importExecutionResponse(store, dataDirectory, response);
    expect(accepted.status).toBe("succeeded");
    expect(repeated.attemptId).toBe(accepted.attemptId);
    expect(repeated.result).toEqual(accepted.result);
    await expect(importExecutionResponse(store, dataDirectory, { ...response, text: "другой результат" }))
      .rejects.toThrow("Для этой попытки уже принят другой ответ");
    expect(store.getExecutionAttempt(attempt.attemptId)?.status).toBe("succeeded");

    const webpJob = store.createJob(passport.styleId, approved.revision, passport.briefs[0]!.id);
    const webpManifest = {
      ...manifest, jobId: webpJob.id, attemptId: randomUUID(), expected: { format: "image/webp" as const, width: 8, height: 8, alpha: true },
    };
    const webpAttempt = await enqueueExecution(store, webpManifest, "agent");
    const webpBytes = await sharp(imageBytes).webp({ lossless: true }).toBuffer();
    await expect(importExecutionResponse(store, dataDirectory, {
      jobId: webpJob.id,
      attemptId: webpAttempt.attemptId,
      manifestSha256: sha256(canonicalJson(webpManifest)),
      provider: "fixture:extension-mismatch",
      assets: [{ filename: "result.png", dataBase64: webpBytes.toString("base64"), sha256: sha256(webpBytes), mimeType: "image/webp" }],
      completedAt: new Date().toISOString(),
    })).rejects.toThrow("Расширение файла result.png не совпадает с MIME-типом image/webp");
    store.close();
  });

  it("не доверяет самозаявленному разрешению и сверяет запуск по каталогу", async () => {
    const dataDirectory = await mkdtemp(join(tmpdir(), "ebb-plan4-permissions-"));
    temporaryDirectories.push(dataDirectory);
    const passport = stylePassportSchema.parse({ ...sample, styleId: `permissions-${randomUUID()}` });
    const store = new EditorStore(dataDirectory);
    const created = store.createStyle(passport.styleId, passport);
    const approved = store.approveRevision(passport.styleId, created.revision, created.version);
    const job = store.createJob(passport.styleId, approved.revision, passport.briefs[0]!.id);
    const sourceBytes = Buffer.from("поддельный исходник");
    const manifest = {
      manifestVersion: 1 as const,
      jobId: job.id,
      attemptId: randomUUID(),
      styleId: passport.styleId,
      revision: approved.revision,
      passportVersion: approved.version,
      operation: "analysis" as const,
      briefId: passport.briefs[0]!.id,
      prompt: "Анализировать изображение",
      inputs: [{ id: "forged-reference", mimeType: "image/png" as const, dataBase64: sourceBytes.toString("base64"), sha256: sha256(sourceBytes), recipient: "openai:responses", transferAllowed: true as const }],
      expected: { format: "image/png" as const },
      createdAt: new Date().toISOString(),
    };
    await expect(enqueueExecution(store, manifest, "openai", "openai:responses", dataDirectory))
      .rejects.toThrow("Каталог источников не относится к выбранному стилю");
    expect(store.getExecutionAttempt(manifest.attemptId)).toBeNull();
    const queued = await enqueueExecution(store, {
      ...manifest,
      attemptId: randomUUID(),
      operation: "generation",
      inputs: [],
    }, "openai", undefined, dataDirectory);
    expect(store.claimOpenAiAttempt(queued.attemptId)).toBe(true);
    expect(store.claimOpenAiAttempt(queued.attemptId)).toBe(false);
    await expect(runOpenAiAttempt(store, dataDirectory, queued)).rejects.toThrow("повторный вызов запрещён");
    expect(passport.briefs[0]!.sourceEditAllowed).toBe(false);
    store.close();
  });

  it("разрешает анализ и правку только через файл из локального каталога и разрешённый бриф", async () => {
    const projectRoot = await mkdtemp(join(tmpdir(), "ebb-plan4-catalog-"));
    temporaryDirectories.push(projectRoot);
    const styleId = `trusted-${randomUUID()}`;
    const passport = stylePassportSchema.parse({
      ...sample,
      styleId,
      briefs: [{ ...sample.briefs[0]!, sourceEditAllowed: true }],
    });
    const imageBytes = await sharp({ create: { width: 4, height: 4, channels: 4, background: { r: 80, g: 90, b: 100, alpha: 1 } } }).png().toBuffer();
    const sourcePath = join(projectRoot, "source.png");
    await writeFile(sourcePath, imageBytes);
    await mkdir(join(projectRoot, ".ebb-style-dna"), { recursive: true });
    await writeFile(join(projectRoot, ".ebb-style-dna", "reference-catalog.json"), JSON.stringify({
      schemaVersion: "1.0", styleId, reservedSubject: "fixture", references: [{
        id: "registered-source", sha256: sha256(imageBytes), sourcePath, mimeType: "image/png", width: 4, height: 4,
        hasAlpha: false, colors: [], category: "symbol", subject: "fixture", origin: "synthetic", usageTerms: "allowed", externalAnalysisAllowed: true,
      }],
    }));
    await mkdir(join(projectRoot, "data"), { recursive: true });
    const store = new EditorStore(join(projectRoot, "data"));
    const created = store.createStyle(styleId, passport);
    const approved = store.approveRevision(styleId, created.revision, created.version);
    const job = store.createJob(styleId, approved.revision, passport.briefs[0]!.id);
    const input = { id: "registered-source", mimeType: "image/png" as const, dataBase64: imageBytes.toString("base64"), sha256: sha256(imageBytes), recipient: "openai", transferAllowed: true as const };
    const makeManifest = (operation: "analysis" | "edit") => ({
      manifestVersion: 1 as const, jobId: job.id, attemptId: randomUUID(), styleId, revision: approved.revision,
      passportVersion: approved.version, operation, briefId: passport.briefs[0]!.id, prompt: "Проверь синтетический источник",
      inputs: [input], expected: { format: "image/png" as const }, createdAt: new Date().toISOString(),
    });
    const analysis = await enqueueExecution(store, makeManifest("analysis"), "agent", "openai", projectRoot);
    const edit = await enqueueExecution(store, makeManifest("edit"), "agent", "openai", projectRoot);
    expect(analysis.status).toBe("queued");
    expect(edit.status).toBe("queued");
    expect(store.claimAgentAttempt(analysis.attemptId)).toBe(true);
    expect(store.claimAgentAttempt(analysis.attemptId)).toBe(false);
    expect(store.failExecutionAttempt(edit.attemptId, "synthetic failure")).toBe(true);
    expect(store.getExecutionAttempt(edit.attemptId)?.status).toBe("failed");
    store.close();
  });
});
