import AppKit
import Foundation
import Security
import Darwin

/** Запускает app bundle либо выполняет закрытую операцию с Keychain. */
@main
struct EbbStyleDNAEntry {
    /** Выбирает режим Keychain до инициализации графического приложения. */
    @MainActor
    static func main() {
        if CommandLine.arguments.count >= 3, CommandLine.arguments[1] == "--keychain" {
            runKeychainCommand(CommandLine.arguments[2])
        }
        let application = NSApplication.shared
        let delegate = AppDelegate()
        application.delegate = delegate
        application.setActivationPolicy(.regular)
        application.run()
        if delegate.failed { exit(1) }
    }
}

/** Читает/записывает пароль приложения в macOS Generic Password Keychain item. */
func runKeychainCommand(_ operation: String) -> Never {
    let service = "com.vivernet.ebb-style-dna"
    let account = "openai-api-key"
    let query: [String: Any] = [
        kSecClass as String: kSecClassGenericPassword,
        kSecAttrService as String: service,
        kSecAttrAccount as String: account,
    ]
    switch operation {
    case "read":
        var attributes: CFTypeRef?
        let readQuery = query.merging([kSecReturnData as String: true, kSecMatchLimit as String: kSecMatchLimitOne]) { _, new in new } as CFDictionary
        let status = SecItemCopyMatching(readQuery, &attributes)
        if status == errSecItemNotFound { exit(44) }
        guard status == errSecSuccess, let data = attributes as? Data, let key = String(data: data, encoding: .utf8), !key.isEmpty else {
            fputs("Не удалось прочитать OpenAI key из macOS Keychain\n", stderr)
            exit(1)
        }
        FileHandle.standardOutput.write(Data((key + "\n").utf8))
        exit(0)
    case "save":
        let data = FileHandle.standardInput.readDataToEndOfFile()
        guard (20...4096).contains(data.count), !data.contains(0), !data.contains(10), !data.contains(13) else {
            fputs("OpenAI key имеет недопустимый формат\n", stderr)
            exit(1)
        }
        let update = SecItemUpdate(query as CFDictionary, [kSecValueData as String: data] as CFDictionary)
        let status = update == errSecItemNotFound
            ? SecItemAdd(query.merging([kSecValueData as String: data]) { _, new in new } as CFDictionary, nil)
            : update
        guard status == errSecSuccess else {
            fputs("Не удалось сохранить OpenAI key в macOS Keychain\n", stderr)
            exit(1)
        }
        exit(0)
    case "delete":
        let status = SecItemDelete(query as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else {
            fputs("Не удалось удалить OpenAI key из macOS Keychain\n", stderr)
            exit(1)
        }
        exit(0)
    default:
        fputs("Неизвестная операция Keychain\n", stderr)
        exit(2)
    }
}

/** Управляет окном приложения и жизненным циклом bundled Node процесса. */
@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate {
    /** Главное окно со статусом сервера и кнопками управления. */
    private var window: NSWindow?
    /** Строка текущего состояния запуска локального сервера. */
    private var statusLabel: NSTextField?
    /** Кнопка открытия браузерного редактора. */
    private var openButton: NSButton?
    /** Дочерний процесс Node.js, завершаемый вместе с приложением. */
    private var serverProcess: Process?
    /** Адрес локального редактора после успешной проверки health. */
    private var editorURL: URL?
    /** Количество повторов ожидания готовности сервера. */
    private var healthAttempts = 0
    /** Приложение ждёт штатного завершения локального сервера. */
    private var quitting = false
    /** Headless self-test завершает процесс после остановки дочернего сервера. */
    private var selfTestExitRequested = false
    /** Ограниченный буфер stdout для получения URL, который может прийти несколькими блоками. */
    private var serverOutputBuffer = ""
    /** Показывает, что запуск bundle завершился ошибкой. */
    private(set) var failed = false
    /** Запуск из CI, проверяющий bundle без открытия графического интерфейса. */
    private var isSelfTest: Bool { CommandLine.arguments.contains("--self-test") }

    /** Создаёт окно, запускает bundled runtime и закрывает stdin дочернего процесса. */
    func applicationDidFinishLaunching(_ notification: Notification) {
        if !isSelfTest { buildWindow() }
        startServer()
    }

    /** Завершает дочерний процесс при закрытии окна приложения. */
    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }

    /** Ждёт закрытия Node.js сервера перед выходом, затем применяет ограниченный SIGKILL fallback. */
    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        guard let process = serverProcess, process.isRunning else { return .terminateNow }
        quitting = true
        process.terminate()
        DispatchQueue.main.asyncAfter(deadline: .now() + 5) {
            if process.isRunning { kill(process.processIdentifier, SIGKILL) }
        }
        return .terminateLater
    }

    /** Гарантирует завершение Node.js при выходе из приложения. */
    func applicationWillTerminate(_ notification: Notification) {
        if let process = serverProcess, process.isRunning { process.terminate() }
    }

    /** Строит минимальное окно управления локальным редактором. */
    private func buildWindow() {
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 440, height: 190), styleMask: [.titled, .closable, .miniaturizable], backing: .buffered, defer: false)
        window.title = "Ebb Style DNA"
        window.center()
        let label = NSTextField(labelWithString: "Запуск локального редактора…")
        label.frame = NSRect(x: 24, y: 128, width: 392, height: 24)
        let open = NSButton(title: "Открыть редактор", target: self, action: #selector(openEditor))
        open.frame = NSRect(x: 24, y: 70, width: 180, height: 34)
        open.isEnabled = false
        let quit = NSButton(title: "Завершить", target: NSApplication.shared, action: #selector(NSApplication.terminate(_:)))
        quit.frame = NSRect(x: 214, y: 70, width: 100, height: 34)
        window.contentView?.addSubview(label)
        window.contentView?.addSubview(open)
        window.contentView?.addSubview(quit)
        window.makeKeyAndOrderFront(nil)
        NSApplication.shared.activate(ignoringOtherApps: true)
        self.window = window
        self.statusLabel = label
        self.openButton = open
    }

    /** Запускает автономный Node.js сервер с изолированным каталогом данных пользователя. */
    private func startServer() {
        guard let resources = Bundle.main.resourceURL,
              let executable = Bundle.main.executableURL else {
            showFailure("Структура приложения повреждена")
            return
        }
        let node = resources.appendingPathComponent("node")
        let cli = resources.appendingPathComponent("runtime/dist/cli.js")
        /** Каталог данных; self-test получает отдельный временный путь из окружения сборки. */
        let dataDirectory: URL
        if isSelfTest, let isolatedPath = ProcessInfo.processInfo.environment["EBB_STYLE_DNA_SELF_TEST_DATA_DIR"] {
            dataDirectory = URL(fileURLWithPath: isolatedPath, isDirectory: true)
        } else {
            dataDirectory = FileManager.default.homeDirectoryForCurrentUser
                .appendingPathComponent("Library/Application Support/Ebb Style DNA", isDirectory: true)
        }
        do { try FileManager.default.createDirectory(at: dataDirectory, withIntermediateDirectories: true) }
        catch { showFailure("Не удалось создать каталог данных") ; return }
        let output = Pipe()
        let process = Process()
        process.executableURL = node
        process.arguments = [cli.path, "serve", "--data-dir", dataDirectory.path, "--port", "0"]
        process.currentDirectoryURL = dataDirectory
        var environment = ProcessInfo.processInfo.environment
        environment["EBB_KEYCHAIN_HELPER"] = executable.path
        process.environment = environment
        process.standardOutput = output
        process.standardError = output
        output.fileHandleForReading.readabilityHandler = { [weak self] handle in
            let bytes = handle.availableData
            guard !bytes.isEmpty, let text = String(data: bytes, encoding: .utf8) else { return }
            DispatchQueue.main.async { self?.readServerOutput(text) }
        }
        process.terminationHandler = { [weak self] child in
            output.fileHandleForReading.readabilityHandler = nil
            DispatchQueue.main.async {
                guard let self else { return }
                self.selfTestLog("server process exited (status \(child.terminationStatus), quitting=\(self.quitting))")
                if self.selfTestExitRequested { exit(self.failed ? 1 : 0) }
                if self.quitting {
                    NSApplication.shared.reply(toApplicationShouldTerminate: true)
                } else if child.terminationStatus != 0 {
                    self.showFailure("Локальный редактор завершился с ошибкой")
                }
            }
        }
        do {
            try process.run()
            serverProcess = process
            selfTestLog("server process launched")
            DispatchQueue.main.asyncAfter(deadline: .now() + 15) { [weak self] in
                if self?.editorURL == nil { self?.showFailure("Приложение не получило адрес локального редактора вовремя") }
            }
        }
        catch { showFailure("Не удалось запустить встроенный Node.js runtime") }
    }

    /** Находит фактический loopback URL из stdout сервера. */
    private func readServerOutput(_ text: String) {
        serverOutputBuffer = String((serverOutputBuffer + text).suffix(4096))
        guard !failed, editorURL == nil,
              let match = serverOutputBuffer.range(of: #"http://127\.0\.0\.1:[0-9]+/"#, options: .regularExpression),
              let url = URL(string: String(serverOutputBuffer[match]).trimmingCharacters(in: .whitespacesAndNewlines)) else { return }
        editorURL = url
        selfTestLog("loopback URL received")
        checkHealth()
    }

    /** Проверяет health endpoint и повторяет запрос до тайм-аута старта. */
    private func checkHealth() {
        guard !failed, let url = editorURL else { return }
        healthAttempts += 1
        var request = URLRequest(url: url.appendingPathComponent("health"))
        request.timeoutInterval = 2
        URLSession.shared.dataTask(with: request) { [weak self] data, response, _ in
            DispatchQueue.main.async {
                guard let self else { return }
                guard !self.failed else { return }
                if let response = response as? HTTPURLResponse, response.statusCode == 200, data != nil {
                    self.selfTestLog("health check passed")
                    self.statusLabel?.stringValue = "Локальный редактор готов. Данные хранятся на этом Mac."
                    self.openButton?.isEnabled = true
                    if self.isSelfTest { self.finishSelfTest() }
                    else { self.openBrowser() }
                } else if self.healthAttempts < 40 {
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) { self.checkHealth() }
                } else {
                    self.showFailure("Локальный сервер не прошёл проверку запуска")
                }
            }
        }.resume()
    }

    /** Открывает проверенный localhost URL в системном браузере. */
    @objc private func openEditor() { openBrowser() }

    /** Открывает редактор только после успешного ответа health endpoint. */
    private func openBrowser() {
        guard let editorURL else { return }
        NSWorkspace.shared.open(editorURL)
    }

    /** Показывает безопасное сообщение о сбое без локальных путей и секретов. */
    private func showFailure(_ message: String) {
        failed = true
        editorURL = nil
        selfTestLog("failed: \(message)")
        statusLabel?.stringValue = message
        openButton?.isEnabled = false
        if isSelfTest { finishSelfTest() }
        else { stopServer() }
    }

    /** Останавливает сервер при неудачном старте и завершает его принудительно по тайм-ауту. */
    private func stopServer() {
        guard let process = serverProcess, process.isRunning else { return }
        selfTestLog("requesting server termination")
        process.terminate()
        DispatchQueue.main.asyncAfter(deadline: .now() + 5) { [weak self] in
            if process.isRunning {
                self?.selfTestLog("forcing server termination")
                kill(process.processIdentifier, SIGKILL)
            }
        }
    }

    /** Завершает headless package self-test после остановки bundled Node. */
    private func finishSelfTest() {
        guard isSelfTest else { return }
        selfTestExitRequested = true
        guard let process = serverProcess, process.isRunning else { exit(failed ? 1 : 0) }
        quitting = true
        selfTestLog("requesting self-test server shutdown")
        process.terminate()
        DispatchQueue.main.asyncAfter(deadline: .now() + 5) { [weak self] in
            if process.isRunning {
                self?.selfTestLog("forcing self-test server shutdown")
                kill(process.processIdentifier, SIGKILL)
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) {
                guard let self else { exit(1) }
                exit(self.failed ? 1 : 0)
            }
        }
    }

    /** Печатает только безопасные статусы в release packaging self-test. */
    private func selfTestLog(_ message: String) {
        guard isSelfTest else { return }
        FileHandle.standardError.write(Data(("Ebb Style DNA self-test: \(message)\n").utf8))
    }
}
