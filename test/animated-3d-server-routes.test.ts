import { request as createRequest } from "node:http";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

/** Манифест минимален: проверка артефактов изолируется от сетевого протокола. */
const fakeManifest = {
  artifacts: {
    animatedGlb: { bytes: 100 },
    frames: [{ bytes: 100 }],
  },
};

vi.mock("../src/animated-3d-assets.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/animated-3d-assets.js")>();
  return {
    ...actual,
    validateAnimatedVariantManifest: vi.fn(async () => fakeManifest),
  };
});

import { validateAnimatedVariantManifest } from "../src/animated-3d-assets.js";
import { startAnimated3dServer } from "../src/animated-3d-server.js";

/** Полученный ответ локального HTTP запроса. */
interface HttpResult {
  /** Код ответа сервера. */
  status: number;
  /** Текстовое тело ответа. */
  body: string;
}

/** Отправляет HTTP-запрос с возможностью подменить заголовки тестом. */
const send = (port: number, path: string, options: {
  /** Метод HTTP запроса. */
  method?: string;
  /** Заголовки запроса. */
  headers?: Record<string, string>;
  /** JSON-тело запроса. */
  body?: unknown;
} = {}): Promise<HttpResult> => new Promise((resolve, reject) => {
  const body = options.body === undefined ? undefined : JSON.stringify(options.body);
  const request = createRequest({
    hostname: "127.0.0.1",
    port,
    path,
    method: options.method ?? "GET",
    headers: {
      host: `127.0.0.1:${port}`,
      ...(body === undefined ? {} : { "content-type": "application/json", "content-length": Buffer.byteLength(body) }),
      ...options.headers,
    },
  }, (response) => {
    const chunks: Buffer[] = [];
    response.on("data", (chunk: Buffer) => chunks.push(chunk));
    response.on("end", () => resolve({ status: response.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }));
  });
  request.on("error", reject);
  if (body !== undefined) request.write(body);
  request.end();
});

/** Создаёт клиентские поля отчёта Plan-8 для проверок хранения. */
const createReportInput = (sampleCount = 1500): Record<string, unknown> => ({
  schemaVersion: "1.1",
  event: "WIN",
  userAgent: "test-browser",
  platform: "test-platform",
  hostOs: "test-host",
  hostOsRelease: "test-release",
  hostArchitecture: "arm64",
  hostCpuModel: "test-cpu",
  viewport: { width: 800, height: 600 },
  cpuCores: 8,
  methods: {
    glb: { loadMs: 1, payloadBytes: 100, p95FrameMs: 16 },
    prerender: { loadMs: 1, payloadBytes: 100, p95FrameMs: 16 },
  },
  frameSampleCount: { glb: sampleCount, prerender: sampleCount },
  assetPayloadBytes: 200,
  harnessPayloadBytes: 100,
  gpu: "test-gpu",
  graphicsBackend: "test-backend",
  budgets: {
    glb: { load: true, frameP95: true, payload: true },
    prerender: { load: true, frameP95: true, payload: true },
    totalPayload: true,
  },
  blockReasons: [],
  recordedAt: "2026-12-08T00:00:00.000Z",
});

/** Временные корни HTTP сервера, очищаемые после каждого теста. */
const temporaryRoots: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryRoots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("HTTP протокол локального анимационного сервера", () => {
  /** Проверяет module-relative разрешение Three.js вне каталога checkout. */
  it("использует Three.js из runtime даже если пакет данных лежит отдельно",
    /** Запускает сервер на временном пакете без передачи threeRoot. */
    async () => {
      /** Каталог synthetic Plan-8 пакета, отделённый от репозитория. */
      const root = await mkdtemp(join(tmpdir(), "ebb-plan12-three-runtime-"));
      temporaryRoots.push(root);
      /** Путь к минимальному манифесту анимации. */
      const manifestPath = join(root, "manifest.json");
      await writeFile(manifestPath, "{\"schemaVersion\":\"1.0\"}\n");
      /** Рабочая папка теста до переключения в каталог без зависимостей. */
      const originalWorkingDirectory = process.cwd();
      process.chdir(root);
      try {
        /** Сервер должен найти Three.js относительно runtime, не в cwd. */
        const server = await startAnimated3dServer({ rootDirectory: root, port: 0 });
        try {
          /** Ответ с модулем Three.js, который нужен браузерному стенду. */
          const response = await send(server.port, "/vendor/three/build/three.module.js");
          expect(response.status).toBe(200);
          expect(response.body).toContain("THREE");
        } finally {
          await server.close();
        }
      } finally {
        process.chdir(originalWorkingDirectory);
      }
    },
  );

  /** Проверяет маршрутизацию, handshake, отклонения и неизменность файлов до успешной записи. */
  it("защищает все маршруты и сохраняет только серверно подтверждённый отчёт", async () => {
    const root = await mkdtemp(join(tmpdir(), "ebb-plan12-server-routes-"));
    temporaryRoots.push(root);
    const manifestPath = join(root, "manifest.json");
    const threeRoot = join(root, "three");
    await mkdir(join(threeRoot, "examples/jsm/loaders"), { recursive: true });
    await mkdir(join(threeRoot, "examples/jsm/utils"), { recursive: true });
    await mkdir(join(threeRoot, "build"), { recursive: true });
    await writeFile(join(threeRoot, "examples/jsm/loaders/GLTFLoader.js"), "export class GLTFLoader {}\n");
    await writeFile(join(threeRoot, "examples/jsm/utils/BufferGeometryUtils.js"), "export {};\n");
    await writeFile(join(threeRoot, "build/three.module.js"), "export {};\n");
    const initialManifest = "{\"schemaVersion\":\"1.0\"}\n";
    await writeFile(manifestPath, initialManifest);
    let now = 0;
    const server = await startAnimated3dServer({ rootDirectory: root, port: 0, clock: () => now, threeRoot });
    expect(vi.mocked(validateAnimatedVariantManifest)).toHaveBeenLastCalledWith(manifestPath, { allowHistoricalBrowserReport: true });
    try {
      const origin = `http://127.0.0.1:${server.port}`;
      const host = `127.0.0.1:${server.port}`;
      const page = await send(server.port, "/");
      expect(page.status).toBe(200);
      expect(page.body).toContain('id="win" disabled');
      expect(page.body).toContain('id="status" role="status"');
      expect(page.body).toContain('id="rawReport" hidden');
      expect(page.body).toContain("Можно начать сравнение.");
      expect(page.body).toContain("Проверка прервана.");
      const token = page.body.match(/const reportToken="([A-Za-z0-9_-]+)";/u)?.[1];
      expect(token).toBeTruthy();

      for (const path of ["/", "/api/manifest", "/assets/nope.png", "/vendor/three/build/three.module.js"]) {
        const wrongHost = await send(server.port, path, { headers: { host: `localhost:${server.port}` } });
        expect(wrongHost.status).toBe(421);
        expect(wrongHost.body).not.toContain(token);
      }
      expect((await send(server.port, "/api/measurement/warmup/start", { method: "POST", headers: { host: `localhost:${server.port}`, origin, "x-ebb-report-token": token! }, body: { method: "glb" } })).status).toBe(421);
      const wrongOriginPage = await send(server.port, "/", { headers: { origin: "http://localhost" } });
      expect(wrongOriginPage.status).toBe(403);
      expect((await send(server.port, "/api/manifest")).status).toBe(200);
      expect((await send(server.port, "/vendor/three/build/three.module.js")).body).toContain("export {}");

      const jsonHeaders = { origin, "x-ebb-report-token": token! };
      const wrongOrigin = await send(server.port, "/api/measurement/warmup/start", { method: "POST", headers: { ...jsonHeaders, origin: "http://localhost" }, body: { method: "glb" } });
      const wrongToken = await send(server.port, "/api/measurement/warmup/start", { method: "POST", headers: { origin, "x-ebb-report-token": "wrong" }, body: { method: "glb" } });
      const missingOrigin = await send(server.port, "/api/measurement/warmup/start", { method: "POST", headers: { "x-ebb-report-token": token! }, body: { method: "glb" } });
      const missingToken = await send(server.port, "/api/measurement/warmup/start", { method: "POST", headers: { origin }, body: { method: "glb" } });
      expect(wrongOrigin.status).toBe(403);
      expect(wrongToken.status).toBe(403);
      expect(missingOrigin.status).toBe(403);
      expect(missingToken.status).toBe(403);
      expect((await send(server.port, "/api/manifest")).body).not.toContain(token);

      const manifestBefore = await readFile(manifestPath);
      const reportBefore = await send(server.port, "/api/report", { method: "POST", headers: jsonHeaders, body: createReportInput() });
      expect(reportBefore.status).toBe(400);
      await expect(readFile(join(root, "browser-report.json"))).rejects.toMatchObject({ code: "ENOENT" });
      expect(await readFile(manifestPath)).toEqual(manifestBefore);

      const startMethod = async (method: "glb" | "prerender", startAt: number): Promise<void> => {
        now = startAt;
        expect((await send(server.port, "/api/measurement/warmup/start", { method: "POST", headers: jsonHeaders, body: { method } })).status).toBe(200);
        expect((await send(server.port, "/api/measurement/warmup/start", { method: "POST", headers: jsonHeaders, body: { method } })).status).toBe(400);
        now += 4_999;
        expect((await send(server.port, "/api/measurement/start", { method: "POST", headers: jsonHeaders, body: { method } })).status).toBe(400);
        now += 1;
        expect((await send(server.port, "/api/measurement/start", { method: "POST", headers: jsonHeaders, body: { method } })).status).toBe(200);
        now += 30_000;
        expect((await send(server.port, "/api/measurement/finish", { method: "POST", headers: jsonHeaders, body: { method } })).status).toBe(200);
        expect((await send(server.port, "/api/measurement/finish", { method: "POST", headers: jsonHeaders, body: { method } })).status).toBe(400);
      };
      await startMethod("glb", 0);
      await startMethod("prerender", now);

      const lowSamples = await send(server.port, "/api/report", { method: "POST", headers: jsonHeaders, body: createReportInput(1499) });
      expect(lowSamples.status).toBe(400);
      expect(await readFile(manifestPath)).toEqual(manifestBefore);
      await expect(readFile(join(root, "browser-report.json"))).rejects.toMatchObject({ code: "ENOENT" });

      const sentinel = Buffer.from("keep-existing-report");
      await writeFile(join(root, "browser-report.json"), sentinel);
      const collision = await send(server.port, "/api/report", { method: "POST", headers: jsonHeaders, body: createReportInput() });
      expect(collision.status).toBe(400);
      expect(await readFile(join(root, "browser-report.json"))).toEqual(sentinel);
      expect(await readFile(manifestPath)).toEqual(manifestBefore);
      expect((await readdir(root)).filter((name) => name.startsWith(".browser-report.") || name.startsWith(".manifest.")).sort()).toEqual([]);

      await rm(join(root, "browser-report.json"));
      const accepted = await send(server.port, "/api/report", { method: "POST", headers: jsonHeaders, body: createReportInput() });
      expect(accepted.status).toBe(201);
      const report = JSON.parse(await readFile(join(root, "browser-report.json"), "utf8")) as { schemaVersion: string; measurementDurationMs: { glb: number; prerender: number } };
      expect(report).toMatchObject({ schemaVersion: "1.1", measurementDurationMs: { glb: 30_000, prerender: 30_000 } });
      const savedManifest = await readFile(manifestPath);
      expect(JSON.parse(savedManifest.toString("utf8"))).toMatchObject({ browserReport: { path: "browser-report.json" } });
      expect((await send(server.port, "/api/report", { method: "POST", headers: jsonHeaders, body: createReportInput() })).status).toBe(400);
      expect(await readFile(manifestPath)).toEqual(savedManifest);
    } finally {
      await server.close();
    }
  });

  it("сохраняет исторический report 1.0 и добавляет новый report 1.1 отдельным файлом", async () => {
    const root = await mkdtemp(join(tmpdir(), "ebb-plan12-historical-report-"));
    temporaryRoots.push(root);
    const manifestPath = join(root, "manifest.json");
    const threeRoot = join(root, "three");
    await mkdir(join(threeRoot, "examples/jsm/loaders"), { recursive: true });
    await mkdir(join(threeRoot, "examples/jsm/utils"), { recursive: true });
    await mkdir(join(threeRoot, "build"), { recursive: true });
    await writeFile(join(threeRoot, "examples/jsm/loaders/GLTFLoader.js"), "export class GLTFLoader {}\n");
    await writeFile(join(threeRoot, "examples/jsm/utils/BufferGeometryUtils.js"), "export {};\n");
    await writeFile(join(threeRoot, "build/three.module.js"), "export {};\n");
    const historicalReport = Buffer.from('{"schemaVersion":"1.0","event":"WIN"}\n');
    await writeFile(join(root, "browser-report.json"), historicalReport);
    await writeFile(manifestPath, JSON.stringify({
      schemaVersion: "1.0",
      browserReport: { path: "browser-report.json", sha256: "historical-hash", bytes: historicalReport.byteLength },
    }));
    let now = 0;
    const server = await startAnimated3dServer({ rootDirectory: root, port: 0, clock: () => now, threeRoot });
    try {
      const origin = `http://127.0.0.1:${server.port}`;
      const page = await send(server.port, "/");
      const token = page.body.match(/const reportToken="([A-Za-z0-9_-]+)";/u)?.[1];
      expect(page.status).toBe(200);
      expect(token).toBeTruthy();
      const headers = { origin, "x-ebb-report-token": token! };
      for (const method of ["glb", "prerender"] as const) {
        expect((await send(server.port, "/api/measurement/warmup/start", { method: "POST", headers, body: { method } })).status).toBe(200);
        now += 5_000;
        expect((await send(server.port, "/api/measurement/start", { method: "POST", headers, body: { method } })).status).toBe(200);
        now += 30_000;
        expect((await send(server.port, "/api/measurement/finish", { method: "POST", headers, body: { method } })).status).toBe(200);
      }
      expect((await send(server.port, "/api/report", { method: "POST", headers, body: createReportInput() })).status).toBe(201);
      const updatedManifest = JSON.parse(await readFile(manifestPath, "utf8")) as { browserReport: { path: string } };
      expect(updatedManifest.browserReport.path).not.toBe("browser-report.json");
      expect(await readFile(join(root, "browser-report.json"))).toEqual(historicalReport);
      expect(JSON.parse(await readFile(join(root, updatedManifest.browserReport.path), "utf8"))).toMatchObject({ schemaVersion: "1.1" });
    } finally {
      await server.close();
    }
  });
});
