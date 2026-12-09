# plan-14. Проектное решение

## Контекст

Сейчас это TypeScript/Node.js приложение с CLI и локальным HTTP сервером, который отдаёт web editor. `package.json` закрепляет Node.js 24.22.3 и содержит `sharp` с нативными бинарными зависимостями. Открытый сервер по умолчанию создаёт каталог `.ebb-style-dna/editor` относительно текущего каталога. Адаптер OpenAI читает `OPENAI_API_KEY` непосредственно из process environment. Готового `.app`, установщика, Keychain доступа или публичной лицензии нет.

## Решения

1. **Тонкая нативная оболочка без встроенного браузера.** Собрать arm64 macOS launcher, который стартует включённый Node.js server и открывает URL в браузере по умолчанию. Не включать Electron или второй браузерный runtime. Launcher управляет дочерним процессом и останавливает его при закрытии приложения.
2. **Свободный loopback port.** Приложение передаёт серверу порт `0`, сервер привязывается только к loopback, сообщает выделенный порт после `listen`, а launcher ждёт успешной health-проверки перед открытием страницы. Сервер не выставляется в LAN.
3. **Полностью автономная поставка.** В `.app` включить Node.js 24 arm64, собранный JavaScript, runtime dependencies и launcher. Разделить build-time и runtime зависимости; `sharp` должен разрешиться в arm64 runtime. Пользователю не требуются Node.js, pnpm, mise или Xcode.
4. **Каталог данных.** Установленное приложение передаёт явный путь `~/Library/Application Support/Ebb Style DNA` и устанавливает его как working directory дочернего server process, чтобы reference catalog из `process.cwd()` и данные проекта оставались в одном месте при запуске из Finder. CLI `--data-dir` и текущее исходное поведение сохраняются для разработчика. Первый запуск создаёт каталог без перезаписи прежних данных. Перенос старого каталога описать через существующий backup/restore; автоматическая миграция без согласия не допускается.
5. **Keychain bridge.** Использовать небольшой macOS helper на Swift/Security.framework для add/update/read/delete generic password. Секрет передаётся helper через stdin/stdout, не через аргументы, URL, окружение helper или логи; при запуске API-запроса он передаётся адаптеру только в памяти. В браузере отображается маскированное состояние и кнопка удаления, значение после сохранения обратно не раскрывается.
6. **Порядок учётных данных.** Использовать сохранённый Keychain secret. Если его нет и процессу доступен `OPENAI_API_KEY`, интерфейс до первого внешнего вызова показывает явное подтверждение использования именно переменной среды. До подтверждения ключ не используется; отказ не мешает локальным функциям. Если средовой переменной нет, интерфейс предлагает ввести ключ либо продолжить без OpenAI.
7. **Защита локальных HTTP операций.** Keychain write/delete и env-consent endpoints принимают только same-origin запросы к фактическому loopback URL. Проверять точный Host/Origin до вызова helper; не включать wildcard CORS. Это предотвращает вызовы с удалённой страницы и DNS-rebinding host.
8. **Неинтерактивные credential вызовы.** Env fallback подтверждается только в UI текущего app server process и действует до его закрытия. Standalone CLI использует env key только после отдельного consent, которого у CLI нет, и возвращает `environment-key-consent-required` до сети; HTTP execution endpoint проверяет согласие в памяти app server. MCP не запускает OpenAI adapter: он создаёт только agent-mode задачи и импортирует ответы.
9. **Unsigned DMG.** Использовать macOS `hdiutil` или проверяемый pinned tool для создания DMG. Не выполнять ad-hoc signing или notarization под видом Developer ID. Публиковать checksum и инструкции, разрешающие конкретное скачанное приложение через системный диалог безопасности; не предлагать глобально отключать Gatekeeper.
10. **Поддерживаемая среда.** Метаданные и active requirements указывают только macOS 26.5.2+ Apple Silicon. App bundle задаёт `LSMinimumSystemVersion=26.5.2`; Swift launcher компилируется с deployment target `26.5.2`. CI использует подтверждённый arm64 runner `macos-26` и проверяет архитектуру, plist minimum и Mach-O deployment target. `mise.lock` содержит только `macos-arm64`. Нецелевые старые CI/матрицы и быстрые инструкции удаляются; архивные отчёты сохраняют результат, но не обещают дальнейшую поддержку.
11. **Лицензирование и публикация.** Добавить MIT LICENSE и сторонние уведомления для runtime комплекта. Сохранить `private: true` в npm package metadata. До перевода GitHub repo в публичный режим проверить исходный history и публикуемые файлы на секреты, личные данные и неразрешённые материалы. После проверенного кода создать `master` через squash, сделать ветку default, опубликовать исходник и DMG как v0.9.0.

## Риски и ограничения

- Mac владельца с macOS 26.5.2 — минимальная поддерживаемая система и целевая среда; отдельная приёмка на более ранней системе не нужна. Исполняемый файл должен явно объявлять этот deployment target, чтобы metadata не обещала запуск на неподдерживаемой системе.
- Пользовательский HTTP сервер на loopback должен принимать same-origin запросы от браузера, но отклонять cross-origin key/consent изменяющие запросы и не открывать интерфейс в сети.
- Не подписанный Developer ID DMG будет показывать Gatekeeper предупреждение. Это ожидаемое свойство релиза и должно быть объяснено до загрузки.
- Этот комплект не публикуется до независимого PASS и не означает, что release artefact уже собран.

## Проверки

- Строгая валидация OpenSpec change и активных specs.
- На целевой среде: install/launch/quit/relaunch, process cleanup, loopback and port allocation, данные и backup/restore, Keychain add/read/update/delete, подтверждённый и отклонённый env fallback, offline local path, артефакт `arm64`, Gatekeeper инструкции.
- На точном снимке: `pnpm verify`, release build checks, DMG SHA-256, `git diff --check`, GitHub macOS CI и Codex Code Review.
