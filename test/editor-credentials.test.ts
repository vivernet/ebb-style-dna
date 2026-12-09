import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createOpenAiCredentialManager, type OpenAiKeyStore } from "../src/openai-credentials.js";
import { startEditorServer } from "../src/editor-service.js";

/** Временные каталоги теста безопасного управления OpenAI credentials. */
const temporaryDirectories: string[] = [];

/** Удаляет все временные базы после каждой проверки. */
afterEach(
  /** Удаляет все изолированные временные каталоги после сценариев. */
  async () => {
    await Promise.all(temporaryDirectories.splice(0).map(
      /** Удаляет отдельную временную папку завершившегося сценария. */
      (directory) => rm(directory, { recursive: true, force: true }),
    ));
  },
);

/** Проверяет выбор источника ключа и защиту credential endpoint локального сервера. */
describe("управление OpenAI credentials",
  /** Выполняет сценарии credentials с изолированными зависимостями. */
  () => {
  /** Менеджер, использующий простой in-memory store вместо macOS Keychain. */
  it("требует согласия на env-ключ и предпочитает сохранённое значение",
    /** Проверяет выбор источника ключа и приоритет сохранённого значения. */
    async () => {
    /** Значение, временно сохранённое fake-хранилищем. */
    let stored: string | undefined;
    /** Подмена Keychain безопасным in-memory хранилищем для этого теста. */
    const store: OpenAiKeyStore = {
      /** Возвращает текущее тестовое значение. */
      read: async () => stored,
      /** Сохраняет тестовый ключ. */
      save: async (key) => { stored = key; },
      /** Удаляет тестовый ключ. */
      delete: async () => { stored = undefined; },
      /** Имитирует доступность Keychain в macOS. */
      available: async () => true,
    };
    /** Менеджер с фиктивным env-ключом, не выполняющий сетевой запрос. */
    const manager = createOpenAiCredentialManager(store,
      /** Возвращает только синтетический ключ для теста согласия. */
      () => "synthetic-environment-key",
    );
    await expect(manager.resolve(false)).rejects.toThrow("environment-key-consent-required");
    await expect(manager.resolve(true)).resolves.toEqual({ key: "synthetic-environment-key", source: "environment" });
    await manager.save("synthetic-keychain-test-value-123456");
    await expect(manager.resolve(false)).resolves.toEqual({ key: "synthetic-keychain-test-value-123456", source: "keychain" });
    expect(await manager.status()).toMatchObject({ keychainConfigured: true, keychainAvailable: true, environmentKeyAvailable: true });
  });

  /** Проверяет изолированный сервер с локальными учётными данными и запретом cross-origin запроса. */
  it("отказывает запросу к credential API без точного same-origin заголовка",
    /** Проверяет защиту credential endpoint на изолированном локальном сервере. */
    async () => {
    /** Временная база тестового сервера, удаляемая после завершения теста. */
    const dataDirectory = await mkdtemp(join(tmpdir(), "ebb-credentials-"));
    temporaryDirectories.push(dataDirectory);
    /** Значение для fake Keychain, не связанное с учётной записью пользователя. */
    let stored: string | undefined;
    /** In-memory хранилище вместо настоящего macOS Keychain. */
    const store: OpenAiKeyStore = {
      /** Возвращает сохранённое тестовое значение. */
      read: async () => stored,
      /** Сохраняет тестовое значение в памяти. */
      save: async (key) => { stored = key; },
      /** Удаляет тестовое значение. */
      delete: async () => { stored = undefined; },
      /** Имитирует доступность Keychain helper. */
      available: async () => true,
    };
    /** Тестовый менеджер выдаёт лишь искусственный env-ключ. */
    const credentials = createOpenAiCredentialManager(store,
      /** Возвращает тестовую строку без внешнего API-вызова. */
      () => "synthetic-environment-key",
    );
    /** Локальный сервер редактора с подменённым менеджером учётных данных. */
    const server = await startEditorServer({ dataDirectory, port: 0, credentials });
    /** Loopback origin, соответствующий случайному порту локального сервера. */
    const origin = `http://127.0.0.1:${server.port}`;
    try {
      /** HTML локального интерфейса для проверки same-origin сессии. */
      const page = await fetch(origin);
      /** Текст страницы, содержащий сессионный токен. */
      const html = await page.text();
      /** Токен, выданный интерфейсом для локальных credential запросов. */
      const token = html.match(/const token = "([a-f0-9]+)";/u)?.[1];
      expect(token).toBeTruthy();
      /** Запрос без Origin, который сервер должен отвергнуть. */
      const denied = await fetch(`${origin}/api/credentials/status`, {
        method: "POST",
        headers: { "x-ebb-token": token as string, "content-type": "application/json" },
        body: "{}",
      });
      expect(denied.status).toBe(403);
      /** Явное согласие на синтетический ключ окружения. */
      const consent = await fetch(`${origin}/api/credentials/environment-consent`, {
        method: "POST",
        headers: { origin, "x-ebb-token": token as string, "content-type": "application/json" },
        body: JSON.stringify({ confirm: true }),
      });
      expect(consent.status).toBe(200);
      expect(await consent.json()).toMatchObject({ environmentKeyAvailable: true, environmentKeyConsent: true });
      /** Сохранение тестового ключа без его возврата в ответе API. */
      const save = await fetch(`${origin}/api/credentials/save`, {
        method: "POST",
        headers: { origin, "x-ebb-token": token as string, "content-type": "application/json" },
        body: JSON.stringify({ key: "synthetic-keychain-test-value-123456" }),
      });
      /** Безопасный статусный ответ, который не должен содержать секрет. */
      const saved = await save.json() as Record<string, unknown>;
      expect(save.status).toBe(200);
      expect(saved).toMatchObject({ keychainConfigured: true, environmentKeyConsent: false });
      expect(JSON.stringify(saved)).not.toContain("synthetic-keychain-test-value-123456");
      /** Проверка готовности сервера после операций с credentials. */
      const health = await fetch(`${origin}/health`);
      expect(health.status).toBe(200);
    } finally {
      await server.close();
    }
  });
});
