#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import { describePassport, createHandoff, validatePassport } from "./operations.js";
import { stylePassportSchema } from "./style.js";

/** Выполняет команду CLI и направляет ошибки в stderr с ненулевым кодом. */
async function main(args: string[]): Promise<void> {
  const [command, file, briefId] = args;
  if (!command || !file || !["validate", "describe", "handoff"].includes(command)) {
    throw new Error("Использование: ebb-style-dna <validate|describe|handoff> <passport.json> [brief-id]");
  }
  const raw = await readFile(file, "utf8");
  let input: unknown;
  try {
    input = JSON.parse(raw);
  } catch (error) {
    throw new Error(`Некорректный JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
  const issues = validatePassport(input);
  if (issues.length) throw new Error(issues.join("\n"));
  const passport = stylePassportSchema.parse(input);
  if (command === "validate") {
    process.stdout.write("Паспорт и брифы корректны.\n");
  } else if (command === "describe") {
    process.stdout.write(describePassport(passport));
  } else {
    if (!briefId) throw new Error("Для handoff укажите ID брифа");
    process.stdout.write(createHandoff(passport, briefId));
  }
}

main(process.argv.slice(2)).catch(
  /** Печатает диагностику и устанавливает ненулевой статус завершения. */
  (error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
  },
);
