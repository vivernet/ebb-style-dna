# macos-app Specification

## Purpose

Эта возможность предоставляет устанавливаемое локальное приложение Ebb Style DNA для Apple Silicon Mac, управляет его web editor server и доступом к OpenAI credentials, а также определяет безопасный unsigned release package.

## ADDED Requirements

### Requirement: Автономное приложение для Apple Silicon

Поставка MUST включать macOS `.app` и `.dmg` для Apple Silicon (`arm64`) с минимальной ОС macOS 26.5.2. `Info.plist` MUST задавать `LSMinimumSystemVersion=26.5.2`, а Swift launcher MUST собираться с deployment target `26.5.2`. Приложение MUST включать runtime Node.js, production code и все необходимые production dependencies. Пользователь MUST NOT устанавливать Node.js, pnpm, mise, Xcode или developer tools для запуска установленного приложения.

#### Scenario: Запуск после установки

- **WHEN** пользователь копирует `Ebb Style DNA.app` из DMG в Applications и открывает его на Apple Silicon с macOS 26.5.2+
- **THEN** приложение запускает локальный редактор без установки Node.js/pnpm/mise
- **AND** приложение не зависит от текущего каталога процесса
- **AND** в поставке нет Intel, Linux/Ubuntu или Windows build.

#### Scenario: Минимальная версия явно задана

- **WHEN** CI анализирует собранный app bundle
- **THEN** `LSMinimumSystemVersion` равен `26.5.2`, launcher содержит Mach-O deployment target `26.5.2`, а launcher и Node runtime имеют архитектуру `arm64`.

### Requirement: Контролируемый жизненный цикл локального сервера

Launcher MUST стартовать локальный HTTP сервер только на loopback, дождаться успешной health-check и открыть адрес в браузере по умолчанию. Сервер MUST получить свободный порт, не занимать фиксированный порт без проверки и MUST NOT принимать соединения с других сетевых интерфейсов. При штатном выходе launcher MUST завершить дочерний процесс и дождаться его завершения; при timeout MUST остановить его.

#### Scenario: Сервер успешно поднят

- **WHEN** пользователь открывает app bundle и локальный порт свободен
- **THEN** launcher получает динамический loopback URL и открывает его в default browser после готовности сервера
- **AND** endpoint не доступен через LAN IP компьютера

#### Scenario: Выход и повторный запуск

- **WHEN** пользователь завершает приложение во время работы editor
- **THEN** дочерний server process завершается и освобождает port
- **AND** следующий запуск открывает новый работающий editor и сохраняет пользовательские данные.

#### Scenario: Сервер не стартовал

- **WHEN** bind или health-check завершается ошибкой
- **THEN** browser не открывается на неготовый endpoint
- **AND** launcher показывает безопасную диагностику без секретов и завершает оставшийся process.

### Requirement: Сохранение установленных данных

Установленное приложение MUST хранить рабочие данные по умолчанию в `~/Library/Application Support/Ebb Style DNA`. При создании каталога MUST применяться права текущего пользователя. Приложение MUST NOT молча переписывать существующие данные; старые данные из checkout переносятся только через документированное действие backup/restore, сохраняя исходные файлы.

#### Scenario: Первичный запуск и сохранение

- **WHEN** пользователь запускает приложение впервые и создает/импортирует паспорт
- **THEN** новая база и файлы создаются в Application Support каталоге
- **AND** launcher задаёт эту папку working directory server process, поэтому reference catalog доступен веб-редактору при запуске из Finder
- **AND** после перезапуска они доступны
- **AND** исходный checkout и файлы не меняются.

#### Scenario: Каталог уже содержит данные

- **WHEN** data directory существует и содержит проектные записи
- **THEN** app открывает этот каталог без очистки или неявной миграции
- **AND** диагностирует некорректный/недоступный каталог до записи, сохраняя исходный каталог.

### Requirement: Секрет OpenAI хранится в Keychain

Приложение MUST позволять ввести, заменить и удалить личный OpenAI API key через UI. Сохранённое значение MUST находиться в macOS Keychain; app MUST NOT сохранять ключ в проектных файлах, логах, URL, browser storage, backup/export или package metadata. Ввод и передача ключа между UI, server и Keychain MUST происходить только по loopback и в памяти.

#### Scenario: Добавление и удаление ключа

- **WHEN** пользователь вводит ключ, сохраняет его, затем удаляет через UI
- **THEN** ключ сохраняется/удаляется из Keychain и adapter может использовать его в памяти для API request
- **AND** UI после сохранения показывает только факт наличия секрета, не исходное значение
- **AND** backup, логи и exports не содержат ключ.

#### Scenario: Ошибка Keychain

- **WHEN** Keychain недоступен или операция неуспешна
- **THEN** UI сообщает, что ключ не сохранён, без отображения секрета
- **AND** приложение не переключается на открытое файловое хранение.

### Requirement: Защита изменяющих HTTP запросов из браузера

HTTP endpoint-ы для записи/удаления Keychain secrets и подтверждения credentials MUST принимать только same-origin запросы к фактическому loopback URL редактора. Они MUST проверять `Host` и точное значение `Origin` с ожидаемыми scheme, host и выделенным port; запросы без `Origin`, с чужим origin/host или через DNS-rebinding hostname MUST отклоняться до операции Keychain или согласия. Сервер MUST NOT включать wildcard CORS.

#### Scenario: Запрос из интерфейса приложения

- **WHEN** editor отправляет key-management или consent request с ожидаемыми `Host` и same-origin `Origin`
- **THEN** сервер разрешает операцию после обычной проверки тела запроса
- **AND** не раскрывает сохранённый ключ в ответе.

#### Scenario: Cross-origin запрос отклонён

- **WHEN** другая веб-страница посылает POST/PUT/DELETE к loopback key или consent endpoint с чужим либо отсутствующим `Origin`, неправильным `Host` или атакующим DNS-rebinding hostname
- **THEN** сервер отвечает отказом до вызова Keychain/helper и не меняет consent state
- **AND** никакой API вызов OpenAI не стартует.

### Requirement: Распространение неподписанного DMG

Публичный `.dmg` MUST явно называться неподписанным и ненотариализованным, иметь опубликованный SHA-256 и сопровождаться проверенной пошаговой инструкцией для ручного разрешения именно этого app в macOS Gatekeeper. Инструкция MUST NOT предлагать отключить Gatekeeper глобально. Публикация MUST включать MIT LICENSE и необходимые notices, а репозиторий до открытия должен пройти проверку истории и файлов на секреты/неразрешённые материалы.

#### Scenario: Проверка загруженного артефакта

- **WHEN** пользователь сверяет скачанный DMG с опубликованным SHA-256 и запускает его с Gatekeeper предупреждением
- **THEN** checksum совпадает, документация объясняет отсутствие Developer ID/notarization и способ разрешить запуск конкретного приложения
- **AND** до открытия repository public mode проверены release branch/default branch и публикуемый git content.
