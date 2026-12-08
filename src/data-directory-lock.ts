import { randomUUID } from "node:crypto";
import { open, readFile, rm } from "node:fs/promises";
import { resolve } from "node:path";

/** Имя временного маркера эксклюзивного доступа к каталогу редактора. */
const DATA_DIRECTORY_LOCK_FILE = ".ebb-style-dna-process.lock";

/** Данные владельца локального маркера блокировки. */
interface DataDirectoryLockRecord {
  /** Случайный токен, позволяющий удалить только собственный маркер. */
  lockId: string;
  /** PID процесса, использующего каталог. */
  pid: number;
  /** Цель блокировки для диагностики пользователя. */
  purpose: string;
  /** Время начала эксклюзивного доступа. */
  createdAt: string;
}

/** Полученная блокировка каталога с безопасным освобождением. */
export interface DataDirectoryLock {
  /** Снимает маркер, только если он всё ещё принадлежит этому вызову. */
  release(): Promise<void>;
}

/**
 * Возвращает путь к маркеру текущего использования каталога.
 * @param dataDirectory Абсолютный или относительный каталог приложения.
 * @returns Путь к скрытому JSON-файлу блокировки.
 */
export const dataDirectoryLockPath = (dataDirectory: string): string =>
  resolve(dataDirectory, DATA_DIRECTORY_LOCK_FILE);

/** Определяет, существует ли процесс с указанным PID в текущей ОС. */
const isProcessAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
};

/**
 * Захватывает каталог данных до закрытия сервера или завершения файловой операции.
 * @param dataDirectory Существующий каталог SQLite и файлов приложения.
 * @param purpose Короткое описание операции для сообщения об активном процессе.
 * @returns Дескриптор, снимающий свой маркер после завершения работы.
 * @throws Если каталог уже используется живым процессом или маркер нельзя разобрать.
 */
export const acquireDataDirectoryLock = async (
  dataDirectory: string,
  purpose: string,
): Promise<DataDirectoryLock> => {
  const markerPath = dataDirectoryLockPath(dataDirectory);
  const lockId = randomUUID();
  const record: DataDirectoryLockRecord = {
    lockId,
    pid: process.pid,
    purpose,
    createdAt: new Date().toISOString(),
  };

  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const marker = await open(markerPath, "wx", 0o600);
      try {
        await marker.writeFile(`${JSON.stringify(record)}\n`, "utf8");
        await marker.sync();
      } catch (error) {
        await marker.close();
        await rm(markerPath, { force: true });
        throw error;
      }
      await marker.close();
      return {
        release: /** Снимает созданный этим вызовом маркер, не трогая чужую блокировку. */ async () => {
          try {
            const current = JSON.parse(await readFile(markerPath, "utf8")) as Partial<DataDirectoryLockRecord>;
            if (current.lockId === lockId) await rm(markerPath);
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
          }
        },
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      let existing: Partial<DataDirectoryLockRecord>;
      try {
        existing = JSON.parse(await readFile(markerPath, "utf8")) as Partial<DataDirectoryLockRecord>;
      } catch {
        throw new Error("Каталог данных занят или содержит повреждённый маркер процесса; проверьте, остановлен ли редактор");
      }
      if (!Number.isInteger(existing.pid) || (existing.pid as number) < 1) {
        throw new Error("Маркер процесса каталога данных повреждён; проверьте, остановлен ли редактор");
      }
      if (isProcessAlive(existing.pid as number)) {
        throw new Error(`Каталог данных используется процессом ${existing.pid} (${existing.purpose ?? "неизвестная операция"})`);
      }
      await rm(markerPath, { force: true });
    }
  }
  throw new Error("Не удалось получить блокировку каталога данных после удаления устаревшего маркера");
};
