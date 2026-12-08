import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig } from "vitest/config";

/** Изолированный home, чтобы тесты не зависели от доступности домашнего каталога исполнителя. */
const testHome = mkdtempSync(join(tmpdir(), "ebb-style-dna-vitest-"));

process.env.HOME = testHome;
mkdirSync(join(testHome, ".cache", "ebb-style-dna", "locks"), { recursive: true, mode: 0o700 });
process.on("exit", () => rmSync(testHome, { recursive: true, force: true }));

export default defineConfig({
  test: {},
});
