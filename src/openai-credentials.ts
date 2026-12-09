/** Изолирует OpenAI учётные данные от браузера, файлов и логов. @module */
import { constants } from "node:fs";
import { access } from "node:fs/promises";
import { spawn } from "node:child_process";

/** Результат проверки наличия OpenAI учётных данных без возврата секрета. */
export interface OpenAiCredentialStatus {
  /** В Keychain сохранён непустой ключ. */
  keychainConfigured: boolean;
  /** Запущен установленный helper Keychain. */
  keychainAvailable: boolean;
  /** Процессу доступна переменная окружения с ключом. */
  environmentKeyAvailable: boolean;
}

/** Операции над защищённым хранилищем секрета. */
export interface OpenAiKeyStore {
  /** Читает ключ в память или возвращает undefined, если он ещё не сохранён. */
  read(): Promise<string | undefined>;
  /** Сохраняет непустой ключ в системное хранилище. */
  save(key: string): Promise<void>;
  /** Удаляет ключ; отсутствие сохранённого значения считается успехом. */
  delete(): Promise<void>;
  /** Проверяет доступность native helper без чтения ключа. */
  available(): Promise<boolean>;
}

/** Интерфейс выбора credentials для UI и неинтерактивных точек входа. */
export interface OpenAiCredentialManager {
  /** Возвращает безопасный статус без раскрытия ключа. */
  status(): Promise<OpenAiCredentialStatus>;
  /** Сохраняет пользовательский ключ в Keychain. */
  save(key: string): Promise<void>;
  /** Удаляет пользовательский ключ из Keychain. */
  delete(): Promise<void>;
  /** Возвращает секрет только после разрешения источника. */
  resolve(allowEnvironmentKey: boolean): Promise<{
    /** Секрет, передаваемый только адаптеру внешнего запроса. */
    key: string;
    /** Источник, выбранный менеджером после проверки согласия. */
    source: "keychain" | "environment";
  }>;
}

/** Команда, доступная в macOS helper для работы с системным Keychain. */
type KeychainOperation = "read" | "save" | "delete";

/** Путь к исполняемому Swift helper из env установленного приложения. */
const helperPath = (): string | undefined => process.env.EBB_KEYCHAIN_HELPER;

/** Запускает helper без аргументов с секретом и возвращает только его stdout. */
const runKeychainOperation = async (
  operation: KeychainOperation,
  input?: string,
): Promise<string | undefined> => {
  /** Путь к Swift helper из переменной окружения установленного приложения. */
  const executable = helperPath();
  if (!executable) throw new Error("Keychain доступен только в установленном macOS приложении");
  return await new Promise<string | undefined>(/** Управляет helper-процессом и завершает операцию по его статусу. */ (resolvePromise, reject) => {
    /** Дочерний процесс Keychain helper без ключа в argv или окружении. */
    const child = spawn(executable, ["--keychain", operation], { stdio: ["pipe", "pipe", "ignore"] });
    /** Буферы stdout helper, используемые только для результата чтения ключа. */
    const output: Buffer[] = [];
    child.stdout.on("data", /** Накапливает значение read, если helper вернул сохранённый ключ. */ (chunk: Buffer) => output.push(chunk));
    child.once("error", /** Скрывает детали окружения и отклоняет запуск helper. */ () => reject(new Error("Не удалось запустить системный Keychain helper")));
    child.once("close", /** Интерпретирует статусы read/save/delete без вывода секретов. */ (code) => {
      if (operation === "read" && code === 44) {
        resolvePromise(undefined);
        return;
      }
      if (code !== 0) {
        reject(new Error(`Операция Keychain завершилась с кодом ${String(code)}`));
        return;
      }
      /** Строковое значение, возвращённое helper после успешного чтения. */
      const value = Buffer.concat(output).toString("utf8").replace(/\r?\n$/u, "");
      resolvePromise(value || undefined);
    });
    child.stdin.end(input ?? "");
  });
};

/** Создаёт credentials manager с системным helper и выбранным источником окружения. */
export const createOpenAiCredentialManager = (
  store: OpenAiKeyStore,
  /** Возвращает ключ только для процесса, создающего менеджер. */
  readEnvironmentKey: () => string | undefined = function readEnvironmentKeyFromProcess() { return process.env.OPENAI_API_KEY; },
): OpenAiCredentialManager => ({
  /** Возвращает статусы наличия ключа, не раскрывая его байты. */
  status: async function getCredentialStatus() {
    /** Признак наличия системного helper. */
    const available = await store.available();
    /** Ключ временно считывается только для определения наличия. */
    const key = available ? await store.read() : undefined;
    return {
      keychainConfigured: Boolean(key),
      keychainAvailable: available,
      environmentKeyAvailable: Boolean(readEnvironmentKey()),
    };
  },
  /** Передаёт значение в хранилище через закрытый канал helper. */
  save: async function saveCredential(key) {
    if (key.length < 20 || key.length > 4096 || /[\r\n\0]/u.test(key)) throw new Error("OpenAI key имеет недопустимый формат");
    await store.save(key);
  },
  /** Удаляет сохранённый ключ без выдачи его содержимого. */
  delete: async function deleteCredential() { await store.delete(); },
  /** Разрешает Keychain приоритетно, а env только после явного согласия текущего процесса. */
  resolve: async function resolveCredential(allowEnvironmentKey) {
    if (await store.available()) {
      /** Значение, уже сохранённое в Keychain. */
      const stored = await store.read();
      if (stored) return { key: stored, source: "keychain" };
    }
    /** Env key из процесса, доступный только после явного согласия. */
    const environmentKey = readEnvironmentKey();
    if (environmentKey) {
      if (!allowEnvironmentKey) throw new Error("environment-key-consent-required");
      return { key: environmentKey, source: "environment" };
    }
    throw new Error("openai-key-not-configured");
  },
});

/** Хранилище ключа через Swift helper, встроенный в macOS app bundle. */
export const systemOpenAiKeyStore: OpenAiKeyStore = {
  /** Читает только существующий item и отличает отсутствие ключа от системной ошибки. */
  read: async function readKeychainValue() { return await runKeychainOperation("read"); },
  /** Передаёт ключ через stdin, не добавляя его к аргументам процесса. */
  save: async function saveKeychainValue(key) { await runKeychainOperation("save", key); },
  /** Удаляет generic password item приложения. */
  delete: async function deleteKeychainValue() { await runKeychainOperation("delete"); },
  /** Проверяет путь helper и исполнимость файла без отправки секрета. */
  available: async function isKeychainHelperAvailable() {
    /** Путь к Keychain helper из конфигурации установленного app bundle. */
    const executable = helperPath();
    if (!executable) return false;
    try { await access(executable, constants.X_OK); return true; } catch { return false; }
  },
};

/** Штатный manager для локального редактора и CLI. */
export const openAiCredentials = createOpenAiCredentialManager(systemOpenAiKeyStore);
