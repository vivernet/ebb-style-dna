import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, readFile, rm } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { userInfo } from "node:os";
import { DatabaseSync } from "node:sqlite";

/** Имя временного маркера эксклюзивного доступа к каталогу редактора. */
const DATA_DIRECTORY_LOCK_FILE = ".ebb-style-dna-process.lock";

/** Подкаталог системного кеша для стабильных межпроцессных guard-баз. */
const DATA_DIRECTORY_GUARD_DIRECTORY = join(".cache", "ebb-style-dna", "locks");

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

/** Возвращает внешний постоянный SQLite-файл, не затрагиваемый очисткой каталога данных.
 * Использует home из системной записи пользователя, а не изменяемые переменные среды.
 * @param dataDirectory Существующий каталог приложения.
 * @returns Путь guard-файла по хэшу канонического пути каталога.
 */
export const dataDirectoryGuardPath = (dataDirectory: string): string => {
  const canonicalPath = realpathSync(dataDirectory);
  const directoryHash = createHash("sha256").update(canonicalPath).digest("hex");
  const testGuardHome = process.env.NODE_ENV === "test" ? process.env.EBB_STYLE_DNA_TEST_GUARD_HOME : undefined;
  const stableHome = testGuardHome && testGuardHome.startsWith("/") ? testGuardHome : userInfo().homedir;
  return join(stableHome, DATA_DIRECTORY_GUARD_DIRECTORY, `${directoryHash}.sqlite`);
};

/**
 * Захватывает каталог данных до закрытия сервера или завершения файловой операции.
 * @param dataDirectory Существующий каталог SQLite и файлов приложения.
 * @param purpose Короткое описание операции для сообщения об активном процессе.
 * @returns Дескриптор, снимающий свой маркер после завершения работы.
 * @throws Если каталог занят процессом с SQLite-блокировкой или невозможно записать маркер.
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

  const guardPath = dataDirectoryGuardPath(dataDirectory);
  await mkdir(dirname(guardPath), { recursive: true, mode: 0o700 });
  const guard = new DatabaseSync(guardPath);
  try {
    guard.exec("PRAGMA busy_timeout=0");
    let acquired = false;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        guard.exec("BEGIN EXCLUSIVE");
        acquired = true;
        break;
      } catch (error) {
        if (attempt === 4) throw error;
        // При первом одновременном открытии SQLite-файла файловая и транзакционная блокировки
        // могут кратко пересечься до того, как один из процессов установит постоянный lock.
        await new Promise(/** Повторяет попытку после краткого освобождения файловой блокировки. */
          (resolve) => setTimeout(resolve, (attempt + 1) * 10));
      }
    }
    if (!acquired) throw new Error("Не удалось получить SQLite-блокировку каталога данных");
  } catch {
    guard.close();
    throw new Error("Каталог данных используется процессом с эксклюзивной блокировкой; дождитесь завершения операции или остановите редактор");
  }

  try {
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
          release: /** Снимает созданный этим вызовом маркер и освобождает SQLite-захват. */ async () => {
            try {
              const current = JSON.parse(await readFile(markerPath, "utf8")) as Partial<DataDirectoryLockRecord>;
              if (current.lockId === lockId) await rm(markerPath);
            } catch (error) {
              if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
            } finally {
              try { guard.exec("ROLLBACK"); } catch { /* Закрытие соединения также снимает SQLite-блокировку. */ }
              guard.close();
            }
          },
        };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        // BEGIN EXCLUSIVE уже доказал, что ни один штатный пользователь не держит каталог.
        // PID в диагностическом маркере может повторно использовать ОС, поэтому он не определяет владение lock.
        await rm(markerPath, { force: true });
      }
    }
    throw new Error("Не удалось получить блокировку каталога данных после удаления устаревшего маркера");
  } catch (error) {
    try { guard.exec("ROLLBACK"); } catch { /* Закрытие соединения снимает блокировку после ошибки. */ }
    guard.close();
    throw error;
  }
};
