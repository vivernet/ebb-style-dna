import { createInterface } from "node:readline";
import { once } from "node:events";
import { mkdir } from "node:fs/promises";
import { EditorStore } from "./editor-store.js";
import { enqueueExecution, importExecutionResponse, recoverInterruptedExecutions } from "./execution.js";
import { acquireDataDirectoryLock } from "./data-directory-lock.js";

/** MCP-сообщение JSON-RPC, необходимое для stdio-транспорта. */
interface McpRequest {
  /** Идентификатор вызова; отсутствует у уведомлений. */
  id?: string | number;
  /** Имя MCP или JSON-RPC метода. */
  method?: string;
  /** Параметры метода. */
  params?: Record<string, unknown>;
  /** Маркер версии JSON-RPC. */
  jsonrpc?: string;
}

/** Ошибка протокола MCP, сериализуемая как JSON-RPC error. */
interface McpError {
  /** Стандартный код ошибки JSON-RPC. */
  code: number;
  /** Безопасная диагностическая формулировка. */
  message: string;
}

/** Публикует очередь plan-4 как набор MCP-инструментов по stdio. */
export const runMcpServer = async (dataDirectory: string): Promise<void> => {
  await mkdir(dataDirectory, { recursive: true });
  const dataLock = await acquireDataDirectoryLock(dataDirectory, "MCP-сервер редактора");
  let store: EditorStore;
  try {
    store = new EditorStore(dataDirectory);
    await recoverInterruptedExecutions(store, dataDirectory);
  } catch (error) {
    await dataLock.release();
    throw error;
  }
  const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
  /** Записывает результат вызова JSON-RPC в stdout MCP-клиента. */
  const respond = (id: string | number | undefined, result: unknown, error?: McpError): void => {
    if (id === undefined) return;
    process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, ...(error ? { error } : { result }) })}\n`);
  };
  const tools = [
    { name: "execution_create", description: "Создаёт попытку внешнего агента из проверяемого манифеста", inputSchema: { type: "object", properties: { manifest: { type: "object" }, confirmedRecipient: { type: "string" } }, required: ["manifest"] } },
    { name: "execution_get", description: "Возвращает состояние и результат попытки", inputSchema: { type: "object", properties: { attemptId: { type: "string" } }, required: ["attemptId"] } },
    { name: "execution_start", description: "Отмечает начало обработки внешним агентом", inputSchema: { type: "object", properties: { attemptId: { type: "string" } }, required: ["attemptId"] } },
    { name: "execution_import", description: "Проверяет и импортирует ответ внешнего агента", inputSchema: { type: "object", properties: { response: { type: "object" } }, required: ["response"] } },
    { name: "execution_fail", description: "Сохраняет безопасную ошибку внешнего агента", inputSchema: { type: "object", properties: { attemptId: { type: "string" }, errorMessage: { type: "string" } }, required: ["attemptId", "errorMessage"] } },
    { name: "execution_cancel", description: "Отменяет ожидающую попытку до её отправки", inputSchema: { type: "object", properties: { attemptId: { type: "string" } }, required: ["attemptId"] } },
  ];
  const pendingOperations = new Set<Promise<void>>();
  /** Разбирает JSON-RPC запросы и вызывает общие операции очереди. */
  const handleLine = async (line: string): Promise<void> => {
      let request: McpRequest;
      try { request = JSON.parse(line) as McpRequest; }
      catch { respond(undefined, null, { code: -32700, message: "Некорректный JSON" }); return; }
      if (request.method === "initialize") {
        respond(request.id, { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "ebb-style-dna", version: "0.1.0" } });
      } else if (request.method === "notifications/initialized") {
        return;
      } else if (request.method === "tools/list") {
        respond(request.id, { tools });
      } else if (request.method === "tools/call") {
        const name = String(request.params?.name ?? "");
        const args = (request.params?.arguments ?? {}) as Record<string, unknown>;
        try {
          let result: unknown;
          if (name === "execution_create") result = await enqueueExecution(store, args.manifest, "agent", typeof args.confirmedRecipient === "string" ? args.confirmedRecipient : undefined, process.cwd());
          else if (name === "execution_get") {
            result = store.getExecutionAttempt(String(args.attemptId));
            if (!result) throw new Error("Попытка не найдена");
          } else if (name === "execution_start") {
            const attemptId = String(args.attemptId);
            const attempt = store.getExecutionAttempt(attemptId);
            if (!attempt || attempt.mode !== "agent" || !store.claimAgentAttempt(attemptId)) throw new Error("Внешняя попытка уже запущена или закрыта");
            result = store.getExecutionAttempt(attemptId);
          } else if (name === "execution_import") result = await importExecutionResponse(store, dataDirectory, args.response);
          else if (name === "execution_fail") {
            const attemptId = String(args.attemptId);
            if (!store.failExecutionAttempt(attemptId, String(args.errorMessage ?? ""))) throw new Error("Нельзя завершить попытку с этой ошибкой");
            result = store.getExecutionAttempt(attemptId);
          }
          else if (name === "execution_cancel") {
            const attemptId = String(args.attemptId);
            const attempt = store.getExecutionAttempt(attemptId);
            if (!attempt) throw new Error("Попытка не найдена");
            if (!store.cancelQueuedExecutionAttempt(attemptId)) throw new Error("Отменить можно только ожидающую попытку");
            result = store.getExecutionAttempt(attemptId);
          } else throw new Error(`Неизвестный MCP-инструмент: ${name}`);
          respond(request.id, { content: [{ type: "text", text: JSON.stringify(result) }] });
        } catch (error) {
          respond(request.id, { content: [{ type: "text", text: error instanceof Error ? error.message : String(error) }], isError: true });
        }
      } else if (request.id !== undefined) respond(request.id, null, { code: -32601, message: "Метод не поддерживается" });
  };
  input.on("line",
    /** Запускает RPC-операцию и сохраняет её до завершения MCP-сессии. */
    (line) => {
    const operation = handleLine(line);
    pendingOperations.add(operation);
    void operation.then(
      /** Удаляет завершённый вызов MCP из набора активных операций. */
      () => pendingOperations.delete(operation),
      /** Не допускает необработанного отказа после завершения протокольного ответа. */
      () => pendingOperations.delete(operation),
    );
  });
  try {
    await once(input, "close");
    await Promise.allSettled(pendingOperations);
  } finally {
    store.close();
    await dataLock.release();
  }
};
