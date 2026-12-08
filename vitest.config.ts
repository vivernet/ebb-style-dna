import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig } from "vitest/config";

/** Изолированный XDG cache, чтобы тесты не зависели от доступности домашнего каталога исполнителя. */
const testCacheHome = mkdtempSync(join(tmpdir(), "ebb-style-dna-vitest-"));

process.env.XDG_CACHE_HOME = testCacheHome;
mkdirSync(join(testCacheHome, "ebb-style-dna", "locks"), { recursive: true, mode: 0o700 });
process.on("exit", () => rmSync(testCacheHome, { recursive: true, force: true }));

export default defineConfig({
  test: {},
});
