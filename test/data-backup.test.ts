import { spawn, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { access, cp, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { once } from "node:events";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import sharp from "sharp";
import sample from "../examples/matte-enamel/passport-and-briefs.json" with { type: "json" };
import { afterEach, describe, expect, it } from "vitest";
import { cleanupCreatedDirectory, createDataBackup, restoreDataBackup, type DataBackupManifest } from "../src/data-backup.js";
import { acquireDataDirectoryLock, dataDirectoryGuardPath, dataDirectoryLockPath } from "../src/data-directory-lock.js";
import { EditorStore } from "../src/editor-store.js";
import { startEditorServer } from "../src/editor-service.js";
import { canonicalJson, createExecutionManifest, enqueueExecution, importExecutionResponse, sha256 } from "../src/execution.js";
import { stylePassportSchema } from "../src/style.js";

/** Временные корни fixture-каталогов, удаляемые после каждого теста. */
const temporaryDirectories: string[] = [];

/** Создаёт локальный проект с двумя редакциями и типичными файловыми результатами. */
const createProject = async (directory: string): Promise<{ styleId: string }> => {
  await mkdir(join(directory, "references"), { recursive: true });
  await mkdir(join(directory, "results"), { recursive: true });
  await mkdir(join(directory, "exports"), { recursive: true });
  const projectRoot = process.cwd();
  await cp(
    join(projectRoot, "examples/matte-enamel/visual-study/references"),
    join(directory, "references"),
    { recursive: true },
  );
  await cp(
    join(projectRoot, "examples/matte-enamel/static-3d/results/assets/bell-passport-v1"),
    join(directory, "assets/bell-passport-v1"),
    { recursive: true },
  );
  const styleId = `backup-${randomUUID()}`;
  const passport = stylePassportSchema.parse({ ...sample, styleId });
  const store = new EditorStore(directory);
  try {
    const first = store.createStyle(styleId, passport);
    const approved = store.approveRevision(styleId, first.revision, first.version);
    const revised = stylePassportSchema.parse({ ...passport, revision: 2, description: "Редакция для проверки восстановления" });
    const saved = store.saveRevision(styleId, approved.revision, approved.version, revised, approved.passport);
    if (saved.kind !== "saved") throw new Error("Не удалось создать вторую редакцию тестового паспорта");
    store.approveRevision(styleId, saved.revision.revision, saved.revision.version);
  } finally {
    store.close();
  }
  const generatedBell = await readFile(join(projectRoot, "examples/matte-enamel/transfer/results/generated-bell.png"));
  await writeFile(join(directory, "results/final.png"), generatedBell);
  await writeFile(join(directory, "exports/passport.json"), `${JSON.stringify(passport)}\n`);
  return { styleId };
};

/** Пересчитывает контрольную сумму буфера для сформированного fixture-манифеста. */
const digest = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");

/** Сохраняет настоящий принятый PNG, чтобы проверить перенос SQLite-ссылок на файл. */
const addAcceptedResult = async (directory: string, styleId: string): Promise<{ attemptId: string; bytes: Buffer }> => {
  const store = new EditorStore(directory);
  try {
    const revision = store.listRevisions(styleId).find((item) => item.status === "approved");
    if (!revision) throw new Error("Для результата нужна утверждённая редакция");
    const brief = revision.passport.briefs[0];
    if (!brief) throw new Error("Для результата нужен бриф");
    const job = store.createJob(styleId, revision.revision, brief.id);
    const manifest = createExecutionManifest({
      jobId: job.id,
      styleId,
      revision: revision.revision,
      passportVersion: revision.version,
      operation: "generation",
      briefId: brief.id,
      prompt: "Синтетический результат для backup/restore",
      expected: { format: "image/png", width: 8, height: 8, alpha: true },
    });
    const attempt = await enqueueExecution(store, manifest, "agent");
    const pixels = Buffer.alloc(8 * 8 * 4);
    for (let y = 1; y < 7; y += 1) {
      for (let x = 1; x < 7; x += 1) {
        const index = (y * 8 + x) * 4;
        pixels[index] = 40;
        pixels[index + 1] = 90;
        pixels[index + 2] = 140;
        pixels[index + 3] = 255;
      }
    }
    const bytes = await sharp(pixels, { raw: { width: 8, height: 8, channels: 4 } }).png().toBuffer();
    await importExecutionResponse(store, directory, {
      jobId: job.id,
      attemptId: attempt.attemptId,
      manifestSha256: sha256(canonicalJson(manifest)),
      provider: "fixture:plan-9-backup",
      text: "PNG готов",
      assets: [{ filename: "accepted.png", dataBase64: bytes.toString("base64"), sha256: sha256(bytes), mimeType: "image/png" }],
      completedAt: new Date().toISOString(),
    });
    return { attemptId: attempt.attemptId, bytes };
  } finally {
    store.close();
  }
};

/** Удаляет все созданные временные деревья независимо от результата проверки. */
afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe("резервное копирование локального проекта", () => {
  it("восстанавливает SQLite, обе редакции, референсы и экспортируемые файлы", async () => {
    const root = await mkdtemp(join(tmpdir(), "ebb-backup-roundtrip-"));
    temporaryDirectories.push(root);
    const source = join(root, "source");
    const backup = join(root, "backups", "project");
    const restored = join(root, "restored");
    await mkdir(join(root, "backups"));
    const { styleId } = await createProject(source);

    const manifest = await createDataBackup(source, backup);
    const restoredManifest = await restoreDataBackup(backup, restored);
    expect(restoredManifest.files).toEqual(manifest.files);
    const restoredStore = new EditorStore(restored);
    try {
      const revisions = restoredStore.listRevisions(styleId);
      expect(revisions.map((revision) => revision.revision).sort()).toEqual([1, 2]);
      expect(revisions.every((revision) => revision.status === "approved")).toBe(true);
    } finally {
      restoredStore.close();
    }
    expect(digest(await readFile(join(restored, "references/lantern.svg")))).toBe(
      digest(await readFile(join(source, "references/lantern.svg"))),
    );
    expect(await readFile(join(restored, "results/final.png"))).toEqual(await readFile(join(source, "results/final.png")));
    expect(await readFile(join(restored, "exports/passport.json"))).toEqual(await readFile(join(source, "exports/passport.json")));
    for (const asset of ["model.glb", "source.blend", "frame.png", "roughness.png"]) {
      expect(await readFile(join(restored, "assets/bell-passport-v1", asset))).toEqual(
        await readFile(join(source, "assets/bell-passport-v1", asset)),
      );
    }
    expect((await readdir(backup)).sort()).toContain("ebb-style-dna-backup.json");
    expect(manifest.files.some((file) => file.path === ".ebb-style-dna-process.lock")).toBe(false);
    expect(manifest.files.some((file) => file.path === ".ebb-style-dna-process.guard.sqlite")).toBe(false);
  });

  it("сохраняет доступность принятого результата после восстановления и запуска редактора", async () => {
    const root = await mkdtemp(join(tmpdir(), "ebb-backup-accepted-"));
    temporaryDirectories.push(root);
    const source = join(root, "source");
    const backup = join(root, "backup");
    const restored = join(root, "restored");
    await mkdir(backup, { recursive: true });
    const { styleId } = await createProject(source);
    const { attemptId, bytes } = await addAcceptedResult(source, styleId);
    await createDataBackup(source, join(backup, "project"));
    await restoreDataBackup(join(backup, "project"), restored);

    const server = await startEditorServer({ dataDirectory: restored, port: 0 });
    const origin = `http://127.0.0.1:${server.port}`;
    try {
      const html = await (await fetch(origin)).text();
      const token = html.match(/const token = "([a-f0-9]+)";/u)?.[1];
      if (!token) throw new Error("Восстановленный редактор не выдал локальный токен");
      const response = await fetch(`${origin}/api/executions/${attemptId}/assets/accepted.png`, {
        headers: { origin, "x-ebb-token": token },
      });
      expect(response.status).toBe(200);
      expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes);
    } finally {
      await server.close();
    }
  });

  it("отказывает при работающем редакторе и не создаёт backup/restore назначения", async () => {
    const root = await mkdtemp(join(tmpdir(), "ebb-backup-live-"));
    temporaryDirectories.push(root);
    const source = join(root, "source");
    const backup = join(root, "backup");
    const backupAttempt = join(root, "backup-attempt");
    const existingBackup = join(root, "existing-backup");
    const existingData = join(root, "existing-data");
    await createProject(source);
    await createDataBackup(source, backup);
    await mkdir(existingBackup);
    await mkdir(existingData);
    const backupSentinel = join(existingBackup, "sentinel.txt");
    const dataSentinel = join(existingData, "sentinel.txt");
    await writeFile(backupSentinel, "backup stays intact");
    await writeFile(dataSentinel, "data stays intact");
    const server = await startEditorServer({ dataDirectory: source, port: 0 });
    try {
      const projectRoot = process.cwd();
      const cli = spawn(process.execPath, ["--import", "tsx", "src/cli.ts", "execution", "get", source, "missing-attempt"], {
        cwd: projectRoot,
        stdio: ["ignore", "ignore", "pipe"],
      });
      let cliError = "";
      cli.stderr.setEncoding("utf8").on("data", (text: string) => { cliError += text; });
      const [cliExitCode] = await once(cli, "close") as [number | null];
      expect(cliExitCode).not.toBe(0);
      expect(cliError).toContain("используется процессом");
      await expect(createDataBackup(source, backupAttempt)).rejects.toThrow("используется процессом");
      await expect(restoreDataBackup(backup, source)).rejects.toThrow("используется процессом");
      await expect(access(backupAttempt)).rejects.toMatchObject({ code: "ENOENT" });
      expect(await readFile(backupSentinel, "utf8")).toBe("backup stays intact");
      expect(await readFile(dataSentinel, "utf8")).toBe("data stays intact");
    } finally {
      await server.close();
    }
  });

  it.skipIf(process.platform === "win32")("отказывает при активной CLI-команде и сохраняет источник и назначение", async () => {
    const root = await mkdtemp(join(tmpdir(), "ebb-backup-cli-live-"));
    temporaryDirectories.push(root);
    const source = join(root, "source");
    const backup = join(root, "backup");
    const backupAttempt = join(root, "backup-attempt");
    const responseFifo = join(root, "response.fifo");
    const afterBackup = join(root, "after-backup");
    await createProject(source);
    const originalManifest = await createDataBackup(source, backup);
    const originalBackupManifest = await readFile(join(backup, "ebb-style-dna-backup.json"));
    const fifo = spawnSync("mkfifo", [responseFifo], { encoding: "utf8" });
    if (fifo.status !== 0) throw new Error(`Не удалось создать FIFO для удержания CLI-команды: ${fifo.stderr}`);

    const child = spawn(process.execPath, ["--import", "tsx", "src/cli.ts", "execution", "import", source, responseFifo], {
      cwd: process.cwd(),
      stdio: ["ignore", "ignore", "pipe"],
    });
    let cliError = "";
    child.stderr.setEncoding("utf8").on("data", (text: string) => { cliError += text; });
    const cliClosed = once(child, "close") as Promise<[number | null, NodeJS.Signals | null]>;
    let cliLockAcquired = false;

    try {
      let lockRecord: { pid?: number; purpose?: string } | undefined;
      for (let attempt = 0; attempt < 300; attempt += 1) {
        try {
          lockRecord = JSON.parse(await readFile(dataDirectoryLockPath(source), "utf8")) as { pid?: number; purpose?: string };
          if (lockRecord.pid === child.pid) {
            cliLockAcquired = true;
            break;
          }
        } catch {
          // CLI ещё не успел создать свой lock-файл; ниже проверяется конечный результат ожидания.
        }
        await delay(10);
      }
      expect(lockRecord).toMatchObject({ pid: child.pid, purpose: "CLI execution import" });

      await expect(createDataBackup(source, backupAttempt)).rejects.toThrow("используется процессом");
      await expect(restoreDataBackup(backup, source)).rejects.toThrow("используется процессом");
      await expect(access(backupAttempt)).rejects.toMatchObject({ code: "ENOENT" });
      expect(await readFile(join(backup, "ebb-style-dna-backup.json"))).toEqual(originalBackupManifest);

      await writeFile(responseFifo, "{}\n");
      const [cliExitCode] = await cliClosed;
      expect(cliExitCode).not.toBe(0);
      expect(cliError).not.toBe("");
      const afterManifest = await createDataBackup(source, afterBackup);
      expect(afterManifest.files).toEqual(originalManifest.files);
    } finally {
      if (child.exitCode === null && child.signalCode === null) {
        if (cliLockAcquired) await writeFile(responseFifo, "{}\n");
        else child.kill();
        await cliClosed;
      }
    }
  });

  it.skipIf(process.platform === "win32")("сериализует два конкурентных захвата после падения владельца", async () => {
    const root = await mkdtemp(join(tmpdir(), "ebb-backup-stale-lock-race-"));
    temporaryDirectories.push(root);
    const source = join(root, "source");
    const fifoA = join(root, "response-a.fifo");
    const fifoB = join(root, "response-b.fifo");
    await createProject(source);
    await writeFile(dataDirectoryLockPath(source), `${JSON.stringify({
      lockId: "stale-lock-fixture",
      pid: 2_147_483_647,
      purpose: "завершившийся процесс",
      createdAt: new Date(0).toISOString(),
    })}\n`);
    for (const fifo of [fifoA, fifoB]) {
      const created = spawnSync("mkfifo", [fifo], { encoding: "utf8" });
      if (created.status !== 0) throw new Error(`Не удалось создать FIFO для конкурентного захвата: ${created.stderr}`);
    }
    const command = (fifo: string) => spawn(process.execPath, ["--import", "tsx", "src/cli.ts", "execution", "import", source, fifo], {
      cwd: process.cwd(),
      stdio: ["ignore", "ignore", "pipe"],
    });
    const first = command(fifoA);
    const second = command(fifoB);
    let firstError = "";
    let secondError = "";
    first.stderr.setEncoding("utf8").on("data", (text: string) => { firstError += text; });
    second.stderr.setEncoding("utf8").on("data", (text: string) => { secondError += text; });
    const firstClosed = once(first, "close") as Promise<[number | null, NodeJS.Signals | null]>;
    const secondClosed = once(second, "close") as Promise<[number | null, NodeJS.Signals | null]>;
    let winner: typeof first | typeof second | undefined;
    let winnerFifo = "";
    let loser: typeof first | typeof second | undefined;
    let winnerClosed: typeof firstClosed | typeof secondClosed | undefined;

    try {
      for (let attempt = 0; attempt < 300; attempt += 1) {
        try {
          const marker = JSON.parse(await readFile(dataDirectoryLockPath(source), "utf8")) as { pid?: number };
          if (marker.pid === first.pid) {
            winner = first;
            winnerFifo = fifoA;
            loser = second;
            winnerClosed = firstClosed;
          } else if (marker.pid === second.pid) {
            winner = second;
            winnerFifo = fifoB;
            loser = first;
            winnerClosed = secondClosed;
          }
        } catch { /* Один из процессов ещё не создал новый маркер. */ }
        if (winner && loser?.exitCode !== null) break;
        await delay(10);
      }
      expect(winner?.pid, JSON.stringify({ firstPid: first.pid, secondPid: second.pid, firstExit: first.exitCode, secondExit: second.exitCode, firstError, secondError })).toBeTruthy();
      expect(loser?.exitCode).not.toBeNull();
      expect(`${firstError}${secondError}`).toContain("используется процессом");
      if (!winner || !winnerClosed) throw new Error("Ни один CLI не удержал блокировку");
      await writeFile(winnerFifo, "{}\n");
      const [winnerExitCode] = await winnerClosed;
      expect(winnerExitCode).not.toBe(0);
    } finally {
      for (const [child, fifo, closed] of [[first, fifoA, firstClosed], [second, fifoB, secondClosed]] as const) {
        if (child.exitCode === null && child.signalCode === null) {
          try { await writeFile(fifo, "{}\n"); } catch { child.kill(); }
          await closed;
        }
      }
    }
  });

  it("восстанавливает каталог, если PID stale marker уже повторно использован", async () => {
    const root = await mkdtemp(join(tmpdir(), "ebb-backup-reused-pid-lock-"));
    temporaryDirectories.push(root);
    const source = join(root, "source");
    await mkdir(source);
    await writeFile(dataDirectoryLockPath(source), `${JSON.stringify({
      lockId: "stale-lock-with-reused-pid",
      pid: process.pid,
      purpose: "процесс с уже повторно использованным PID",
      createdAt: new Date(0).toISOString(),
    })}\n`);

    const lock = await acquireDataDirectoryLock(source, "проверка восстановления lock");
    try {
      const current = JSON.parse(await readFile(dataDirectoryLockPath(source), "utf8")) as { lockId?: string; pid?: number };
      expect(current.lockId).not.toBe("stale-lock-with-reused-pid");
      expect(current.pid).toBe(process.pid);
    } finally {
      await lock.release();
    }
    await expect(access(dataDirectoryLockPath(source))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it.skipIf(process.platform === "win32")("использует тот же guard между процессами с разными XDG_CACHE_HOME и TMPDIR", async () => {
    const root = await mkdtemp(join(tmpdir(), "ebb-backup-lock-tmpdir-race-"));
    temporaryDirectories.push(root);
    const source = join(root, "source");
    const alternateTemp = join(root, "other-tmp");
    await mkdir(source);
    await mkdir(alternateTemp);
    const activeLock = await acquireDataDirectoryLock(source, "проверка стабильного пути guard");
    const childScript = `
      import { acquireDataDirectoryLock } from "./src/data-directory-lock.ts";
      try {
        const lock = await acquireDataDirectoryLock(${JSON.stringify(source)}, "дочерний процесс");
        await lock.release();
        process.stdout.write("ACQUIRED");
        process.exitCode = 2;
      } catch (error) {
        process.stdout.write(String(error));
      }
    `;

    try {
      const child = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", childScript], {
        cwd: process.cwd(),
        env: { ...process.env, TMPDIR: alternateTemp, XDG_CACHE_HOME: alternateTemp },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let output = "";
      child.stdout.setEncoding("utf8").on("data", (text: string) => { output += text; });
      const childClosed = once(child, "close") as Promise<[number | null, NodeJS.Signals | null]>;
      const [exitCode] = await childClosed;
      expect(exitCode, output).toBe(0);
      expect(output).toContain("эксклюзивной блокировкой");
      const marker = JSON.parse(await readFile(dataDirectoryLockPath(source), "utf8")) as { pid?: number };
      expect(marker.pid).toBe(process.pid);
    } finally {
      await activeLock.release();
    }
  });

  it("размещает межпроцессную блокировку в общем домашнем кеше независимо от XDG_CACHE_HOME", async () => {
    const root = await mkdtemp(join(tmpdir(), "ebb-backup-shared-cache-"));
    temporaryDirectories.push(root);
    const source = join(root, "source");
    const cacheHome = join(root, "xdg-cache");
    await mkdir(source);
    const previousCacheHome = process.env.XDG_CACHE_HOME;
    process.env.XDG_CACHE_HOME = cacheHome;
    try {
      const directoryHash = createHash("sha256").update(await realpath(source)).digest("hex");
      expect(dataDirectoryGuardPath(source)).toBe(join(homedir(), ".cache", "ebb-style-dna", "locks", `${directoryHash}.sqlite`));
    } finally {
      if (previousCacheHome === undefined) delete process.env.XDG_CACHE_HOME;
      else process.env.XDG_CACHE_HOME = previousCacheHome;
    }
  });

  it("блокирует backup и ждёт незавершённый вызов MCP при закрытии", async () => {
    const root = await mkdtemp(join(tmpdir(), "ebb-backup-mcp-"));
    temporaryDirectories.push(root);
    const source = join(root, "source");
    const backup = join(root, "backup");
    const { styleId } = await createProject(source);
    const store = new EditorStore(source);
    const approved = store.listRevisions(styleId).find((revision) => revision.status === "approved");
    if (!approved) throw new Error("Тестовый стиль должен иметь утверждённую редакцию");
    const brief = approved.passport.briefs[0];
    if (!brief) throw new Error("Тестовый стиль должен иметь бриф");
    const job = store.createJob(styleId, approved.revision, brief.id);
    const manifest = createExecutionManifest({
      jobId: job.id,
      styleId,
      revision: approved.revision,
      passportVersion: approved.version,
      operation: "generation",
      briefId: brief.id,
      prompt: "Создай тестовое изображение.",
      expected: { format: "image/png", width: 8, height: 8 },
    });
    store.close();
    const projectRoot = process.cwd();
    const child = spawn(process.execPath, ["--import", "tsx", "src/cli.ts", "mcp", "--data-dir", source], {
      cwd: projectRoot,
      stdio: ["pipe", "pipe", "pipe"],
    });
    const lines = createInterface({ input: child.stdout });
    try {
      const initialized = once(lines, "line");
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" })}\n`);
      await initialized;
      await expect(createDataBackup(source, backup)).rejects.toThrow("используется процессом");
      await expect(access(backup)).rejects.toMatchObject({ code: "ENOENT" });
      child.stdin.write(`${JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "execution_create", arguments: { manifest } },
      })}\n`);
      child.stdin.end();
      await once(child, "close");
      const reopened = new EditorStore(source);
      try {
        expect(reopened.getExecutionAttempt(manifest.attemptId)).not.toBeNull();
      } finally {
        reopened.close();
      }
      await expect(createDataBackup(source, backup)).resolves.toBeDefined();
    } finally {
      if (!child.stdin.destroyed) child.stdin.end();
      if (child.exitCode === null) await once(child, "close");
      lines.close();
    }
  });

  it("отказывает до восстановления, если SHA-256 файла не совпадает с манифестом", async () => {
    const root = await mkdtemp(join(tmpdir(), "ebb-backup-hash-"));
    temporaryDirectories.push(root);
    const source = join(root, "source");
    const backup = join(root, "backup");
    const restored = join(root, "restored");
    await createProject(source);
    await createDataBackup(source, backup);
    await writeFile(join(backup, "results/final.png"), "tampered");
    await expect(restoreDataBackup(backup, restored)).rejects.toThrow("SHA-256");
    await expect(access(restored)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("удаляет частичное восстановление при ошибке integrity_check повреждённой SQLite с валидным хэшем", async () => {
    const root = await mkdtemp(join(tmpdir(), "ebb-backup-integrity-"));
    temporaryDirectories.push(root);
    const source = join(root, "source");
    const backup = join(root, "backup");
    const restored = join(root, "restored");
    await createProject(source);
    const manifest = await createDataBackup(source, backup);
    const databasePath = join(backup, "editor.sqlite");
    const damagedDatabase = Buffer.from("not a sqlite database");
    await writeFile(databasePath, damagedDatabase);
    const manifestPath = join(backup, "ebb-style-dna-backup.json");
    const parsedManifest = JSON.parse(await readFile(manifestPath, "utf8")) as DataBackupManifest;
    const databaseEntry = parsedManifest.files.find((file) => file.path === "editor.sqlite");
    if (!databaseEntry) throw new Error("Манифест не содержит editor.sqlite");
    databaseEntry.size = damagedDatabase.byteLength;
    databaseEntry.sha256 = digest(damagedDatabase);
    await writeFile(manifestPath, `${JSON.stringify(parsedManifest, null, 2)}\n`);

    await expect(restoreDataBackup(backup, restored)).rejects.toThrow(/integrity_check|not a database/iu);
    await expect(access(restored)).rejects.toMatchObject({ code: "ENOENT" });
    expect(manifest.files.some((file) => file.path === "editor.sqlite")).toBe(true);
    expect(await readFile(databasePath)).toEqual(damagedDatabase);
  });

  it("не удаляет marker и guard процесса, занявшего каталог после cleanup", async () => {
    const root = await mkdtemp(join(tmpdir(), "ebb-backup-cleanup-lock-race-"));
    temporaryDirectories.push(root);
    const directory = join(root, "partial");
    await mkdir(directory);
    await writeFile(join(directory, "partial-data.txt"), "partial");
    await writeFile(dataDirectoryLockPath(directory), "old-marker");
    await writeFile(dataDirectoryGuardPath(directory), "old-guard");

    await cleanupCreatedDirectory(directory, {
      release: async () => {
        await mkdir(directory, { recursive: true });
        await writeFile(dataDirectoryLockPath(directory), "new-owner-marker");
        await writeFile(dataDirectoryGuardPath(directory), "new-owner-guard");
      },
    });

    expect(await readFile(dataDirectoryLockPath(directory), "utf8")).toBe("new-owner-marker");
    expect(await readFile(dataDirectoryGuardPath(directory), "utf8")).toBe("new-owner-guard");
  });

  it("отказывает при небезопасном относительном пути в манифесте", async () => {
    const root = await mkdtemp(join(tmpdir(), "ebb-backup-path-"));
    temporaryDirectories.push(root);
    const source = join(root, "source");
    const backup = join(root, "backup");
    const restored = join(root, "restored");
    await createProject(source);
    await createDataBackup(source, backup);
    const manifestPath = join(backup, "ebb-style-dna-backup.json");
    const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as DataBackupManifest;
    const file = manifest.files[0];
    if (!file) throw new Error("Резервная копия должна содержать файлы");
    file.path = "../escape.txt";
    await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
    await expect(restoreDataBackup(backup, restored)).rejects.toThrow("Небезопасный путь");
    await expect(access(restored)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("не изменяет существующий путь назначения", async () => {
    const root = await mkdtemp(join(tmpdir(), "ebb-backup-existing-"));
    temporaryDirectories.push(root);
    const source = join(root, "source");
    const backup = join(root, "backup");
    const target = join(root, "target");
    await createProject(source);
    await createDataBackup(source, backup);
    await mkdir(target);
    const sentinel = join(target, "sentinel.txt");
    await writeFile(sentinel, "keep");
    await expect(restoreDataBackup(backup, target)).rejects.toThrow("Каталог уже существует");
    expect(await readFile(sentinel, "utf8")).toBe("keep");
    expect(await readdir(target)).toEqual(["sentinel.txt"]);
  });

  it.skipIf(process.platform === "win32")("отказывает при символической ссылке внутри каталога", async () => {
    const root = await mkdtemp(join(tmpdir(), "ebb-backup-symlink-"));
    temporaryDirectories.push(root);
    const source = join(root, "source");
    const outside = join(root, "outside.txt");
    const backup = join(root, "backup");
    await createProject(source);
    await writeFile(outside, "outside");
    await symlink(outside, join(source, "linked.txt"));
    await expect(createDataBackup(source, backup)).rejects.toThrow("символические ссылки");
    await expect(access(backup)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFile(outside, "utf8")).toBe("outside");
  });
});
