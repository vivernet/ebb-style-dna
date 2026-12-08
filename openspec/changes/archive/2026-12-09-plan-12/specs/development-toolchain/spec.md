# development-toolchain Specification

## MODIFIED Requirements

### Requirement: Закреплённая конфигурация mise

Проект MUST поддерживать macOS (Apple Silicon и Intel) и Linux x64. Проект MUST объявлять Node.js `24.22.3` и pnpm `11.25.0` в `mise.toml` и фиксировать разрешённые версии в `mise.lock` для `macos-arm64`, `macos-x64` и `linux-x64`. Установка MUST использовать `mise install --locked` и MUST завершаться ошибкой при отсутствии записи для целевой архитектуры.

#### Scenario: Установка на поддерживаемой платформе

- **WHEN** разработчик запускает `mise install --locked` на поддерживаемой архитектуре macOS или Linux x64
- **THEN** доступны Node.js `24.22.3` и pnpm `11.25.0`
- **AND** версии разрешены по записи `mise.lock` для этой архитектуры

#### Scenario: Нет записи для платформы

- **WHEN** установка выполняется в locked-режиме для архитектуры, которой нет в `mise.lock`
- **THEN** установка завершается ошибкой
- **AND** mise не разрешает другую версию автоматически

## REMOVED Requirements

### Requirement: Одинаковые инструменты в CI

GitHub Actions MUST устанавливать mise версии `2026.12.3` и инструменты из `mise.lock` через официальный `jdx/mise-action` на существующей матрице `ubuntu-latest` и `windows-latest`. После установки инструментов каждый job MUST выполнять `pnpm install --frozen-lockfile` и `pnpm verify`. Кэш MUST NOT быть необходимым условием успешной чистой установки.

#### Scenario: Проверки на Linux и Windows

- **WHEN** CI выполняет Linux- и Windows-job на чистых исполнителях
- **THEN** mise устанавливает Node.js `24.22.3` и pnpm `11.25.0` из lockfile на каждом исполнителе
- **AND** установка зависимостей и `pnpm verify` завершаются успешно на обеих системах в обоих job

## ADDED Requirements

### Requirement: Инструкция среды разработки для macOS и Linux

Инструкции MUST описывать чистую установку, запуск и проверку проекта на macOS (Apple Silicon и Intel) и Linux x64. Текущие инструкции MUST не объявлять неподдерживаемые ОС целью поддержки или CI. Требования прочитать декларативный `mise.toml`, установить инструменты в locked-режиме и поддерживать согласованность версий сохраняются.

#### Scenario: Подготовка чистого checkout на поддерживаемой ОС

- **WHEN** разработчик готовит чистый checkout на macOS или Linux x64 без shell activation
- **THEN** он может установить закреплённые инструменты через `mise install --locked`
- **AND** выполнить обычные команды проекта через `mise exec`
- **AND** версии в `mise.toml`, `.node-version`, `engines.node` и `packageManager` совпадают

### Requirement: Одинаковые инструменты в CI на macOS и Linux

GitHub Actions MUST устанавливать mise версии `2026.12.3` и инструменты из `mise.lock` через официальный `jdx/mise-action` на `macos-latest` и `ubuntu-latest`. Отдельная проверка lockfile через Mise CLI не требуется. Job MUST выполнять `pnpm install --frozen-lockfile` и `pnpm verify`. Кэш MUST NOT быть необходимым условием успешной чистой установки.

#### Scenario: Проверки на macOS и Linux

- **WHEN** CI запускается на чистых исполнителях `macos-latest` и `ubuntu-latest`
- **THEN** mise устанавливает Node.js `24.22.3` и pnpm `11.25.0` из lockfile на каждом исполнителе
- **AND** установка зависимостей и `pnpm verify` завершаются успешно на обеих системах
