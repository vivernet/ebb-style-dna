import { spawn, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { access, cp, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import sample from "../examples/matte-enamel/passport-and-briefs.json" with { type: "json" };
import { afterEach, describe, expect, it } from "vitest";
import { createDataBackup, restoreDataBackup, type DataBackupManifest } from "../src/data-backup.js";
import { dataDirectoryLockPath } from "../src/data-directory-lock.js";
import { EditorStore } from "../src/editor-store.js";
import { startEditorServer } from "../src/editor-service.js";
import { createExecutionManifest } from "../src/execution.js";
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
