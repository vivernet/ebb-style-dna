# Готовность к релизу Ebb Style DNA 0.9.0

Проверено: 9 декабря 2026 года. Рабочая ветка: `plan-14`, базовый SHA: `6bcf17128e1e71d25c9cfe89b8c4fde7a4687bf6`. Последний implementation/checker snapshot: `6d8d023314c1309ffe02fdf73cc20ee10ba36cf1`; runtime приложения совпадает с проверенным packaging snapshot `b46683a17d08b931e973a525e31af2b1586feadc`.

## Статус

Релиз ещё не опубликован и пока не готов к распространению. Подготовка идёт по `docs/plans/plan-14.md`. Целевая поставка — самостоятельный неподписанный DMG для Apple Silicon (`arm64`) на macOS 26.5.2 или новее, как на Mac владельца. Более ранняя macOS и другие платформы не входят в поддержку 0.9.0, CI и комплект установщиков.

Подготовлены и прошли независимую проверку:

- план Plan-14 — Stage 1 `PASS`;
- полный OpenSpec-комплект Plan-14 — Stage 2 `PASS`;
- версия релиза `0.9.0`, лицензия MIT и сохранение `private: true` для npm;
- macOS-only целевой объём и arm64 CI runner `macos-26`.

В реализации уже добавлены app launcher, Keychain flow, env-key consent и macOS-only сборочный workflow. По исправленному плану Stage 1 и OpenSpec Stage 2 получили PASS; подробные manifest hashes сохранены ниже в журнале. Последний прежний implementation Stage 3 `PASS` и CI #111 относятся только к `ae152d081e68317e680cf90a0ff0e394938314e5`. Последующие замечания Codex по runtime fixture Plan-2, Three.js resolution, тестовым JSDoc и Swift launcher JSDoc исправлены; `check:jsdoc` теперь проверяет TypeScript, тесты, новые локальные объявления в скриптах и bindings/closures Swift launcher. Локальный verify прошёл на `6d8d023314c1309ffe02fdf73cc20ee10ba36cf1` (105/105 тестов). Полный повторный Stage 3 для текущей реализации и исправленной платформенной документации получил PASS; его снимок указан в таблице ниже.

## Проверки текущего снимка

| Проверка | Результат |
| --- | --- |
| TypeScript strict (`tsc --noEmit -p tsconfig.json`) | пройдена |
| Тесты Vitest | 105/105, 13 файлов |
| Русскоязычный JSDoc | 21 TypeScript-файл + 4 файла со строгой проверкой локальных объявлений, пройдена |
| `openspec validate plan-14 --type change --strict` | пройдена |
| `openspec validate --specs --strict` | 11/11, пройдена |
| Чистая установка зависимостей (`pnpm install --frozen-lockfile`) | пройдена с pnpm home/store в `/tmp` |
| Runtime license inventory | пройдена для 10 production packages на Apple Silicon Mac; включённые arm64 пакеты и notices проверены сборочным скриптом |
| Сканирование доступной Git-истории и материалов на распространённые шаблоны API/SSH/AWS ключей | совпадений не найдено; владелец разрешил публикацию обоих email автора, локальных путей, имени и конфигурации Mac без переписывания истории; GitHub publication settings остаются перед публичным открытием |
| Синтаксис сборочных скриптов | `node --check` пройден |
| macOS 26.5.2 на Apple Silicon: `.app`/DMG build | `pnpm package:macos` прошёл на Mac для product snapshot `b46683a`; полный `pnpm verify` для кода `c445f6a` прошёл на Linux Cloud |
| Minimum OS metadata и launcher | `LSMinimumSystemVersion=26.5.2`, Mach-O `minos 26.5.2`, launcher arm64; production deploy и sharp arm64 smoke прошли на Apple M4 Pro |
| Runtime внутри app bundle | 18 production symlink-ов относительные и разрешаются внутри bundle; staging checkout не нужен. После удаления staging каталога `sharp`, `zod`, `three` импортируются и проходят arm64 smoke |
| Подпись app внутри DMG | ad-hoc bundle signature валидна до и после упаковки; `codesign --verify --deep --strict` пройден на app из смонтированного DMG. Developer ID и нотариализации нет |
| Новый DMG checksum/образ | Product snapshot `b46683a17d08b931e973a525e31af2b1586feadc`: `hdiutil verify`, ad-hoc bundle seal и self-test прошли на macOS 26.5.2 arm64; fixture Plan-2 и `node_modules/three` присутствуют в runtime. SHA-256 `3b1d2a05e730dec7ebfeb0f8af645a127c3161ebfdadf62bb31165a244297c78`; размер 76,972,655 байт |
| Повторная сборка на целевом Mac | `061b11fe7db21abbf2cd60bbc03443ffdc1681f8`: self-test, `hdiutil verify` и проверка ad-hoc подписи app в смонтированном образе прошли на macOS 26.5.2 arm64. Локальный DMG SHA-256 `67bb3ed175028e735f9571818a7ad94d59c92604c63fcaec76ceadfc7c11cf72`. Он собран отдельно от артефакта CI; сравнение байтов с ним не проводилось |
| Артефакт GitHub CI №136 на целевом Mac | DMG из workflow artifact для `061b11fe7db21abbf2cd60bbc03443ffdc1681f8` скачан через GitHub CLI, SHA-256 `d09a70a352bdafe8a80b21513ad151a31812e50faaeefde42feedb19bb9e6573` совпал с вложенным checksum; `hdiutil verify`, проверка подписи скопированного bundle и self-test в отдельном временном каталоге прошли на macOS 26.5.2 arm64. Браузерная загрузка и Gatekeeper не проверялись |
| Установка на Mac владельца | Владелец установил app из скачанного DMG CI #138 для `911e6e9` в Applications, запустил и повторно открыл редактор. `codesign --verify --deep --strict`, minimum OS 26.5.2 и arm64 проверены для установленного app; launcher установленной копии побайтово совпал с launcher в DMG. Сохранность данных между этими запусками ещё не подтверждена. Ранее self-test для DMG `061b11f` прошёл с отдельным временным каталогом данных |
| UI acceptance на Mac | headless Chromium на Mac создал паспорт, добавил правило, сохранил черновик, утвердил редакцию, экспортировал JSON и создал agent-задание без ошибок JS; полный визуальный сценарий и credential consent вручную не пройдены |
| Backup/restore и MCP на Mac | на отдельной synthetic базе backup/restore сохранил идентичные SHA-256 SQLite; MCP initialize/tools/list и agent create/get/start/fail прошли без OpenAI вызова |
| Gatekeeper после загрузки реального unsigned файла | Владелец подтвердил загрузку артефакта CI #138 через браузер и запуск после ручного разрешения «Открыть всё равно»; интерфейс открылся. На Mac у DMG присутствует Safari quarantine, SHA-256 `6fdfd3c2a1a34622868fdcf6a0b996bb75bd32b7001a4d543c258d2e135d0388` совпадает с файлом checksum. Артефакт относится к исходному SHA `911e6e9ce3c54cd1518e48e94a1dbdcd9f11aa39` |
| GitHub обязательные checks и rulesets | workflow целится в arm64 `macos-26`; API приватного репозитория не разрешил прочитать branch protection/rulesets (403), поэтому обязательный статус не подтверждён |
| Stage 3 независимое ревью реализации | Полный Stage 3 получил PASS: кодовый snapshot `6d8d023314c1309ffe02fdf73cc20ee10ba36cf1`, manifest проверенного снимка `8bab96ac454a46cf94f2b0f252c62787831d67cb825a678507cfcd4680c945e4` (50 файлов, журнал исключён). Последующие правки фиксируют статусы. Reviewer подтвердил закрытие всех кодовых замечаний и macOS-only формулировок; оставшиеся пользовательские проверки и PR gates перечислены ниже |
| PR и GitHub CI | draft PR [#13](https://github.com/vivernet/ebb-style-dna/pull/13), ветка `plan-14`; CI run #138 для `911e6e9ce3c54cd1518e48e94a1dbdcd9f11aa39` прошёл на macOS arm64, включая `pnpm verify`, упаковку DMG, проверку архитектуры и публикацию workflow artifact. Более ранний run #134 не получил runner из-за ограничений мощности GitHub |
| Codex Code Review на PR SHA | Codex review на `911e6e9ce3c54cd1518e48e94a1dbdcd9f11aa39` завершился сообщением `Didn't find any major issues` |

На SHA `6d8d023314c1309ffe02fdf73cc20ee10ba36cf1` локальный `pnpm verify` прошёл: 105/105 тестов, JSDoc 21 TypeScript-файл + 4 строгих источника, smoke и OpenSpec 11/11; строгая валидация Plan-14 и `git diff --check` тоже прошли. После согласования платформенных документов `openspec validate plan-14 --type change --strict` и `git diff --check` прошли повторно. На целевом Mac 26.5.2 arm64 упаковка продукта из `b46683a` прошла runtime license inventory, self-test, подпись bundle и `hdiutil verify`; checksum записан выше. Последующие коммиты `c445f6a`, `5fa13b1` и `6d8d023` не меняли runtime-код после этого DMG: они усиливали regression/JSDoc проверки и документировали Swift launcher.

Предыдущая сборка app установлена и запущена на macOS 26.5.2 с изолированным временным home, чтобы приёмка не читала и не меняла пользовательский каталог Application Support. Core UI/browser flow, локальный server health/quit, backup/restore synthetic базы и MCP agent flow пройдены. Владелец также подтвердил запуск браузерного артефакта CI #138 после предупреждения Gatekeeper, установку в Applications и повторный запуск редактора. В тесте OpenAI использовался бы синтетический env key; автоматический review заблокировал live HTTP execution path как потенциальный внешний вызов. Реальный OpenAI запрос не выполнялся; credential consent/CLI/HTTP refusal покрываются unit tests и кодом. Полный визуальный UI click-through ещё не подтверждён.

## Оставшиеся обязательные шаги

1. Закрыть оставшийся acceptance: полный UI click-through и сохранность данных между запусками; редактирование и сохранение в установленном app без ключа и сети; backup/restore пользовательских данных с контролем целостности; проверка всех оставшихся CLI/HTTP случаев, включая отказ от env key без согласия до сети. Браузерный download, quarantine, пользовательское `Open Anyway`, установка в Applications и повторный запуск подтверждены; backup/restore и MCP agent flow пройдены только на synthetic данных.
2. Сохранить результат macOS CI и Codex Code Review для актуального SHA PR; после любых новых коммитов повторить проверки для нового SHA.
3. Владелец разрешил публикацию обоих авторских email, исторических путей, имени и конфигурации Mac и сохранение истории без переписывания. До публикации завершить аудит остальных материалов; GitHub API не дал прочитать branch protection (`403`), для приватного репозитория требуется соответствующий тариф или public visibility.
4. После допуска перенести проверенный снимок в `master`, назначить `master` веткой по умолчанию, сделать репозиторий публичным и выпустить GitHub Release `v0.9.0` с исходниками, DMG и checksum.

Полный Stage 3 завершён PASS для указанного выше снимка. Пока перечисленные шаги не закрыты, README описывает подготовленную поставку, но не заявляет, что установщик опубликован или готов к распространению. Старые измерения и приёмочные результаты сохранены отдельно в [историческом отчёте Plan-9](reviews/release-readiness-plan-9.md); они не заменяют проверки текущей реализации.
