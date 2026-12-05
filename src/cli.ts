#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { describePassport, createHandoff, validatePassport } from "./operations.js";
import { analyzeReferenceCatalog, createReferenceDraft } from "./reference-analysis.js";
import { importReferenceManifest } from "./reference-catalog.js";
import { stylePassportSchema } from "./style.js";
import { startEditorServer } from "./editor-service.js";

/** Извлекает значения и переключатели из аргументов вложенной команды. */
const parseOptions = (args: string[]): Map<string, string | true> => {
  const options = new Map<string, string | true>();
  for (let index = 0; index < args.length; index += 1) {
    const current = args[index];
    if (!current?.startsWith("--")) throw new Error(`Неожиданный аргумент: ${current ?? ""}`);
    const next = args[index + 1];
    if (!next || next.startsWith("--")) {
      options.set(current, true);
    } else {
      options.set(current, next);
      index += 1;
    }
  }
  return options;
};

/** Требует текстовое значение обязательного флага команды. */
const optionText = (options: Map<string, string | true>, key: string): string => {
  const value = options.get(key);
  if (typeof value !== "string" || value.length === 0) throw new Error(`Укажите ${key} и его значение`);
  return value;
};

/** Выполняет импорт, анализ или сборку черновика референсов. */
const runReferenceCommand = async (args: string[]): Promise<void> => {
  const [action, target, ...rawOptions] = args;
  if (!action || !target || !["import", "analyze", "draft"].includes(action)) {
    throw new Error("Использование: ebb-style-dna references <import|analyze|draft> <manifest|catalog-id> [options]");
  }
  if (action === "import") {
    if (rawOptions.length > 0) throw new Error("Команда import принимает только путь к манифесту");
    const result = await importReferenceManifest(target);
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return;
  }
  const options = parseOptions(rawOptions);
  if (action === "analyze") {
    const allowedOptions = new Set(["--local-only", "--analyzer", "--recipient", "--confirm-transfer"]);
    const unknownOption = [...options.keys()].find(
      /** Отклоняет незнакомые параметры до начала внешнего вызова. */
      (key) => !allowedOptions.has(key),
    );
    if (unknownOption) throw new Error(`Неизвестный параметр: ${unknownOption}`);
    const localOnly = options.get("--local-only") === true;
    if (localOnly && (options.has("--analyzer") || options.has("--recipient") || options.has("--confirm-transfer"))) {
      throw new Error("Режим --local-only нельзя совмещать с параметрами внешнего анализатора");
    }
    if (options.get("--confirm-transfer") === true && options.get("--analyzer") !== "http") {
      throw new Error("Параметр --confirm-transfer применяется только к --analyzer http");
    }
    if (options.has("--recipient") && options.get("--analyzer") !== "http") {
      throw new Error("Параметр --recipient применяется только к --analyzer http");
    }
    const record = await analyzeReferenceCatalog(target, {
      localOnly,
      ...(!localOnly ? { analyzer: optionText(options, "--analyzer") } : {}),
      ...(options.has("--recipient") ? { recipient: optionText(options, "--recipient") } : {}),
      confirmTransfer: options.get("--confirm-transfer") === true,
    });
    process.stdout.write(`${JSON.stringify({
      styleId: record.styleId,
      analysisVersion: record.analysisVersion,
      analysisStatus: record.analysisStatus,
      analysisNote: record.analysisNote,
      observationCount: record.observations.length,
      externalTransfers: record.transferApprovals?.length ?? 0,
    }, null, 2)}\n`);
    return;
  }
  const allowedOptions = new Set(["--passport", "--out"]);
  const unknownOption = [...options.keys()].find(
    /** Отклоняет опечатки в параметрах до создания выходных файлов. */
    (key) => !allowedOptions.has(key),
  );
  if (unknownOption) throw new Error(`Неизвестный параметр: ${unknownOption}`);
  const result = await createReferenceDraft(
    target,
    optionText(options, "--passport"),
    optionText(options, "--out"),
  );
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
};

/** Выполняет команду CLI и направляет ошибки в stderr с ненулевым кодом. */
async function main(args: string[]): Promise<void> {
  if (args[0] === "serve") {
    const options = parseOptions(args.slice(1));
    const unknownOption = [...options.keys()].find(
      /** Отклоняет неподдерживаемые параметры запуска сервера. */
      (key) => !["--data-dir", "--port"].includes(key),
    );
    if (unknownOption) throw new Error(`Неизвестный параметр: ${unknownOption}`);
    const portText = options.get("--port");
    const port = portText === undefined ? 4173 : Number(optionText(options, "--port"));
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Порт должен быть целым числом от 1 до 65535");
    const dataDirectory = options.has("--data-dir")
      ? resolve(optionText(options, "--data-dir"))
      : resolve(process.cwd(), ".ebb-style-dna/editor");
    const server = await startEditorServer({ dataDirectory, port });
    process.stdout.write(`Локальный редактор открыт: http://127.0.0.1:${server.port}/\nКаталог данных: ${dataDirectory}\n`);
    await new Promise<void>(
      /** Ожидает сигнала завершения сервера. */
      (resolvePromise) => {
      /** Закрывает HTTP сервер по сигналу завершения процесса. */
      const shutdown = (): void => {
        void server.close().then(resolvePromise).catch(
          /** Выводит ошибку остановки и завершает ожидание команды. */
          (error: unknown) => {
          process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
          process.exitCode = 1;
          resolvePromise();
          },
        );
      };
      process.once("SIGINT", shutdown);
      process.once("SIGTERM", shutdown);
      },
    );
    return;
  }
  if (args[0] === "references") {
    await runReferenceCommand(args.slice(1));
    return;
  }
  const [command, file, briefId] = args;
  if (!command || !file || !["validate", "describe", "handoff"].includes(command)) {
    throw new Error("Использование: ebb-style-dna <validate|describe|handoff> <passport.json> [brief-id], ebb-style-dna serve [--data-dir <path>] [--port <port>] или ebb-style-dna references <import|analyze|draft> ...");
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
