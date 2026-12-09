import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { configDefaults, defineConfig } from "vitest/config";

/** Изолированный тестовый корень guard-кеша в доступном каталоге временных файлов. */
const testGuardHome = mkdtempSync(join(tmpdir(), "ebb-style-dna-vitest-"));

process.env.NODE_ENV = "test";
process.env.EBB_STYLE_DNA_TEST_GUARD_HOME = testGuardHome;
mkdirSync(join(testGuardHome, ".cache", "ebb-style-dna", "locks"), { recursive: true, mode: 0o700 });
process.on("exit", () => rmSync(testGuardHome, { recursive: true, force: true }));

export default defineConfig({
  test: { exclude: [...configDefaults.exclude, "**/release/**"] },
});
