# development-toolchain Specification

## MODIFIED Requirements

### Requirement: Закреплённая конфигурация mise

Проект MUST поддерживать только Apple Silicon Mac с macOS 26.5.2+. Проект MUST объявлять Node.js `24.22.3` и pnpm `11.25.0` в `mise.toml`, а `mise.lock` MUST содержать target только `macos-arm64`. Установка MUST использовать `mise install --locked` и MUST завершаться ошибкой при отсутствии записи для целевой архитектуры. Более ранняя macOS, Intel macOS, Linux, Ubuntu и Windows не являются поддерживаемыми целями.

#### Scenario: Установка на поддерживаемой платформе

- **WHEN** разработчик запускает `mise install --locked` на Apple Silicon Mac
- **THEN** доступны Node.js `24.22.3` и pnpm `11.25.0`
- **AND** версии разрешены по записи `mise.lock` для `macos-arm64`.

#### Scenario: Нет записи для платформы

- **WHEN** установка выполняется в locked-режиме на архитектуре, которой нет в `mise.lock`
- **THEN** установка завершается ошибкой
- **AND** mise не разрешает другую версию автоматически.

## REMOVED Requirements

### Requirement: Инструкция для macOS и Linux

Инструкции MUST описывать чистую установку, запуск и проверку проекта на macOS (Apple Silicon и Intel) и Linux x64. Текущие инструкции MUST не объявлять неподдерживаемые ОС целью поддержки или CI. Требования прочитать декларативный `mise.toml`, установить инструменты в locked-режиме и поддерживать согласованность версий сохраняются.

#### Scenario: Подготовка чистого checkout на поддерживаемой ОС

- **WHEN** разработчик готовит чистый checkout на macOS или Linux x64 без shell activation
- **THEN** он может установить закреплённые инструменты через `mise install --locked`
- **AND** выполнить обычные команды проекта через `mise exec`
- **AND** версии в `mise.toml`, `.node-version`, `engines.node` и `packageManager` совпадают.

### Requirement: Одинаковые инструменты в CI на macOS и Linux

GitHub Actions MUST устанавливать mise версии `2026.12.3` и инструменты из `mise.lock` через официальный `jdx/mise-action` на `macos-latest` и `ubuntu-latest`. Отдельная проверка lockfile через Mise CLI не требуется. Job MUST выполнять `pnpm install --frozen-lockfile` и `pnpm verify`. Кэш MUST NOT быть необходимым условием успешной чистой установки.

#### Scenario: Проверки на macOS и Linux

- **WHEN** CI запускается на чистых исполнителях `macos-latest` и `ubuntu-latest`
- **THEN** mise устанавливает Node.js `24.22.3` и pnpm `11.25.0` из lockfile на каждом исполнителе
- **AND** установка зависимостей и `pnpm verify` завершаются успешно на обеих системах.

### Requirement: Инструкция среды разработки для macOS и Linux

Инструкции MUST описывать чистую установку, запуск и проверку проекта на macOS (Apple Silicon и Intel) и Linux x64. Текущие инструкции MUST не объявлять неподдерживаемые ОС целью поддержки или CI. Требования прочитать декларативный `mise.toml`, установить инструменты в locked-режиме и поддерживать согласованность версий сохраняются.

#### Scenario: Подготовка чистого checkout на поддерживаемой ОС

- **WHEN** разработчик готовит чистый checkout на macOS или Linux x64 без shell activation
- **THEN** он может установить закреплённые инструменты через `mise install --locked`
- **AND** выполнить обычные команды проекта через `mise exec`
- **AND** версии в `mise.toml`, `.node-version`, `engines.node` и `packageManager` совпадают.

## ADDED Requirements

### Requirement: Инструкция разработки только для Apple Silicon macOS

Инструкции MUST описывать чистую установку, запуск и проверку проекта на Apple Silicon Mac с macOS 26.5.2+. Они MUST NOT предлагать macOS ниже 26.5.2, Linux, Ubuntu, Intel Mac или Windows в качестве поддерживаемой среды разработки или запуска. Требования читать декларативный `mise.toml`, устанавливать tools locked-режимом и сверять закреплённые версии сохраняются.

#### Scenario: Подготовка чистого checkout на Apple Silicon

- **WHEN** разработчик готовит чистый checkout на Apple Silicon Mac без shell activation
- **THEN** он устанавливает Node.js `24.22.3` и pnpm `11.25.0` через `mise install --locked`
- **AND** выполняет команды через `mise exec`
- **AND** версии `mise.toml`, `.node-version`, `engines.node` и `packageManager` совпадают.

### Requirement: Обязательный CI на Apple Silicon macOS

GitHub Actions MUST запускать единственный обязательный verify/build job на macOS runner с архитектурой Apple Silicon (`arm64`). Job MUST подтверждать архитектуру до сборки, использовать mise версии `2026.12.3`, выполнять `pnpm install --frozen-lockfile` и `pnpm verify`, собирать arm64 app release и проверять, что bundle содержит arm64 executable и runtime dependencies. Workflow MUST NOT запускать Linux, Ubuntu, Intel Mac или Windows job.

#### Scenario: CI использует arm64 runner

- **WHEN** workflow запускается для PR или релизного снимка
- **THEN** job подтверждает `process.arch === "arm64"` до сборки
- **AND** проверка типов, тесты, build, OpenSpec и arm64 package checks проходят.

#### Scenario: Нет подходящего Apple Silicon runner

- **WHEN** CI не получает Apple Silicon runner либо архитектура runner не `arm64`
- **THEN** build job завершается ошибкой до упаковки артефакта
- **AND** релиз не использует Intel или Linux build как замену целевого прогона.
