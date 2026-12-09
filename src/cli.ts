#!/usr/bin/env node
import { mkdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { describePassport, createHandoff, validatePassport } from "./operations.js";
import { analyzeReferenceCatalog, createReferenceDraft } from "./reference-analysis.js";
import { importReferenceManifest } from "./reference-catalog.js";
import { stylePassportSchema } from "./style.js";
import { startEditorServer } from "./editor-service.js";
import { EditorStore } from "./editor-store.js";
import { importExecutionResponse, recoverInterruptedExecutions } from "./execution.js";
import { runOpenAiAttempt } from "./openai-adapter.js";
import { runMcpServer } from "./mcp.js";
import { createStaticPilot, importStaticExternalReturn, prepareStaticExternalJob, validateStaticVariantManifest, validateStaticVisualAssessment } from "./static-3d-assets.js";
import { createAnimatedPilot, validateAnimatedVariantManifest } from "./animated-3d-assets.js";
import { startAnimated3dServer } from "./animated-3d-server.js";
import { createDataBackup, restoreDataBackup } from "./data-backup.js";
import { acquireDataDirectoryLock } from "./data-directory-lock.js";
import { openAiCredentials } from "./openai-credentials.js";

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

/** Выполняет команду очереди под общей блокировкой каталога редактора. */
const withLockedExecutionStore = async <T>(
  requestedDirectory: string,
  action: string,
  run: (store: EditorStore, dataDirectory: string) => Promise<T>,
): Promise<T> => {
  const dataDirectory = resolve(requestedDirectory);
  await mkdir(dataDirectory, { recursive: true });
  const lock = await acquireDataDirectoryLock(dataDirectory, `CLI execution ${action}`);
  let store: EditorStore | undefined;
  try {
    store = new EditorStore(dataDirectory);
    await recoverInterruptedExecutions(store, dataDirectory);
    return await run(store, dataDirectory);
  } finally {
    store?.close();
    await lock.release();
  }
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
  if (args[0] === "backup") {
    const [action, sourcePath, destinationPath, ...extra] = args.slice(1);
    if (!action || !sourcePath || !destinationPath || extra.length > 0) {
      throw new Error("Использование: backup <create|restore> <каталог-источник> <новый-каталог-назначение>");
    }
    const manifest = action === "create"
      ? await createDataBackup(sourcePath, destinationPath)
      : action === "restore"
        ? await restoreDataBackup(sourcePath, destinationPath)
        : undefined;
    if (!manifest) throw new Error("Действие backup должно быть create или restore");
    process.stdout.write(`${JSON.stringify(manifest, null, 2)}\n`);
    return;
  }
  if (args[0] === "mcp") {
    const options = parseOptions(args.slice(1));
    const dataDirectory = resolve(optionText(options, "--data-dir"));
    if ([...options.keys()].some(
      /** Отклоняет не относящиеся к каталогу параметры MCP-сервера. */
      (key) => key !== "--data-dir",
    )) throw new Error("Для mcp поддерживается только --data-dir");
    await runMcpServer(dataDirectory);
    return;
  }
  if (args[0] === "execution") {
    const [action, ...rest] = args.slice(1);
    if (action === "export") {
      const [dataDir, attemptId, outputPath] = rest;
      if (!dataDir || !attemptId) throw new Error("Использование: execution export <data-dir> <attempt-id> [output.json]");
      await withLockedExecutionStore(dataDir, action,
        /** Экспортирует манифест попытки в файл или stdout. */
        async (store) => {
        const attempt = store.getExecutionAttempt(attemptId);
        if (!attempt) throw new Error("Попытка не найдена");
        const content = `${JSON.stringify(attempt.manifest, null, 2)}\n`;
        if (outputPath) await (await import("node:fs/promises")).writeFile(resolve(outputPath), content, "utf8");
        else process.stdout.write(content);
        });
      return;
    }
    if (action === "get") {
      const [dataDir, attemptId] = rest;
      if (!dataDir || !attemptId) throw new Error("Использование: execution get <data-dir> <attempt-id>");
      await withLockedExecutionStore(dataDir, action,
        /** Выводит сохранённое состояние попытки. */
        async (store) => {
        const attempt = store.getExecutionAttempt(attemptId);
        if (!attempt) throw new Error("Попытка не найдена");
        process.stdout.write(`${JSON.stringify(attempt, null, 2)}\n`);
        });
      return;
    }
    if (action === "import") {
      const [dataDir, responseFile] = rest;
      if (!dataDir || !responseFile) throw new Error("Использование: execution import <data-dir> <response.json>");
      await withLockedExecutionStore(dataDir, action,
        /** Проверяет и импортирует ответ внешнего исполнителя. */
        async (store, dataDirectory) => {
        const response = JSON.parse(await readFile(responseFile, "utf8")) as unknown;
        const attempt = await importExecutionResponse(store, dataDirectory, response);
        process.stdout.write(`${JSON.stringify(attempt, null, 2)}\n`);
        });
      return;
    }
    if (action === "run") {
      const [dataDir, attemptId] = rest;
      if (!dataDir || !attemptId) throw new Error("Использование: execution run <data-dir> <attempt-id>");
      await withLockedExecutionStore(dataDir, action,
        /** Запускает сохранённую попытку через настроенный адаптер. */
        async (store, dataDirectory) => {
        const attempt = store.getExecutionAttempt(attemptId);
        if (!attempt) throw new Error("Попытка не найдена");
        /** Ключ берётся из настроенного хранилища перед запуском попытки. */
        const apiKey = (await openAiCredentials.resolve(false)).key;
        process.stdout.write(`${JSON.stringify(await runOpenAiAttempt(store, dataDirectory, attempt, apiKey), null, 2)}\n`);
        });
      return;
    }
    if (action === "start" || action === "fail") {
      const [dataDir, attemptId, ...messageParts] = rest;
      if (!dataDir || !attemptId) throw new Error(`Использование: execution ${action} <data-dir> <attempt-id>${action === "fail" ? " <сообщение>" : ""}`);
      await withLockedExecutionStore(dataDir, action,
        /** Запускает внешнюю попытку или фиксирует её безопасную ошибку. */
        async (store) => {
        const attempt = store.getExecutionAttempt(attemptId);
        if (!attempt) throw new Error("Попытка не найдена");
        if (action === "start") {
          if (attempt.mode !== "agent" || !store.claimAgentAttempt(attemptId)) throw new Error("Внешняя попытка уже запущена или закрыта");
        } else if (!messageParts.length || !store.failExecutionAttempt(attemptId, messageParts.join(" "))) {
          throw new Error("Нельзя завершить попытку с этой ошибкой");
        }
        process.stdout.write(`${JSON.stringify(store.getExecutionAttempt(attemptId), null, 2)}\n`);
        });
      return;
    }
    throw new Error("Использование: execution <export|get|import|run|start|fail> ...");
  }
  if (args[0] === "serve") {
    const options = parseOptions(args.slice(1));
    const unknownOption = [...options.keys()].find(
      /** Отклоняет неподдерживаемые параметры запуска сервера. */
      (key) => !["--data-dir", "--port"].includes(key),
    );
    if (unknownOption) throw new Error(`Неизвестный параметр: ${unknownOption}`);
    const portText = options.get("--port");
    const port = portText === undefined ? 4173 : Number(optionText(options, "--port"));
    if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("Порт должен быть целым числом от 0 до 65535");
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
  if (args[0] === "static-3d") {
    const [action, ...rest] = args.slice(1);
    if (action === "pilot") {
      const [passportPath, descriptionsPath, outputPath] = rest;
      if (!passportPath || !descriptionsPath || !outputPath || rest.length !== 3) {
        throw new Error("Использование: static-3d pilot <passport.json> <free-descriptions.json> <каталог-вывода>");
      }
      const variants = await createStaticPilot(passportPath, descriptionsPath, outputPath);
      process.stdout.write(`${JSON.stringify({ count: variants.length, variants: variants.map(
        /** Сокращает публичный вывод пилота до ID и метода слота. */
        ({ variantId, briefId, method }) => ({ variantId, briefId, method }),
      ) }, null, 2)}\n`);
      return;
    }
    if (action === "validate") {
      const [manifestPath, ...unexpected] = rest;
      if (!manifestPath || unexpected.length > 0) throw new Error("Использование: static-3d validate <variant-manifest.json>");
      const manifest = await validateStaticVariantManifest(manifestPath);
      process.stdout.write(`${JSON.stringify({ variantId: manifest.variantId, glb: manifest.artifacts.glbMetrics, frame: manifest.artifacts.frameMetrics }, null, 2)}\n`);
      return;
    }
    if (action === "assess") {
      const [assessmentPath, ...unexpected] = rest;
      if (!assessmentPath || unexpected.length > 0) throw new Error("Использование: static-3d assess <visual-assessment.json>");
      const assessment = await validateStaticVisualAssessment(assessmentPath);
      process.stdout.write(`${JSON.stringify({ variantId: assessment.variantId, technicalStatus: assessment.technicalStatus, ownerDecision: assessment.ownerDecision, viewer: assessment.viewer }, null, 2)}\n`);
      return;
    }
    if (action === "prepare-return") {
      const [manifestPath, outputPath, ...unexpected] = rest;
      if (!manifestPath || !outputPath || unexpected.length > 0) throw new Error("Использование: static-3d prepare-return <variant-manifest.json> <каталог-пакета>");
      process.stdout.write(`${await prepareStaticExternalJob(manifestPath, outputPath)}\n`);
      return;
    }
    if (action === "import-return") {
      const [returnManifestPath, acceptedRoot, ...unexpected] = rest;
      if (!returnManifestPath || !acceptedRoot || unexpected.length > 0) throw new Error("Использование: static-3d import-return <return-manifest.json> <каталог-принятых-версий>");
      process.stdout.write(`${await importStaticExternalReturn(returnManifestPath, acceptedRoot)}\n`);
      return;
    }
    throw new Error("Использование: static-3d <pilot|validate|assess|prepare-return|import-return> ...");
  }
  if (args[0] === "animated-3d") {
    const [action, ...rest] = args.slice(1);
    if (action === "pilot") {
      const [staticManifestPath, outputPath, ...optionArguments] = rest;
      if (!staticManifestPath || !outputPath) throw new Error("Использование: animated-3d pilot <static-variant-manifest.json> <новый-каталог> [--blender <команда>]");
      const options = parseOptions(optionArguments);
      const unknownOption = [...options.keys()].find(/** Обрабатывает значение текущего шага. */ (key) => key !== "--blender");
      if (unknownOption) throw new Error(`Неизвестный параметр: ${unknownOption}`);
      const manifest = await createAnimatedPilot(staticManifestPath, outputPath, {
        ...(options.has("--blender") ? { blenderExecutable: optionText(options, "--blender") } : {}),
      });
      process.stdout.write(`${JSON.stringify({ variantId: manifest.variantId, manifest: resolve(outputPath, "manifest.json"), clip: manifest.animation.clipName, frames: manifest.artifacts.frames.length }, null, 2)}\n`);
      return;
    }
    if (action === "validate") {
      const [manifestPath, ...unexpected] = rest;
      if (!manifestPath || unexpected.length > 0) throw new Error("Использование: animated-3d validate <animation-manifest.json>");
      const manifest = await validateAnimatedVariantManifest(manifestPath);
      process.stdout.write(`${JSON.stringify({ variantId: manifest.variantId, clip: manifest.animation.clipName, frameCount: manifest.animation.frameCount, browserReport: manifest.browserReport ?? null, stakeEngineIntegration: manifest.stakeEngineIntegration }, null, 2)}\n`);
      return;
    }
    if (action === "serve") {
      const [rootPath, ...optionArguments] = rest;
      if (!rootPath) throw new Error("Использование: animated-3d serve <каталог-пакета> [--port <порт>]");
      const options = parseOptions(optionArguments);
      if ([...options.keys()].some(/** Обрабатывает значение текущего шага. */ (key) => key !== "--port")) throw new Error("Для animated-3d serve поддерживается только --port");
      const portText = options.get("--port");
      const port = portText === undefined ? 4174 : Number(optionText(options, "--port"));
      if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("Порт должен быть целым числом от 0 до 65535");
      const server = await startAnimated3dServer({ rootDirectory: resolve(rootPath), port });
      process.stdout.write(`Локальный анимационный стенд: http://127.0.0.1:${server.port}/\nStake Engine: отложено\n`);
      await new Promise<void>(/** Обрабатывает значение текущего шага. */ (resolvePromise) => {
        const shutdown = /** Обрабатывает значение текущего шага. */ (): void => {
          void server.close().then(resolvePromise).catch(/** Обрабатывает значение текущего шага. */ (error: unknown) => {
            process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
            process.exitCode = 1;
            resolvePromise();
          });
        };
        process.once("SIGINT", shutdown);
        process.once("SIGTERM", shutdown);
      });
      return;
    }
    throw new Error("Использование: animated-3d <pilot|validate|serve> ...");
  }
  const [command, file, briefId] = args;
  if (!command || !file || !["validate", "describe", "handoff"].includes(command)) {
    throw new Error("Использование: ebb-style-dna <validate|describe|handoff> <passport.json> [brief-id], serve [--data-dir <path>] [--port <port>], execution <export|get|import|run|start|fail> ..., static-3d <pilot|validate|assess|prepare-return|import-return> ..., animated-3d <pilot|validate|serve> ... или mcp --data-dir <path>");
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
