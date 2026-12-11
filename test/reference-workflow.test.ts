import { cp, mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { analyzeReferenceCatalog, createReferenceDraft } from "../src/reference-analysis.js";
import { importReferenceManifest, readReferenceCatalog } from "../src/reference-catalog.js";

/** Временные корни проектов, используемые только изолированными тестами. */
const temporaryRoots: string[] = [];

/** Создаёт проект с синтетическими изображениями за пределами корня проекта. */
const createFixtureProject = async () => {
  const testRoot = await mkdtemp(join(tmpdir(), "ebb-plan2-"));
  temporaryRoots.push(testRoot);
  const projectRoot = join(testRoot, "project");
  const sourceRoot = join(testRoot, "external-references");
  await mkdir(join(projectRoot, "examples", "plan-2"), { recursive: true });
  await mkdir(join(sourceRoot, "references"), { recursive: true });
  await cp(resolve("examples/plan-2/visual-observations.json"), join(projectRoot, "examples", "plan-2", "visual-observations.json"));
  await cp(resolve("examples/matte-enamel/passport-and-briefs.json"), join(projectRoot, "manual-passport.json"));
  const exampleRoot = dirname(fileURLToPath(new URL("../examples/plan-2/manifest.json", import.meta.url)));
  const manifest = JSON.parse(await readFile(join(exampleRoot, "manifest.json"), "utf8")) as {
    styleId: string;
    reservedSubject: string;
    references: Array<Record<string, unknown> & { path: string }>;
  };
  for (const reference of manifest.references) {
    const name = reference.path.split("/").at(-1) as string;
    await cp(join(exampleRoot, reference.path), join(sourceRoot, "references", name));
    reference.path = `references/${name}`;
  }
  const manifestPath = join(sourceRoot, "manifest.json");
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  return { projectRoot, sourceRoot, manifestPath };
};

/** Удаляет все временные каталоги после завершения набора тестов. */
afterEach(async () => {
  await Promise.all(temporaryRoots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("цикл анализа референсов plan-2", () => {
  /** Проверяет импорт извне проекта, измерения и идемпотентность SHA-256. */
  it("регистрирует внешние файлы и возвращает прежние ID при повторе", async () => {
    const { projectRoot, sourceRoot, manifestPath } = await createFixtureProject();
    const first = await importReferenceManifest(manifestPath, projectRoot);
    const catalog = await readReferenceCatalog(projectRoot);
    const second = await importReferenceManifest(manifestPath, projectRoot);

    expect(first.referenceCount).toBe(3);
    expect(first.addedIds).toHaveLength(3);
    expect(second.addedIds).toEqual([]);
    expect(second.duplicateIds.sort()).toEqual(first.addedIds.slice().sort());
    expect(second.referenceCount).toBe(3);
    const canonicalSourceRoot = await realpath(sourceRoot);
    expect(catalog.references.every((reference) => {
      const sourceRelative = relative(canonicalSourceRoot, reference.sourcePath);
      return sourceRelative !== ".." && !sourceRelative.startsWith(`..${sep}`) && !isAbsolute(sourceRelative);
    })).toBe(true);
    expect(catalog.references.every((reference) => reference.width > 0 && reference.height > 0)).toBe(true);
    expect(catalog.references.every((reference) => reference.colors.length > 0)).toBe(true);
  });

  /** Проверяет fallback на module-relative fixture из поставки без checkout. */
  it("читает fixture из runtime-пути, когда в рабочем каталоге нет примера",
    /** Проверяет доступность fixture вне рабочего каталога приложения. */
    async () => {
    /** Изолированный каталог и manifest для тестового проекта. */
    const { projectRoot, manifestPath } = await createFixtureProject();
    /** Результат импорта синтетического набора в проект. */
    const imported = await importReferenceManifest(manifestPath, projectRoot);
    await rm(join(projectRoot, "examples/plan-2/visual-observations.json"));

    await analyzeReferenceCatalog(imported.catalogId, { analyzer: "fixture:plan-2" }, projectRoot);

    /** JSON-обмен, сформированный fallback fixture-анализатором. */
    const exchange = JSON.parse(await readFile(join(projectRoot, ".ebb-style-dna/analysis-exchange.json"), "utf8")) as {
      /** Версия подключённого синтетического анализатора. */
      analyzerVersion: string;
      /** Ответ с наблюдениями из встроенного fixture. */
      response: {
        /** Сгенерированные признаки стиля. */
        observations: unknown[];
      };
    };
    expect(exchange.analyzerVersion).toBe("fixture-plan-2.1");
    expect(exchange.response.observations).toHaveLength(7);
  });

  /** Проверяет черновик, конфликт света, основания, изоляцию приватных полей и ручной паспорт. */
  it("создаёт обоснованный черновик и сохраняет локальные сведения вне отчёта", async () => {
    const { projectRoot, manifestPath } = await createFixtureProject();
    const imported = await importReferenceManifest(manifestPath, projectRoot);
    await analyzeReferenceCatalog(imported.catalogId, { analyzer: "fixture:plan-2" }, projectRoot);
    const exchange = JSON.parse(await readFile(join(projectRoot, ".ebb-style-dna", "analysis-exchange.json"), "utf8")) as {
      catalogId: string;
      contractVersion: string;
      analyzerVersion: string;
      request: { references: unknown[] };
      response: { observations: unknown[] };
    };
    const originalPassport = await readFile(join(projectRoot, "manual-passport.json"), "utf8");
    const result = await createReferenceDraft(
      imported.catalogId,
      "manual-passport.json",
      "draft-output",
      projectRoot,
    );
    const draft = JSON.parse(await readFile(join(projectRoot, result.passportPath), "utf8")) as {
      styleId: string;
      revision: number;
      rules: Array<{ text: string }>;
    };
    const reportText = await readFile(join(projectRoot, result.reportPath), "utf8");
    const report = JSON.parse(reportText) as {
      conflicts: Array<{ feature: string; observationIds: string[]; referenceIds: string[] }>;
      comparison: Array<{ kind: string }>;
      proposedRules: Array<{ feature: string; status: string }>;
      notEstablishedCategories: string[];
      analysis: { analysisStatus: string };
    };
    const markdown = await readFile(join(projectRoot, result.markdownPath), "utf8");

    expect(draft.styleId).toBe("matte-enamel");
    expect(draft.revision).toBe(2);
    expect(draft.rules.some((rule) => rule.text.includes("Матовая эмаль"))).toBe(true);
    expect(report.conflicts).toHaveLength(1);
    expect(report.conflicts[0]?.feature).toBe("Основной блик");
    expect(report.conflicts[0]?.observationIds).toHaveLength(3);
    expect(report.conflicts[0]?.referenceIds).toHaveLength(3);
    expect(report.proposedRules.find((rule) => rule.feature === "Матовая эмаль")?.status).toBe("established");
    expect(report.proposedRules.find((rule) => rule.feature === "Орнамент предмета")?.status).toBe("hypothesis");
    expect(report.notEstablishedCategories).toContain("character");
    expect(report.analysis.analysisStatus).toBe("completed");
    expect(report.comparison.some((entry) => entry.kind === "conflict")).toBe(true);
    expect(report.comparison.some((entry) => entry.kind === "needs-review")).toBe(true);
    expect(exchange.catalogId).toBe(imported.catalogId);
    expect(exchange.contractVersion).toBe("1.0");
    expect(exchange.analyzerVersion).toBe("fixture-plan-2.1");
    expect(exchange.request.references).toHaveLength(3);
    expect(exchange.response.observations).toHaveLength(7);
    expect(reportText).not.toContain("sourcePath");
    expect(reportText).not.toContain("external-references");
    expect(reportText).not.toContain("usageTerms");
    expect(markdown).toContain("Сравнение с ручным паспортом");
    expect(await readFile(join(projectRoot, "manual-passport.json"), "utf8")).toBe(originalPassport);
  });

  /** Не сохраняет частично прочитанный манифест, если один из файлов не декодируется. */
  it("не создаёт каталог, если изображение в манифесте нечитаемо", async () => {
    const { projectRoot, sourceRoot, manifestPath } = await createFixtureProject();
    const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as {
      references: Array<{ path: string }>;
    };
    await writeFile(join(sourceRoot, "references", "broken.png"), "not an image");
    manifest.references[1]!.path = "references/broken.png";
    await writeFile(manifestPath, JSON.stringify(manifest));

    await expect(importReferenceManifest(manifestPath, projectRoot)).rejects.toThrow("не удалось декодировать");
    await expect(readdir(join(projectRoot, ".ebb-style-dna"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  /** Проверяет согласование styleId до появления выходного паспорта. */
  it("отклоняет чужой styleId при создании черновика", async () => {
    const { projectRoot, manifestPath } = await createFixtureProject();
    const imported = await importReferenceManifest(manifestPath, projectRoot);
    await analyzeReferenceCatalog(imported.catalogId, { analyzer: "fixture:plan-2" }, projectRoot);
    await writeFile(join(projectRoot, "wrong-passport.json"), JSON.stringify({
      schemaVersion: "0.1-draft",
      styleId: "another-style",
      revision: 1,
      rules: [],
      briefs: [],
    }));

    await expect(createReferenceDraft(imported.catalogId, "wrong-passport.json", "rejected-output", projectRoot))
      .rejects.toThrow("не совпадает с каталогом");
    await expect(readdir(join(projectRoot, "rejected-output"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  /** Сохраняет локальные измерения и явный статус при отсутствии согласия на передачу. */
  it("не отправляет набор без согласия и сохраняет локальный статус анализа", async () => {
    const { projectRoot, manifestPath } = await createFixtureProject();
    const imported = await importReferenceManifest(manifestPath, projectRoot);
    const record = await analyzeReferenceCatalog(imported.catalogId, { analyzer: "http" }, projectRoot);

    expect(record.analysisStatus).toBe("not-run");
    expect(record.analysisNote).toContain("требуется указать получателя");
    expect(record.references).toHaveLength(3);
    expect(record.observations).toEqual([]);
    await expect(stat(join(projectRoot, ".ebb-style-dna", "analysis-exchange.json")))
      .rejects.toMatchObject({ code: "ENOENT" });
  });

  /** Записывает фактический ответ об ошибке HTTP в локальный журнал обмена. */
  it("сохраняет ответ HTTP 500 даже когда анализ неуспешен", async () => {
    const { projectRoot, manifestPath } = await createFixtureProject();
    const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as {
      references: Array<{ externalAnalysisAllowed: boolean }>;
    };
    manifest.references.forEach((reference) => { reference.externalAnalysisAllowed = true; });
    await writeFile(manifestPath, JSON.stringify(manifest));
    const imported = await importReferenceManifest(manifestPath, projectRoot);
    const server = createServer((_request, response) => {
      response.writeHead(500, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: "fixture failure" }));
    });
    await new Promise<void>((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Локальный тестовый сервер не получил порт");
    const endpoint = `http://127.0.0.1:${address.port}/analyze`;
    const previousUrl = process.env.EBB_STYLE_ANALYZER_URL;
    process.env.EBB_STYLE_ANALYZER_URL = endpoint;
    try {
      await expect(analyzeReferenceCatalog(imported.catalogId, {
        analyzer: "http",
        recipient: `127.0.0.1:${address.port}`,
        confirmTransfer: true,
      }, projectRoot)).rejects.toThrow("HTTP 500");
      const exchange = JSON.parse(await readFile(join(projectRoot, ".ebb-style-dna", "analysis-exchange.json"), "utf8")) as {
        status: string;
        httpStatus: number;
        response: { error: string };
        request: { references: Array<{ imageBase64: string }> };
      };
      expect(exchange.status).toBe("failed");
      expect(exchange.httpStatus).toBe(500);
      expect(exchange.response.error).toBe("fixture failure");
      expect(exchange.request.references).toHaveLength(3);
      expect(exchange.request.references[0]?.imageBase64.length).toBeGreaterThan(0);
    } finally {
      if (previousUrl === undefined) delete process.env.EBB_STYLE_ANALYZER_URL;
      else process.env.EBB_STYLE_ANALYZER_URL = previousUrl;
      await new Promise<void>((resolveClose, rejectClose) => server.close((error) => error ? rejectClose(error) : resolveClose()));
    }
  });

  /** Отклоняет выходной symlink до создания каталога за пределами проекта. */
  it.skipIf(process.platform === "win32")("не создаёт внешний каталог по символьной ссылке", async () => {
    const { projectRoot, sourceRoot, manifestPath } = await createFixtureProject();
    const imported = await importReferenceManifest(manifestPath, projectRoot);
    await analyzeReferenceCatalog(imported.catalogId, { analyzer: "fixture:plan-2" }, projectRoot);
    const externalTarget = join(sourceRoot, "external-output");
    await symlink(externalTarget, join(projectRoot, "escape"), "dir");

    await expect(createReferenceDraft(imported.catalogId, "manual-passport.json", "escape/new", projectRoot))
      .rejects.toThrow("символические ссылки");
    await expect(stat(externalTarget)).rejects.toMatchObject({ code: "ENOENT" });
  });

  /** Не публикует часть файлов, если существующий целевой артефакт мешает транзакции. */
  it("не оставляет частичный черновик при ошибке замены набора файлов", async () => {
    const { projectRoot, manifestPath } = await createFixtureProject();
    const imported = await importReferenceManifest(manifestPath, projectRoot);
    await analyzeReferenceCatalog(imported.catalogId, { analyzer: "fixture:plan-2" }, projectRoot);
    const outputDirectory = join(projectRoot, "blocked-output");
    await mkdir(join(outputDirectory, "analysis-report.json"), { recursive: true });
    await writeFile(join(outputDirectory, "analysis-report.json", "sentinel.txt"), "preserve");

    await expect(createReferenceDraft(imported.catalogId, "manual-passport.json", "blocked-output", projectRoot))
      .rejects.toThrow("не является обычным файлом");
    await expect(stat(join(outputDirectory, "draft.passport.json"))).rejects.toMatchObject({ code: "ENOENT" });
    await expect(stat(join(outputDirectory, "analysis-report.md"))).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFile(join(outputDirectory, "analysis-report.json", "sentinel.txt"), "utf8")).toBe("preserve");
  });

  /** Не публикует обмен отдельно от записи анализа при ошибке фиксации пары. */
  it("не оставляет журнал обмена отдельно от записи анализа", async () => {
    const { projectRoot, manifestPath } = await createFixtureProject();
    const imported = await importReferenceManifest(manifestPath, projectRoot);
    const recordDirectory = join(projectRoot, ".ebb-style-dna", "analysis-record.json");
    await mkdir(recordDirectory, { recursive: true });
    await writeFile(join(recordDirectory, "sentinel.txt"), "preserve");

    await expect(analyzeReferenceCatalog(imported.catalogId, { analyzer: "fixture:plan-2" }, projectRoot))
      .rejects.toThrow("не является обычным файлом");
    await expect(stat(join(projectRoot, ".ebb-style-dna", "analysis-exchange.json")))
      .rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFile(join(recordDirectory, "sentinel.txt"), "utf8")).toBe("preserve");
  });
});
