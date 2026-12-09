import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createOpenAiCredentialManager, type OpenAiKeyStore } from "../src/openai-credentials.js";
import { startEditorServer } from "../src/editor-service.js";

/** Временные каталоги теста безопасного управления OpenAI credentials. */
const temporaryDirectories: string[] = [];

/** Удаляет все временные базы после каждой проверки. */
afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

/** Проверяет выбор источника ключа и защиту credential endpoint локального сервера. */
describe("управление OpenAI credentials", () => {
  /** Менеджер, использующий простой in-memory store вместо macOS Keychain. */
  it("требует согласия на env-ключ и предпочитает сохранённое значение", async () => {
    let stored: string | undefined;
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
    const manager = createOpenAiCredentialManager(store, () => "synthetic-environment-key");
    await expect(manager.resolve(false)).rejects.toThrow("environment-key-consent-required");
    await expect(manager.resolve(true)).resolves.toEqual({ key: "synthetic-environment-key", source: "environment" });
    await manager.save("synthetic-keychain-test-value-123456");
    await expect(manager.resolve(false)).resolves.toEqual({ key: "synthetic-keychain-test-value-123456", source: "keychain" });
    expect(await manager.status()).toMatchObject({ keychainConfigured: true, keychainAvailable: true, environmentKeyAvailable: true });
  });

  /** Проверка принимает credential API только с точным loopback Origin и токеном страницы. */
  it("отказывает запросу к credential API без точного same-origin заголовка", async () => {
    const dataDirectory = await mkdtemp(join(tmpdir(), "ebb-credentials-"));
    temporaryDirectories.push(dataDirectory);
    let stored: string | undefined;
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
    const credentials = createOpenAiCredentialManager(store, () => "synthetic-environment-key");
    const server = await startEditorServer({ dataDirectory, port: 0, credentials });
    const origin = `http://127.0.0.1:${server.port}`;
    try {
      const page = await fetch(origin);
      const html = await page.text();
      const token = html.match(/const token = "([a-f0-9]+)";/u)?.[1];
      expect(token).toBeTruthy();
      const denied = await fetch(`${origin}/api/credentials/status`, {
        method: "POST",
        headers: { "x-ebb-token": token as string, "content-type": "application/json" },
        body: "{}",
      });
      expect(denied.status).toBe(403);
      const consent = await fetch(`${origin}/api/credentials/environment-consent`, {
        method: "POST",
        headers: { origin, "x-ebb-token": token as string, "content-type": "application/json" },
        body: JSON.stringify({ confirm: true }),
      });
      expect(consent.status).toBe(200);
      expect(await consent.json()).toMatchObject({ environmentKeyAvailable: true, environmentKeyConsent: true });
      const save = await fetch(`${origin}/api/credentials/save`, {
        method: "POST",
        headers: { origin, "x-ebb-token": token as string, "content-type": "application/json" },
        body: JSON.stringify({ key: "synthetic-keychain-test-value-123456" }),
      });
      const saved = await save.json() as Record<string, unknown>;
      expect(save.status).toBe(200);
      expect(saved).toMatchObject({ keychainConfigured: true, environmentKeyConsent: false });
      expect(JSON.stringify(saved)).not.toContain("synthetic-keychain-test-value-123456");
      const health = await fetch(`${origin}/health`);
      expect(health.status).toBe(200);
    } finally {
      await server.close();
    }
  });
});
