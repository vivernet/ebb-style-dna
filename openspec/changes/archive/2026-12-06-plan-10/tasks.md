# Задачи plan-10

## Инструменты и согласованность версий

- [x] Добавить `mise.toml` с Node.js `24.22.3` и `npm:pnpm` `11.25.0`; не добавлять задачи, хуки, переменные окружения или шаблоны с исполнением кода. Проверка: прочитать конфигурацию и получить обе команды версий через mise.
- [x] Создать `mise.lock` и sidecar npm backend в `.mise/locks/` для `linux-x64`, `windows-x64`, `macos-x64` и `macos-arm64`. Проверка: `mise install --locked` устанавливает обе версии на Linux x64; `mise lock --check --platform linux-x64,windows-x64,macos-x64,macos-arm64` подтверждает записи всех четырёх целевых платформ.
- [x] Добавить проверку согласованности mise с `.node-version`, `engines.node` и `packageManager`. Проверка: согласованные значения проходят, рассинхронизация `engines.node` с `mise.toml` в изолированной копии завершается ошибкой с указанием обоих значений.

## CI и инструкции

- [x] Перевести текущую CI-матрицу Linux/Windows на `jdx/mise-action`, закрепить mise `2026.12.3`, отключить кэш и сохранить `pnpm install --frozen-lockfile` с `pnpm verify`. Проверка: workflow содержит оба job, установку по lockfile и прежние команды проверки.
- [x] Обновить `docs/development-workflow.md` и `AGENTS.md`: установка mise, доверие проверенной конфигурации, `mise install --locked`, команды pnpm, обновление версий и lockfile, поддерживаемые платформы. Проверка: новый разработчик может повторить путь с чистого checkout без shell activation.
- [x] Выполнить чистую установку на Linux, `pnpm install --frozen-lockfile` и `pnpm verify`; проверить строгую валидацию OpenSpec и наличие всех платформ в lockfile.

## Merge gate

После публикации Pull Request дождаться успешных Linux- и Windows-job для текущего SHA PR. Эти удалённые проверки выполняются после локального PASS реализации и являются обязательным условием слияния в `origin/develop` согласно `docs/development-workflow.md`.
