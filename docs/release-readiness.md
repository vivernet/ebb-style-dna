# Готовность к релизу Ebb Style DNA 0.9.0

Проверено: 9 декабря 2026 года. Рабочая ветка: `plan-14`, базовый SHA: `6bcf17128e1e71d25c9cfe89b8c4fde7a4687bf6`.

## Статус

Релиз ещё не опубликован и пока не готов к распространению. Подготовка идёт по `docs/plans/plan-14.md`. Целевая поставка — самостоятельный неподписанный DMG для Apple Silicon (`arm64`) на macOS 26.5.2 или новее, как на Mac владельца. Более ранняя macOS и другие платформы не входят в поддержку 0.9.0, CI и комплект установщиков.

Подготовлены и прошли независимую проверку:

- план Plan-14 — Stage 1 `PASS`;
- полный OpenSpec-комплект Plan-14 — Stage 2 `PASS`;
- версия релиза `0.9.0`, лицензия MIT и сохранение `private: true` для npm;
- macOS-only целевой объём и arm64 CI runner `macos-26`.

В реализации уже добавлены app launcher, Keychain flow, env-key consent и macOS-only сборочный workflow. Первая Mac-сборка выявила и помогла исправить Swift compile, self-test shutdown и production packaging ошибки; staging `.dmg` больше не попадает в тестовый discovery. По исправленному плану Stage 1 получил `PASS` (`23edcb3c34fda9d0ea78d3240dd35311f4825a68cf75a73ae09efc35674d16a8`), а OpenSpec Stage 2 — `PASS` для содержательных критериев (`59b802b03c426bed731fe6a0b31d40ee3cb1444ad5cc96495314c60669c6ecda`, подтверждение после статусной правки `1e27c5e114d3243f878f948266fe6bf90ee07aeb41cc613ea27d0c8970c6d43e`). После обнаружения абсолютных pnpm symlink-ов и потери подписи при переносе bundle упаковщик исправлен: runtime теперь переносим, а копия app внутри DMG подписывается и проверяется. Stage 3 `PASS` для manifest `7f0c4e9549cd14650aed4430d65792708bbd5b00f6adbfdd9ca4d2abf8e34fce` относится к прежнему snapshot; свежий Stage 3 `PASS` получен для commit `ae152d081e68317e680cf90a0ff0e394938314e5`, manifest `98242e9e0729616e0467237d2fb4a271e90e98286a24d70235a1e4d5af060061`. После него Codex Review выявил пропуски внутреннего JSDoc в `src/openai-credentials.ts`; исправление готовится к повторным проверкам.

## Проверки текущего снимка

| Проверка | Результат |
| --- | --- |
| TypeScript strict (`tsc --noEmit -p tsconfig.json`) | пройдена |
| Тесты Vitest | 103/103, 13 файлов |
| Русскоязычный JSDoc | 21 TypeScript-файл + 3 файла со строгой проверкой локальных объявлений, пройдена |
| `openspec validate plan-14 --type change --strict` | пройдена |
| `openspec validate --specs --strict` | 11/11, пройдена |
| Чистая установка зависимостей (`pnpm install --frozen-lockfile`) | пройдена с pnpm home/store в `/tmp` |
| Runtime license inventory | пройдена для 10 production packages на Apple Silicon Mac; включённые arm64 пакеты и notices проверены сборочным скриптом |
| Сканирование доступной Git-истории и материалов на распространённые шаблоны API/SSH/AWS ключей | совпадений не найдено; проверка адресов автора и GitHub publication settings остаётся перед публичным открытием |
| Синтаксис сборочных скриптов | `node --check` пройден |
| macOS 26.5.2 на Apple Silicon: полный `pnpm verify` после новой упаковки | пройден: 103/103 теста, JSDoc 21 файл, release smoke `darwin/arm64`, OpenSpec 11/11 |
| Minimum OS metadata и launcher | `LSMinimumSystemVersion=26.5.2`, Mach-O `minos 26.5.2`, launcher arm64; production deploy и sharp arm64 smoke прошли на Apple M4 Pro |
| Runtime внутри app bundle | 18 production symlink-ов относительные и разрешаются внутри bundle; staging checkout не нужен. После удаления staging каталога `sharp`, `zod`, `three` импортируются и проходят arm64 smoke |
| Подпись app внутри DMG | ad-hoc bundle signature валидна до и после упаковки; `codesign --verify --deep --strict` пройден на app из смонтированного DMG. Developer ID и нотариализации нет |
| Новый DMG checksum/образ | `hdiutil verify` и `shasum -c` прошли; SHA-256 `a7079dd4b3ca1da51791a91169c1d1e3edb6743905cb44b64ffa99a54b81c092`; размер 75,987,053 байта |
| Установка на Mac владельца | новый DMG смонтирован, app обновлён в `~/Applications/Ebb Style DNA.app`, ad-hoc подпись, minimum OS и arm64 проверены; с изолированным `CFFIXED_USER_HOME` app поднял loopback сервер, `/health` вернул 200, штатный quit остановил bundled Node |
| UI acceptance на Mac | headless Chromium на Mac создал паспорт, добавил правило, сохранил черновик, утвердил редакцию, экспортировал JSON и создал agent-задание без ошибок JS; полный визуальный сценарий и credential consent вручную не пройдены |
| Backup/restore и MCP на Mac | на отдельной synthetic базе backup/restore сохранил идентичные SHA-256 SQLite; MCP initialize/tools/list и agent create/get/start/fail прошли без OpenAI вызова |
| Gatekeeper после загрузки реального unsigned файла | не пройден: проверены валидность подписи bundle и `spctl` rejection без Developer ID/notarization; скачивание из браузера и ручной per-app `Open Anyway` остаются непроверенными. Инструкция есть в README и DMG |
| GitHub обязательные checks и rulesets | workflow целится в arm64 `macos-26`; API приватного репозитория не разрешил прочитать branch protection/rulesets (403), поэтому обязательный статус не подтверждён |
| Stage 3 независимое ревью реализации | `PASS` для manifest `98242e9e0729616e0467237d2fb4a271e90e98286a24d70235a1e4d5af060061` на commit `ae152d081e68317e680cf90a0ff0e394938314e5`; после новых правок JSDoc credentials нужен повторный review |
| PR и GitHub CI | draft PR [#13](https://github.com/vivernet/ebb-style-dna/pull/13), ветка `plan-14`; CI run #111 прошёл на SHA `ae152d081e68317e680cf90a0ff0e394938314e5` (verify, runtime packaging, DMG и metadata). Новые изменения требуют нового запуска CI |
| Codex Code Review на PR SHA | для SHA `ae152d081e68317e680cf90a0ff0e394938314e5` найден P1: локальные объявления в `src/openai-credentials.ts` требовали русского JSDoc, а checker их пропускал. Документация и проверка исправлены; review следующего SHA ожидается |

Финальные `pnpm verify` и `pnpm package:macos` прошли на Apple Silicon Mac (macOS 26.5.2) с Node.js 24.22.3 и pnpm 11.25.0 после обновления deployment minimum и исправления sealing. Из финального DMG app установлен и запущен на том же Mac с изолированным временным home; health вернул 200 и штатный quit остановил bundled Node. PR #13 создан. CI run #109 успешно собрал и проверил `.app`/DMG для SHA `b542ce048fd3168a8644fed9493767d3ee701e0a`; новые исправления потребуют повторного запуска на следующем SHA.

Изменённый app из финального DMG установлен и запущен на macOS 26.5.2 с изолированным временным home, чтобы приёмка не читала и не меняла пользовательский каталог Application Support. Core UI/browser flow, локальный server health/quit, backup/restore synthetic базы и MCP agent flow пройдены. В тесте OpenAI использовался бы синтетический env key; автоматический review заблокировал live HTTP execution path как потенциальный внешний вызов. Реальный OpenAI запрос не выполнялся; credential consent/CLI/HTTP refusal покрываются unit tests и кодом. Полный визуальный UI click-through, загрузка quarantined DMG и ручное Gatekeeper-разрешение не подтверждены.

## Оставшиеся обязательные шаги

1. Закрыть оставшийся acceptance: реальный браузерный download/quarantine и пользовательское `Open Anyway`; полный UI click-through; проверка безопасного CLI/HTTP отказа без запуска внешнего запроса. Backup/restore и MCP agent flow уже пройдены на synthetic данных.
2. Дождаться повторных Stage 3, macOS CI и Codex Code Review для следующего SHA после исправления JSDoc credentials.
3. До публикации решить, как исключить из публичных веток исторические commit metadata со вторым email: релизный squash с предоставленным автором или отдельное разрешение публиковать всю историю. GitHub API не дал прочитать branch protection (`403`); для rulesets на private repo GitHub отвечает, что нужна платная функция или public visibility.
4. После допуска перенести проверенный снимок в `master`, назначить `master` веткой по умолчанию, сделать репозиторий публичным и выпустить GitHub Release `v0.9.0` с исходниками, DMG и checksum.

Предыдущий Stage 3 `PASS` относится только к manifest `7f0c4e9549cd14650aed4430d65792708bbd5b00f6adbfdd9ca4d2abf8e34fce`; проверка реализации после устранения P2/P1 ещё выполняется. Пока перечисленные шаги не закрыты, README описывает подготовленную поставку, но не заявляет, что установщик опубликован или готов к распространению. Старые измерения и приёмочные результаты сохранены отдельно в [историческом отчёте Plan-9](reviews/release-readiness-plan-9.md); они не заменяют проверки текущей реализации.
