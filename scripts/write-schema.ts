import { mkdir, writeFile } from "node:fs/promises";
import { stylePassportJsonSchema } from "../src/style.js";

/** Обновляет версионируемую JSON Schema из единого Zod-контракта. */
async function main(): Promise<void> {
  await mkdir("schema", { recursive: true });
  await writeFile("schema/style-passport.schema.json", `${JSON.stringify(stylePassportJsonSchema, null, 2)}\n`);
}

await main();
