import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { copyFile, lstat, mkdir, readdir, readFile, realpath, rm, rmdir, stat, writeFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { basename, dirname, isAbsolute, join, relative, resolve, sep, win32 } from "node:path";
import { z } from "zod";
import { acquireDataDirectoryLock, dataDirectoryGuardPath, dataDirectoryLockPath, type DataDirectoryLock } from "./data-directory-lock.js";

/** Имя манифеста резервной копии и версия поддерживаемого формата. */
const BACKUP_MANIFEST_FILE = "ebb-style-dna-backup.json";

/** Поддерживаемая версия каталога резервной копии. */
const BACKUP_FORMAT_VERSION = 1;

/** Возвращает имена служебных lock-файлов и SQLite-журнала, не являющихся данными проекта. */
const dataDirectoryLockArtifacts = (dataDirectory: string): Set<string> => {
  const markerName = basename(dataDirectoryLockPath(dataDirectory));
  const guardName = basename(dataDirectoryGuardPath(dataDirectory));
  const legacyGuardName = ".ebb-style-dna-process.guard.sqlite";
  return new Set([
    markerName,
    guardName,
    `${guardName}-journal`,
    `${guardName}-wal`,
    `${guardName}-shm`,
    legacyGuardName,
    `${legacyGuardName}-journal`,
    `${legacyGuardName}-wal`,
    `${legacyGuardName}-shm`,
  ]);
};

/** Запись о файле в переносимом манифесте резервной копии. */
export interface DataBackupFile {
  /** Относительный POSIX-путь внутри каталога данных. */
  path: string;
  /** Размер исходного файла в байтах. */
  size: number;
  /** SHA-256 исходных байтов в нижнем регистре. */
  sha256: string;
}

/** Форматированный манифест полного каталога данных. */
export interface DataBackupManifest {
  /** Идентификатор формата для обнаружения чужих архивов. */
  format: "ebb-style-dna-backup";
  /** Версия структуры манифеста. */
  version: 1;
  /** Время создания снимка в ISO 8601 UTC. */
  createdAt: string;
  /** Упорядоченный перечень копируемых файлов. */
  files: DataBackupFile[];
}

/** Проверяемая схема манифеста резервной копии. */
const backupManifestSchema = z.object({
  /** Тип резервной копии для проверки соответствия проекта. */
  format: z.literal("ebb-style-dna-backup"),
  /** Версия поддерживаемого манифеста. */
  version: z.literal(BACKUP_FORMAT_VERSION),
  /** Время создания снимка в ISO 8601 UTC. */
  createdAt: z.string().datetime(),
  /** Все файлы, сохранённые в резервной копии. */
  files: z.array(z.object({
    /** Относительный POSIX-путь файла. */
    path: z.string().min(1),
    /** Точный размер файла в байтах. */
    size: z.number().int().nonnegative(),
    /** Контрольная сумма SHA-256 исходных байтов. */
    sha256: z.string().regex(/^[a-f0-9]{64}$/u),
  })).min(1),
});

/** Файловая запись, собранная при обходе каталога источника. */
interface SourceFile {
  /** Абсолютный путь файла в каталоге источника. */
  absolutePath: string;
  /** Относительный путь с переносимыми разделителями `/`. */
  relativePath: string;
  /** Размер файла, сверяемый до и после копирования. */
  size: number;
}

/** Результат одной строки PRAGMA integrity_check. */
interface SqliteIntegrityResult {
  /** Статус целостности или описание ошибки SQLite. */
  integrity_check: string;
}

/** Идентификатор владельца маркера, прочитанного при проверке занятого пути. */
interface ExistingLockMarker {
  /** PID процесса, который мог удержать каталог данных. */
  pid?: unknown;
  /** Описание операции для сообщения пользователю. */
  purpose?: unknown;
}

/** Исходный файл, проверенный по манифесту для восстановления. */
interface BackupSourceFile {
  /** Декодированная и прошедшая проверку запись манифеста. */
  file: DataBackupFile;
  /** Абсолютный путь соответствующего файла внутри backup. */
  absolutePath: string;
}

/** Преобразует системный путь в относительный POSIX-путь для манифеста. */
const toPortablePath = (path: string): string => path.split(sep).join("/");

/** Возвращает true, если candidate совпадает с base или находится внутри него. */
const containsPath = (base: string, candidate: string): boolean => {
  const pathFromBase = relative(base, candidate);
  return pathFromBase === "" || (pathFromBase !== ".." && !pathFromBase.startsWith(`..${sep}`) && !isAbsolute(pathFromBase));
};

/**
 * Преобразует новый каталог назначения в реальный путь, проверяя существующую родительскую папку.
 * @param requestedPath Указанный пользователем путь нового каталога.
 * @returns Канонический путь назначения.
 * @throws Если родительский каталог отсутствует или назначение уже существует.
 */
const resolveNewDirectory = async (requestedPath: string): Promise<string> => {
  const absolutePath = resolve(requestedPath);
  const parentPath = await realpath(dirname(absolutePath));
  const destinationPath = resolve(parentPath, basename(absolutePath));
  try {
    await lstat(destinationPath);
    throw new Error(`Каталог уже существует: ${destinationPath}`);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  return destinationPath;
};

/**
 * Проверяет, что источник, копия и восстановленный каталог не вложены друг в друга.
 * @param sourcePath Канонический каталог исходных данных или backup.
 * @param destinationPath Канонический новый каталог.
 * @throws Если копирование могло бы рекурсивно читать собственный результат.
 */
const assertNotNested = (sourcePath: string, destinationPath: string): void => {
  if (containsPath(sourcePath, destinationPath) || containsPath(destinationPath, sourcePath)) {
    throw new Error("Источник и назначение резервной копии не должны совпадать или быть вложены друг в друга");
  }
};

/**
 * Возвращает SHA-256 файла потоком, не загружая весь файл в память.
 * @param filePath Абсолютный путь файла.
 * @returns SHA-256 в нижнем регистре.
 */
const sha256File = async (filePath: string): Promise<string> => new Promise(
  /** Разрешает вычисление после чтения последнего байта или возвращает потоковую ошибку. */
  (resolvePromise, reject) => {
  const hash = createHash("sha256");
  const stream = createReadStream(filePath);
  stream.on("data", /** Добавляет очередную порцию байтов файла в SHA-256. */ (chunk: string | Buffer) => hash.update(chunk));
  stream.once("error", reject);
  stream.once("end", /** Возвращает полный SHA-256 после чтения файла. */ () => resolvePromise(hash.digest("hex")));
});

/**
 * Обходит каталог без перехода по ссылкам и возвращает записи обычных файлов.
 * @param rootPath Канонический корень каталога.
 * @param excludedRootFiles Файлы корня, которыми временно управляет команда.
 * @returns Отсортированный список файлов с размерами.
 * @throws Если обнаружена ссылка, специальный файл или недопустимое имя для backup.
 */
const listRegularFiles = async (rootPath: string, excludedRootFiles: Set<string> = new Set()): Promise<SourceFile[]> => {
  const files: SourceFile[] = [];
  const visit = /** Рекурсивно обходит обычные вложенные каталоги. */ async (directoryPath: string): Promise<void> => {
    for (const entry of await readdir(directoryPath, { withFileTypes: true })) {
      const absolutePath = join(directoryPath, entry.name);
      const relativePath = toPortablePath(relative(rootPath, absolutePath));
      if (directoryPath === rootPath && excludedRootFiles.has(entry.name)) continue;
      const metadata = await lstat(absolutePath);
      if (metadata.isSymbolicLink()) throw new Error(`Резервная копия не поддерживает символические ссылки: ${relativePath}`);
      if (metadata.isDirectory()) {
        await visit(absolutePath);
        continue;
      }
      if (!metadata.isFile()) throw new Error(`Резервная копия не поддерживает специальные файлы: ${relativePath}`);
      if (relativePath === BACKUP_MANIFEST_FILE) throw new Error(`Имя файла зарезервировано для манифеста: ${relativePath}`);
      files.push({ absolutePath, relativePath, size: metadata.size });
    }
  };
  await visit(rootPath);
  return files.sort(/** Стабилизирует состав манифеста для сопоставления между ОС. */ (left, right) => left.relativePath.localeCompare(right.relativePath, "en"));
};

/**
 * Проверяет относительный путь из недоверенного манифеста и возвращает путь внутри root.
 * @param rootPath Канонический корень backup.
 * @param portablePath POSIX-путь из манифеста.
 * @returns Абсолютный путь файла внутри root.
 * @throws Если путь абсолютный, содержит traversal или зарезервированное имя.
 */
const resolveManifestFile = (rootPath: string, portablePath: string): string => {
  const parts = portablePath.split("/");
  if (
    portablePath.includes("\\") || portablePath.includes("\0") || isAbsolute(portablePath) || win32.isAbsolute(portablePath)
    || parts.some(/** Отклоняет пустые, навигационные и дисковые сегменты. */ (part) => part.length === 0 || part === "." || part === ".." || part.includes(":"))
    || portablePath === BACKUP_MANIFEST_FILE || dataDirectoryLockArtifacts(".").has(portablePath)
  ) {
    throw new Error(`Небезопасный путь файла в манифесте: ${portablePath}`);
  }
  const absolutePath = resolve(rootPath, ...parts);
  if (!containsPath(rootPath, absolutePath) || absolutePath === rootPath) {
    throw new Error(`Путь файла выходит за пределы backup: ${portablePath}`);
  }
  return absolutePath;
};

/**
 * Проверяет, что база SQLite в восстановленном каталоге структурно исправна.
 * @param databasePath Абсолютный путь `editor.sqlite`.
 * @throws Если база отсутствует, не открывается или integrity_check вернул ошибки.
 */
const assertSqliteIntegrity = (databasePath: string): void => {
  const database = new DatabaseSync(databasePath, { readOnly: true });
  try {
    const results = database.prepare("PRAGMA integrity_check").all() as unknown as SqliteIntegrityResult[];
    if (results.length !== 1 || results[0]?.integrity_check !== "ok") {
      throw new Error(`SQLite integrity_check завершился ошибкой: ${JSON.stringify(results)}`);
    }
  } finally {
    database.close();
  }
};

/** Удаляет содержимое временного каталога и снимает lock последним шагом.
 * @internal Вызывается только обработчиками backup/restore и напрямую в регрессионном тесте.
 * @param directoryPath Каталог, созданный текущей операцией до возврата ошибки.
 * @param ownedLock Блокировка, если текущая операция успела её получить.
 * @throws Ошибка очистки файлов или снятия принадлежащей операции блокировки.
 */
export const cleanupCreatedDirectory = async (
  directoryPath: string,
  ownedLock: DataDirectoryLock | undefined,
): Promise<void> => {
  try {
    if (ownedLock) {
      const lockFiles = dataDirectoryLockArtifacts(directoryPath);
      for (const entry of await readdir(directoryPath)) {
        if (!lockFiles.has(entry)) await rm(join(directoryPath, entry), { recursive: true, force: true });
      }
      // Удаляем собственные lock-артефакты и каталог, пока SQLite-захват ещё удерживается.
      // После release другой процесс может занять каталог, поэтому дальше его файлы не трогаем.
      for (const artifact of lockFiles) await rm(join(directoryPath, artifact), { force: true });
    }
    try {
      await rmdir(directoryPath);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOENT" && code !== "ENOTEMPTY" && code !== "EEXIST") throw error;
    }
  } finally {
    // Ничего не удаляем из каталога после освобождения блокировки.
    await ownedLock?.release();
  }
};

/**
 * Создаёт проверяемую копию всего каталога локального редактора.
 * @param dataDirectory Каталог данных, который должен быть свободен от активного редактора.
 * @param backupDirectory Новый каталог backup; его родитель уже должен существовать.
 * @returns Манифест с размерами и SHA-256 всех скопированных файлов.
 * @throws Если источник занят, назначение занято, файлы небезопасны или копирование не удалось.
 */
export const createDataBackup = async (
  dataDirectory: string,
  backupDirectory: string,
): Promise<DataBackupManifest> => {
  const sourcePath = await realpath(dataDirectory);
  const sourceMetadata = await lstat(sourcePath);
  if (!sourceMetadata.isDirectory()) throw new Error("Источник резервной копии должен быть каталогом");
  const sourceLock = await acquireDataDirectoryLock(sourcePath, "создание резервной копии");
  let destinationPath: string | undefined;
  let destinationLock: Awaited<ReturnType<typeof acquireDataDirectoryLock>> | undefined;
  let destinationCreated = false;
  try {
    const databasePath = join(sourcePath, "editor.sqlite");
    const databaseMetadata = await lstat(databasePath);
    if (!databaseMetadata.isFile()) throw new Error("В каталоге данных отсутствует editor.sqlite");
    assertSqliteIntegrity(databasePath);

    destinationPath = await resolveNewDirectory(backupDirectory);
    assertNotNested(sourcePath, destinationPath);
    await mkdir(destinationPath);
    destinationCreated = true;
    destinationLock = await acquireDataDirectoryLock(destinationPath, "создание резервной копии");

    const files = await listRegularFiles(sourcePath, dataDirectoryLockArtifacts(sourcePath));
    if (!files.some(/** Требует обязательный файл локальной базы. */ (file) => file.relativePath === "editor.sqlite")) {
      throw new Error("В резервную копию должна входить editor.sqlite");
    }
    const manifestFiles: DataBackupFile[] = [];
    for (const file of files) {
      const currentSource = await lstat(file.absolutePath);
      if (!currentSource.isFile() || currentSource.size !== file.size) {
        throw new Error(`Файл изменился во время резервного копирования: ${file.relativePath}`);
      }
      const destinationFile = resolveManifestFile(destinationPath, file.relativePath);
      await mkdir(dirname(destinationFile), { recursive: true });
      await copyFile(file.absolutePath, destinationFile);
      const digest = await sha256File(destinationFile);
      const copiedMetadata = await stat(destinationFile);
      if (copiedMetadata.size !== file.size || digest !== await sha256File(file.absolutePath)) {
        throw new Error(`Проверка скопированного файла не прошла: ${file.relativePath}`);
      }
      manifestFiles.push({ path: file.relativePath, size: copiedMetadata.size, sha256: digest });
    }
    const manifest: DataBackupManifest = {
      format: "ebb-style-dna-backup",
      version: BACKUP_FORMAT_VERSION,
      createdAt: new Date().toISOString(),
      files: manifestFiles,
    };
    await writeFile(join(destinationPath, BACKUP_MANIFEST_FILE), `${JSON.stringify(manifest, null, 2)}\n`, { flag: "wx" });
    await destinationLock.release();
    destinationLock = undefined;
    return manifest;
  } catch (error) {
    if (destinationCreated && destinationPath) await cleanupCreatedDirectory(destinationPath, destinationLock);
    throw error;
  } finally {
    await sourceLock.release();
  }
};

/**
 * Проверяет backup и восстанавливает его в новый каталог данных.
 * @param backupDirectory Каталог, содержащий манифест и полную копию файлов.
 * @param dataDirectory Новый каталог, в котором будет восстановлен редактор.
 * @returns Проверенный манифест восстановленной копии.
 * @throws Если backup повреждён, его пути небезопасны, SQLite невалидна или назначение уже используется.
 */
export const restoreDataBackup = async (
  backupDirectory: string,
  dataDirectory: string,
): Promise<DataBackupManifest> => {
  const backupPath = await realpath(backupDirectory);
  const backupMetadata = await lstat(backupPath);
  if (!backupMetadata.isDirectory()) throw new Error("Источник восстановления должен быть каталогом backup");
  const manifestPath = join(backupPath, BACKUP_MANIFEST_FILE);
  if (!(await lstat(manifestPath)).isFile()) throw new Error("Манифест резервной копии должен быть обычным файлом");
  const rawManifest = JSON.parse(await readFile(manifestPath, "utf8")) as unknown;
  const parsedManifest = backupManifestSchema.safeParse(rawManifest);
  if (!parsedManifest.success) throw new Error(`Манифест резервной копии не поддерживается: ${parsedManifest.error.message}`);
  const manifest = parsedManifest.data as DataBackupManifest;

  const backupArtifacts = dataDirectoryLockArtifacts(backupPath);
  backupArtifacts.add(BACKUP_MANIFEST_FILE);
  const sourceFiles = await listRegularFiles(backupPath, backupArtifacts);
  const manifestPaths = new Set<string>();
  const manifestEntries: BackupSourceFile[] = [];
  for (const entry of manifest.files) {
    const absolutePath = resolveManifestFile(backupPath, entry.path);
    if (manifestPaths.has(entry.path)) throw new Error(`Повторный путь в манифесте: ${entry.path}`);
    manifestPaths.add(entry.path);
    manifestEntries.push({ file: entry, absolutePath });
  }
  const actualPaths = sourceFiles.map(/** Читает фактический относительный путь backup-файла. */ (file) => file.relativePath).sort();
  const expectedPaths = [...manifestPaths].sort();
  if (actualPaths.length !== expectedPaths.length || actualPaths.some(
    /** Сверяет фактическое содержимое backup с манифестом по позиции. */
    (path, index) => path !== expectedPaths[index],
  )) {
    throw new Error("Состав файлов резервной копии не совпадает с манифестом");
  }
  if (!manifestPaths.has("editor.sqlite")) throw new Error("В манифесте отсутствует editor.sqlite");
  for (const { file, absolutePath } of manifestEntries) {
    const metadata = await lstat(absolutePath);
    if (!metadata.isFile() || metadata.size !== file.size || await sha256File(absolutePath) !== file.sha256) {
      throw new Error(`Проверка размера или SHA-256 не прошла: ${file.path}`);
    }
  }

  const requestedTargetPath = resolve(dataDirectory);
  try {
    const targetMetadata = await lstat(requestedTargetPath);
    if (targetMetadata.isDirectory() && !targetMetadata.isSymbolicLink()) {
      try {
        const marker = JSON.parse(await readFile(dataDirectoryLockPath(requestedTargetPath), "utf8")) as ExistingLockMarker;
        if (Number.isInteger(marker.pid) && (marker.pid as number) > 0) {
          let alive = false;
          try { process.kill(marker.pid as number, 0); alive = true; }
          catch (error) { alive = (error as NodeJS.ErrnoException).code !== "ESRCH"; }
          if (alive) throw new Error(`Каталог данных используется процессом ${marker.pid} (${String(marker.purpose ?? "неизвестная операция")})`);
        }
      } catch (error) {
        if (error instanceof Error && error.message.includes("Каталог данных используется процессом")) throw error;
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const targetPath = await resolveNewDirectory(dataDirectory);
  assertNotNested(backupPath, targetPath);
  let targetCreated = false;
  let targetLock: Awaited<ReturnType<typeof acquireDataDirectoryLock>> | undefined;
  try {
    await mkdir(targetPath);
    targetCreated = true;
    targetLock = await acquireDataDirectoryLock(targetPath, "восстановление резервной копии");
    for (const { file, absolutePath } of manifestEntries) {
      const targetFile = resolveManifestFile(targetPath, file.path);
      await mkdir(dirname(targetFile), { recursive: true });
      await copyFile(absolutePath, targetFile);
      if (await sha256File(targetFile) !== file.sha256) throw new Error(`Ошибка копирования файла: ${file.path}`);
    }
    assertSqliteIntegrity(join(targetPath, "editor.sqlite"));
    await targetLock.release();
    targetLock = undefined;
    return manifest;
  } catch (error) {
    if (targetCreated) await cleanupCreatedDirectory(targetPath, targetLock);
    throw error;
  }
};
