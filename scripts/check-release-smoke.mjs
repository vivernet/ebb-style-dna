import { spawn, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { statfsSync } from "node:fs";
import { cp, mkdtemp, readFile, rm } from "node:fs/promises";
import { cpus, freemem, release, tmpdir, totalmem } from "node:os";
import { join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import sharp from "sharp";
import { canonicalJson, sha256 } from "../dist/execution.js";
import { startEditorServer } from "../dist/editor-service.js";

/** Максимальное RSS acceptance-процесса и наблюдаемого дочернего CLI. */
const peakRss = { value: process.memoryUsage().rss };

/** Таймер выборочного наблюдения за главным процессом. */
let sampler;

/** Измеряет RSS дочернего CLI-процесса для общего пика процесса и приложения. */
const readProcessRss = async (pid) => {
  if (process.platform === "linux") {
    const status = await readFile(`/proc/${pid}/status`, "utf8").catch(() => "");
    const match = status.match(/^VmRSS:\s+(\d+)\s+kB$/mu);
    return match ? Number(match[1]) * 1024 : 0;
  }
  if (process.platform === "darwin") {
    const result = spawnSync("ps", ["-o", "rss=", "-p", String(pid)], { encoding: "utf8" });
    return result.status === 0 ? Number(result.stdout.trim()) * 1024 || 0 : 0;
  }
  if (process.platform === "win32") {
    const result = spawnSync("powershell.exe", ["-NoProfile", "-Command", `(Get-Process -Id ${pid}).WorkingSet64`], { encoding: "utf8" });
    return result.status === 0 ? Number(result.stdout.trim()) || 0 : 0;
  }
  return 0;
};

/** Возвращает версию закреплённого pnpm, поддерживая PowerShell Windows. */
const getPnpmVersion = () => {
  const isWindows = process.platform === "win32";
  const result = spawnSync(isWindows ? "pnpm.cmd" : "pnpm", ["--version"], {
    encoding: "utf8",
    ...(isWindows ? { shell: true } : {}),
  });
  if (result.status !== 0) throw new Error("Не удалось определить установленную версию pnpm");
  return result.stdout.trim();
};

/** Выполняет закреплённый CLI и собирает время, вывод и максимальный RSS процесса. */
const runCli = async (cliPath, args, peakRss) => new Promise((resolvePromise, reject) => {
  const startedAt = performance.now();
  const child = spawn(process.execPath, [cliPath, ...args], { cwd: process.cwd(), stdio: ["ignore", "pipe", "pipe"] });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8").on("data", (text) => { stdout += text; });
  child.stderr.setEncoding("utf8").on("data", (text) => { stderr += text; });
  let monitoring = true;
  const monitor = (async () => {
    while (monitoring && child.pid) {
      const childRss = await readProcessRss(child.pid);
      peakRss.value = Math.max(peakRss.value, process.memoryUsage().rss + childRss);
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 20));
    }
  })();
  child.once("error", (error) => {
    monitoring = false;
    void monitor.finally(() => reject(error));
  });
  child.once("close", (code) => {
    monitoring = false;
    void monitor.then(() => {
      if (code !== 0) reject(new Error(stderr || `CLI завершился с кодом ${code}`));
      else resolvePromise({ stdout, stderr, elapsedMs: performance.now() - startedAt });
    });
  });
});

/** Проверяет HTTP ответ и возвращает JSON данные либо показывает ошибку API. */
const expectJson = async (response, expectedStatus) => {
  const body = await response.json();
  if (response.status !== expectedStatus) throw new Error(`HTTP ${response.status}: ${body.error ?? "неожиданный ответ"}`);
  return body;
};

/** Запускает синтетический импорт, локальный анализ и полный путь HTTP API. */
const main = async () => {
  const projectRoot = process.cwd();
  const outputPath = process.argv[2] ? resolve(projectRoot, process.argv[2]) : undefined;
  const tempRoot = await mkdtemp(join(tmpdir(), "ebb-plan9-release-"));
  const cliPath = resolve(projectRoot, "dist/cli.js");
  const fixtureDirectory = join(tempRoot, "plan-2");
  const dataDirectory = join(tempRoot, "editor-data");
  const phaseTimes = {};
  let server;
  try {
    process.chdir(tempRoot);
    const fixtureStarted = performance.now();
    await cp(resolve(projectRoot, "examples/plan-2"), fixtureDirectory, { recursive: true });
    const imported = await runCli(cliPath, ["references", "import", join(fixtureDirectory, "manifest.json")], peakRss);
    const catalog = JSON.parse(imported.stdout);
    const analyzed = await runCli(cliPath, ["references", "analyze", catalog.catalogId, "--local-only"], peakRss);
    const analysis = JSON.parse(analyzed.stdout);
    phaseTimes.cliImportAndAnalysisMs = performance.now() - fixtureStarted;
    if (analysis.analysisStatus !== "not-run") throw new Error("Локальный-only анализ должен сохранить явный статус not-run");

    server = await startEditorServer({ dataDirectory, port: 0 });
    const origin = `http://127.0.0.1:${server.port}`;
    const uiStarted = performance.now();
    const pageResponse = await fetch(origin);
    const html = await pageResponse.text();
    const token = html.match(/const token = "([a-f0-9]+)";/u)?.[1];
    if (!pageResponse.ok || !html.includes("Ebb Style DNA") || !token) throw new Error("Веб-редактор не открыл локальную страницу");
    phaseTimes.webPageMs = performance.now() - uiStarted;

    const apiStarted = performance.now();
    const call = (path, method = "GET", body) => fetch(`${origin}${path}`, {
      method,
      headers: { origin, "x-ebb-token": token, ...(body ? { "content-type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const library = await expectJson(await call("/api/library"), 200);
    const importedCatalog = library.catalogs.find((entry) => entry.id === catalog.catalogId);
    if (!importedCatalog) throw new Error("HTTP API не видит каталог, импортированный CLI");
    const styleId = `plan-9-release-${randomUUID()}`;
    const createdStyle = await expectJson(await call("/api/styles", "POST", {
      styleId,
      title: "Plan-9 release smoke",
      category: "symbol",
      subject: "release-smoke",
    }), 201);
    const revision = createdStyle.revision;
    if (revision.passport.styleId !== styleId || revision.passport.briefs.length !== 1) {
      throw new Error("POST /api/styles не создал новый стиль с проверяемым брифом");
    }
    await expectJson(await call(`/api/styles/${encodeURIComponent(styleId)}/approve`, "POST", {
      revision: revision.revision,
      baseVersion: revision.version,
    }), 200);
    const jobResult = await call(`/api/styles/${encodeURIComponent(styleId)}/jobs`, "POST", {
      revision: revision.revision,
      briefId: revision.passport.briefs[0].id,
      mode: "agent",
    });
    const job = await expectJson(jobResult, 201);
    await expectJson(await call(`/api/executions/${job.attempt.attemptId}/start`, "POST", {}), 200);

    const pixels = Buffer.alloc(512 * 512 * 4);
    for (let y = 128; y < 384; y += 1) {
      for (let x = 128; x < 384; x += 1) {
        const index = (y * 512 + x) * 4;
        pixels[index] = 38;
        pixels[index + 1] = 102;
        pixels[index + 2] = 168;
        pixels[index + 3] = 255;
      }
    }
    const png = await sharp(pixels, { raw: { width: 512, height: 512, channels: 4 } }).png().toBuffer();
    const response = {
      jobId: job.job.id,
      attemptId: job.attempt.attemptId,
      manifestSha256: sha256(canonicalJson(job.manifest)),
      provider: "fixture:plan-9-release-smoke",
      assets: [{ filename: "release-smoke.png", dataBase64: png.toString("base64"), sha256: sha256(png), mimeType: "image/png" }],
      completedAt: new Date().toISOString(),
    };
    await expectJson(await call(`/api/executions/${job.attempt.attemptId}/import`, "POST", response), 200);
    const asset = await call(`/api/executions/${job.attempt.attemptId}/assets/release-smoke.png`);
    const returnedPng = Buffer.from(await asset.arrayBuffer());
    if (!asset.ok || !returnedPng.equals(png)) throw new Error("API результат не совпадает с синтетическим PNG");
    phaseTimes.httpApiPathMs = performance.now() - apiStarted;
    const diskStats = statfsSync(projectRoot);

    const report = {
      runId: randomUUID(),
      createdAt: new Date().toISOString(),
      status: "passed",
      environment: {
        platform: process.platform,
        architecture: process.arch,
        osRelease: release(),
        osName: (await readFile("/etc/os-release", "utf8").catch(() => "")).match(/^PRETTY_NAME="?([^"\n]+)"?$/mu)?.[1],
        cpuModel: cpus()[0]?.model,
        cpuCount: cpus().length,
        totalMemoryBytes: totalmem(),
        freeMemoryBytes: freemem(),
        freeDiskBytes: diskStats.bavail * diskStats.bsize,
        node: process.version,
        pnpm: getPnpmVersion(),
      },
      references: { catalogId: catalog.catalogId, count: catalog.referenceCount, analysisStatus: analysis.analysisStatus },
      ui: { status: "page-loaded" },
      httpApi: {
        status: "style-created-approved-job-started-result-imported-and-read",
        routes: ["POST /api/styles", "POST /api/styles/:styleId/approve", "POST /api/styles/:styleId/jobs", "POST /api/executions/:id/start", "POST /api/executions/:id/import", "GET /api/executions/:id/assets/:filename"],
        styleId,
        filename: "release-smoke.png",
        sha256: createHash("sha256").update(returnedPng).digest("hex"),
      },
      phaseTimesMs: phaseTimes,
      peakObservedRssBytes: peakRss.value,
      memoryScope: `сумма RSS acceptance-процесса и наблюдаемого дочернего CLI; ${process.platform === "darwin" ? "целевой Mac" : "Cloud-стенд, не целевой Mac"}`,
    };
    if (outputPath) await (await import("node:fs/promises")).writeFile(outputPath, `${JSON.stringify(report, null, 2)}\n`);
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } finally {
    if (sampler) clearInterval(sampler);
    if (server) await server.close();
    process.chdir(projectRoot);
    await rm(tempRoot, { recursive: true, force: true });
  }
};

sampler = setInterval(() => {
  peakRss.value = Math.max(peakRss.value, process.memoryUsage().rss);
}, 20);
await main();
