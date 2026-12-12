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
        /** Экземпляр AppKit, который управляет главным циклом приложения. */
        let application = NSApplication.shared
        /** Делегат окна и дочернего bundled Node процесса. */
        let delegate = AppDelegate()
        application.delegate = delegate
        application.setActivationPolicy(.regular)
        application.run()
        if delegate.failed { exit(1) }
    }
}

/** Читает/записывает пароль приложения в macOS Generic Password Keychain item. */
func runKeychainCommand(_ operation: String) -> Never {
    /** Постоянный service ID Generic Password записи приложения. */
    let service = "com.vivernet.ebb-style-dna"
    /** Аккаунт единственного сохранённого OpenAI API key. */
    let account = "openai-api-key"
    /** Базовый запрос Keychain, ограниченный сервисом и аккаунтом приложения. */
    let query: [String: Any] = [
        kSecClass as String: kSecClassGenericPassword,
        kSecAttrService as String: service,
        kSecAttrAccount as String: account,
    ]
    switch operation {
    case "read":
        /** Буфер для результата системного чтения Keychain. */
        var attributes: CFTypeRef?
        /** Расширенный запрос, возвращающий ровно один бинарный секрет. */
        let readQuery = query.merging([kSecReturnData as String: true, kSecMatchLimit as String: kSecMatchLimitOne]) {
            /** При совпадении ключей сохраняет атрибуты специализированного запроса. */
            _, new in new
        } as CFDictionary
        /** Код результата обращения к macOS Keychain. */
        let status = SecItemCopyMatching(readQuery, &attributes)
        if status == errSecItemNotFound { exit(44) }
        /** Расшифрованные байты и текстовое значение ключа из Keychain. */
        guard status == errSecSuccess, let data = attributes as? Data, let key = String(data: data, encoding: .utf8), !key.isEmpty else {
            fputs("Не удалось прочитать OpenAI key из macOS Keychain\n", stderr)
            exit(1)
        }
        FileHandle.standardOutput.write(Data((key + "\n").utf8))
        exit(0)
    case "save":
        /** Секрет, полученный только из stdin дочернего Node процесса. */
        let data = FileHandle.standardInput.readDataToEndOfFile()
        guard (20...4096).contains(data.count), !data.contains(0), !data.contains(10), !data.contains(13) else {
            fputs("OpenAI key имеет недопустимый формат\n", stderr)
            exit(1)
        }
        /** Пытается заменить текущую запись, прежде чем создавать новую. */
        let update = SecItemUpdate(query as CFDictionary, [kSecValueData as String: data] as CFDictionary)
        /** Итоговый код обновления или вставки записи Generic Password. */
        let status = update == errSecItemNotFound
            ? SecItemAdd(query.merging([kSecValueData as String: data]) {
                /** При совпадении выбирает значение ключа для операции записи. */
                _, new in new
            } as CFDictionary, nil)
            : update
        guard status == errSecSuccess else {
            fputs("Не удалось сохранить OpenAI key в macOS Keychain\n", stderr)
            exit(1)
        }
        exit(0)
    case "delete":
        /** Результат удаления сохранённой записи Keychain. */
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
    /** Подсказка для текущего состояния запуска. */
    private var helpLabel: NSTextField?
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
        /** Даёт Node возможность завершить запись данных до аварийного SIGKILL. */
        DispatchQueue.main.asyncAfter(deadline: .now() + 5) {
            if process.isRunning { kill(process.processIdentifier, SIGKILL) }
        }
        return .terminateLater
    }

    /** Гарантирует завершение Node.js при выходе из приложения. */
    func applicationWillTerminate(_ notification: Notification) {
        /** Сервер, если он ещё работает во время завершения AppKit. */
        if let process = serverProcess, process.isRunning { process.terminate() }
    }

    /** Строит окно управления локальным редактором. */
    private func buildWindow() {
        /** Окно приложения с кнопками запуска браузера и завершения. */
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 500, height: 264), styleMask: [.titled, .closable, .miniaturizable], backing: .buffered, defer: false)
        window.title = "Ebb Style DNA"
        window.center()
        /** Шапка в цвете локального редактора. */
        let header = NSView(frame: NSRect(x: 0, y: 198, width: 500, height: 66))
        header.wantsLayer = true
        header.layer?.backgroundColor = NSColor(srgbRed: 0.075, green: 0.24, blue: 0.20, alpha: 1).cgColor
        /** Многослойный знак паспорта. */
        let icon = NSImageView(frame: NSRect(x: 24, y: 17, width: 32, height: 32))
        icon.image = NSImage(systemSymbolName: "square.3.layers.3d", accessibilityDescription: nil)
        icon.imageScaling = .scaleProportionallyUpOrDown
        icon.contentTintColor = NSColor(srgbRed: 0.74, green: 0.89, blue: 0.78, alpha: 1)
        header.addSubview(icon)
        /** Заголовок остаётся читаемым в светлой и тёмной темах. */
        let title = NSTextField(labelWithString: "Ebb Style DNA")
        title.frame = NSRect(x: 68, y: 19, width: 390, height: 28)
        title.font = .systemFont(ofSize: 20, weight: .semibold)
        title.textColor = .white
        header.addSubview(title)
        window.contentView?.addSubview(header)
        /** Метка статуса, обновляемая после запуска и health-проверки. */
        let label = NSTextField(wrappingLabelWithString: "Запускаем локальный редактор…")
        label.frame = NSRect(x: 24, y: 132, width: 452, height: 46)
        label.font = .systemFont(ofSize: 17, weight: .semibold)
        /** Объяснение следующего действия до первого ответа сервера. */
        let help = NSTextField(wrappingLabelWithString: "Дождитесь открытия браузера. Все паспорта хранятся на этом Mac.")
        help.frame = NSRect(x: 24, y: 68, width: 452, height: 60)
        help.textColor = .secondaryLabelColor
        window.contentView?.addSubview(help)
        /** Кнопка открытия браузерного редактора после готовности сервера. */
        let open = NSButton(title: "Открыть редактор", target: self, action: #selector(openEditor))
        open.frame = NSRect(x: 302, y: 20, width: 178, height: 34)
        open.keyEquivalent = "\r"
        open.isEnabled = false
        /** Кнопка штатного завершения приложения и локального сервера. */
        let quit = NSButton(title: "Завершить", target: NSApplication.shared, action: #selector(NSApplication.terminate(_:)))
        quit.frame = NSRect(x: 20, y: 20, width: 112, height: 34)
        window.contentView?.addSubview(label)
        window.contentView?.addSubview(open)
        window.contentView?.addSubview(quit)
        window.makeKeyAndOrderFront(nil)
        NSApplication.shared.activate(ignoringOtherApps: true)
        self.window = window
        self.statusLabel = label
        self.helpLabel = help
        self.openButton = open
    }

    /** Запускает автономный Node.js сервер с изолированным каталогом данных пользователя. */
    private func startServer() {
        /** Ресурсы и исполняемый файл bundle для формирования окружения runtime. */
        guard let resources = Bundle.main.resourceURL,
              /** Исполняемый launcher как helper работы с Keychain. */
              let executable = Bundle.main.executableURL else {
            showFailure("Структура приложения повреждена")
            return
        }
        /** Путь к встроенному Node runtime и автономному CLI. */
        let node = resources.appendingPathComponent("node")
        /** Главный entrypoint сервера из production runtime bundle. */
        let cli = resources.appendingPathComponent("runtime/dist/cli.js")
        /** Каталог данных; self-test получает отдельный временный путь из окружения сборки. */
        let dataDirectory: URL
        /** Изолированный каталог проверки, переданный упаковщиком только для self-test. */
        if isSelfTest, let isolatedPath = ProcessInfo.processInfo.environment["EBB_STYLE_DNA_SELF_TEST_DATA_DIR"] {
            dataDirectory = URL(fileURLWithPath: isolatedPath, isDirectory: true)
        } else {
            dataDirectory = FileManager.default.homeDirectoryForCurrentUser
                .appendingPathComponent("Library/Application Support/Ebb Style DNA", isDirectory: true)
        }
        do { try FileManager.default.createDirectory(at: dataDirectory, withIntermediateDirectories: true) }
        catch { showFailure("Не удалось создать каталог данных") ; return }
        /** Pipe для адреса запуска и безопасных диагностик сервера. */
        let output = Pipe()
        /** Дочерний процесс Node, обслуживающий локальный редактор. */
        let process = Process()
        process.executableURL = node
        process.arguments = [cli.path, "serve", "--data-dir", dataDirectory.path, "--port", "0"]
        process.currentDirectoryURL = dataDirectory
        /** Окружение процесса дополнено путём к helper работы с Keychain. */
        var environment = ProcessInfo.processInfo.environment
        environment["EBB_KEYCHAIN_HELPER"] = executable.path
        process.environment = environment
        process.standardOutput = output
        process.standardError = output
        /** Читает порциями stdout, чтобы извлечь адрес и передать его на main queue. */
        output.fileHandleForReading.readabilityHandler = { [weak self] handle in
            /** Доступные байты очередной части stdout. */
            let bytes = handle.availableData
            /** Декодированный текст без обработки секретных значений. */
            guard !bytes.isEmpty, let text = String(data: bytes, encoding: .utf8) else { return }
            /** Переносит обновление UI состояния на главный поток AppKit. */
            DispatchQueue.main.async { self?.readServerOutput(text) }
        }
        /** Реагирует на завершение bundled Node процесса и снимает обработчик pipe. */
        process.terminationHandler = { [weak self] child in
            output.fileHandleForReading.readabilityHandler = nil
            /** Обновляет статус окна и lifecycle на главном потоке AppKit. */
            DispatchQueue.main.async {
                /** Слабая ссылка, позволяющая закрыть AppDelegate до callback. */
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
            /** Тайм-аут, после которого запуск без полученного URL считается ошибкой. */
            DispatchQueue.main.asyncAfter(deadline: .now() + 15) { [weak self] in
                if self?.editorURL == nil { self?.showFailure("Приложение не получило адрес локального редактора вовремя") }
            }
        }
        catch { showFailure("Не удалось запустить встроенный Node.js runtime") }
    }

    /** Находит фактический loopback URL из stdout сервера. */
    private func readServerOutput(_ text: String) {
        serverOutputBuffer = String((serverOutputBuffer + text).suffix(4096))
        /** URL токена stdout и разобранное значение для окна и браузера. */
        guard !failed, editorURL == nil,
              /** Диапазон адреса, найденного в буфере дочернего процесса. */
              let match = serverOutputBuffer.range(of: #"http://127\.0\.0\.1:[0-9]+/"#, options: .regularExpression),
              /** Строго разобранный loopback URL для health и открытия редактора. */
              let url = URL(string: String(serverOutputBuffer[match]).trimmingCharacters(in: .whitespacesAndNewlines)) else { return }
        editorURL = url
        selfTestLog("loopback URL received")
        checkHealth()
    }

    /** Проверяет health endpoint и повторяет запрос до тайм-аута старта. */
    private func checkHealth() {
        /** Проверяемый адрес редактора после запуска дочернего сервера. */
        guard !failed, let url = editorURL else { return }
        healthAttempts += 1
        /** Health запрос с коротким пределом ожидания локального сервера. */
        var request = URLRequest(url: url.appendingPathComponent("health"))
        request.timeoutInterval = 2
        /** Обрабатывает ответ локального сервера без обращения к внешнему API. */
        URLSession.shared.dataTask(with: request) { [weak self] data, response, _ in
            /** Переносит проверку статуса и изменение UI на главный поток. */
            DispatchQueue.main.async {
                /** Делегат может завершить работу до прихода асинхронного ответа. */
                guard let self else { return }
                guard !self.failed else { return }
                /** Успешный HTTP ответ подтверждает готовность локального сервера. */
                if let response = response as? HTTPURLResponse, response.statusCode == 200, data != nil {
                    self.selfTestLog("health check passed")
                    self.statusLabel?.stringValue = "Локальный редактор готов"
                    self.helpLabel?.stringValue = "Работайте в браузере. Если вкладка закрылась, откройте её снова. Перед выходом сохраните изменения и нажмите «Завершить»."
                    self.openButton?.isEnabled = true
                    if self.isSelfTest { self.finishSelfTest() }
                    else { self.openBrowser() }
                } else if self.healthAttempts < 40 {
                    /** Повторяет локальный запрос, пока не истёк лимит запуска. */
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
        /** Проверенный loopback URL, открываемый системным браузером. */
        guard let editorURL else { return }
        NSWorkspace.shared.open(editorURL)
    }

    /** Показывает безопасное сообщение о сбое без локальных путей и секретов. */
    private func showFailure(_ message: String) {
        failed = true
        editorURL = nil
        selfTestLog("failed: \(message)")
        statusLabel?.stringValue = message
        helpLabel?.stringValue = "Завершите приложение и откройте его снова. Если ошибка повторится, проверьте установку приложения."
        openButton?.isEnabled = false
        if isSelfTest { finishSelfTest() }
        else { stopServer() }
    }

    /** Останавливает сервер при неудачном старте и завершает его принудительно по тайм-ауту. */
    private func stopServer() {
        /** Запущенный дочерний процесс, требующий штатного завершения. */
        guard let process = serverProcess, process.isRunning else { return }
        selfTestLog("requesting server termination")
        process.terminate()
        /** Устраняет зависший локальный процесс после периода штатного завершения. */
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
        /** Процесс, который должен подтвердить завершение в bundle self-test. */
        guard let process = serverProcess, process.isRunning else { exit(failed ? 1 : 0) }
        quitting = true
        selfTestLog("requesting self-test server shutdown")
        process.terminate()
        /** Ограничивает время завершения дочернего сервера в package self-test. */
        DispatchQueue.main.asyncAfter(deadline: .now() + 5) { [weak self] in
            if process.isRunning {
                self?.selfTestLog("forcing self-test server shutdown")
                kill(process.processIdentifier, SIGKILL)
            }
            /** Завершает launcher после короткой паузы на обработку termination callback. */
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) {
                /** Делегат может отсутствовать, если приложение уже завершилось. */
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
