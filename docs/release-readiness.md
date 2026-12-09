# Готовность к релизу Ebb Style DNA 0.9.0

Проверено: 9 декабря 2026 года. Рабочая ветка: `plan-14`, базовый SHA: `6bcf17128e1e71d25c9cfe89b8c4fde7a4687bf6`. Последний implementation snapshot: `c445f6a2594a5d8d8bfed6e8f1a25e6a0bc2c933`; текущая правка синхронизирует статусы.

## Статус

Релиз ещё не опубликован и пока не готов к распространению. Подготовка идёт по `docs/plans/plan-14.md`. Целевая поставка — самостоятельный неподписанный DMG для Apple Silicon (`arm64`) на macOS 26.5.2 или новее, как на Mac владельца. Более ранняя macOS и другие платформы не входят в поддержку 0.9.0, CI и комплект установщиков.

Подготовлены и прошли независимую проверку:

- план Plan-14 — Stage 1 `PASS`;
- полный OpenSpec-комплект Plan-14 — Stage 2 `PASS`;
- версия релиза `0.9.0`, лицензия MIT и сохранение `private: true` для npm;
- macOS-only целевой объём и arm64 CI runner `macos-26`.

В реализации уже добавлены app launcher, Keychain flow, env-key consent и macOS-only сборочный workflow. Первая Mac-сборка выявила и помогла исправить Swift compile, self-test shutdown и production packaging ошибки; staging `.dmg` больше не попадает в тестовый discovery. По исправленному плану Stage 1 получил `PASS` (`23edcb3c34fda9d0ea78d3240dd35311f4825a68cf75a73ae09efc35674d16a8`), а OpenSpec Stage 2 — `PASS` для содержательных критериев (`59b802b03c426bed731fe6a0b31d40ee3cb1444ad5cc96495314c60669c6ecda`, подтверждение после статусной правки `1e27c5e114d3243f878f948266fe6bf90ee07aeb41cc613ea27d0c8970c6d43e`). После обнаружения абсолютных pnpm symlink-ов и потери подписи при переносе bundle упаковщик исправлен: runtime теперь переносим, а копия app внутри DMG подписывается и проверяется. Последний Stage 3 `PASS` и CI #111 относятся только к `ae152d081e68317e680cf90a0ff0e394938314e5`. Codex замечания после этого закрыты в implementation snapshot `c445f6a2594a5d8d8bfed6e8f1a25e6a0bc2c933`: credential JSDoc проверяется адресно вместе с checker helper и новым credential test; Plan-2 fixture и Three.js включены/разрешаются из runtime bundle. Полный локальный verify прошёл. Независимый Stage 3 на c445 вернул `CHANGES_REQUIRED` только из-за устаревшей привязки статусов в этом документе и задаче 5.4; CI #127 был queued, Codex Review для c445 ожидается.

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
| Сканирование доступной Git-истории и материалов на распространённые шаблоны API/SSH/AWS ключей | совпадений не найдено; проверка адресов автора и GitHub publication settings остаётся перед публичным открытием |
| Синтаксис сборочных скриптов | `node --check` пройден |
| macOS 26.5.2 на Apple Silicon: `.app`/DMG build | `pnpm package:macos` прошёл на Mac для product snapshot `b46683a`; полный `pnpm verify` для кода `c445f6a` прошёл на Linux Cloud |
| Minimum OS metadata и launcher | `LSMinimumSystemVersion=26.5.2`, Mach-O `minos 26.5.2`, launcher arm64; production deploy и sharp arm64 smoke прошли на Apple M4 Pro |
| Runtime внутри app bundle | 18 production symlink-ов относительные и разрешаются внутри bundle; staging checkout не нужен. После удаления staging каталога `sharp`, `zod`, `three` импортируются и проходят arm64 smoke |
| Подпись app внутри DMG | ad-hoc bundle signature валидна до и после упаковки; `codesign --verify --deep --strict` пройден на app из смонтированного DMG. Developer ID и нотариализации нет |
| Новый DMG checksum/образ | Product snapshot `b46683a17d08b931e973a525e31af2b1586feadc`: `hdiutil verify`, ad-hoc bundle seal и self-test прошли на macOS 26.5.2 arm64; fixture Plan-2 и `node_modules/three` присутствуют в runtime. SHA-256 `3b1d2a05e730dec7ebfeb0f8af645a127c3161ebfdadf62bb31165a244297c78`; размер 76,972,655 байт |
| Установка на Mac владельца | предыдущая сборка установлена и запускалась с изолированным `CFFIXED_USER_HOME`; свежий product DMG `b46683a` пока проверен сборкой, self-test и `hdiutil verify`, но не устанавливался повторно |
| UI acceptance на Mac | headless Chromium на Mac создал паспорт, добавил правило, сохранил черновик, утвердил редакцию, экспортировал JSON и создал agent-задание без ошибок JS; полный визуальный сценарий и credential consent вручную не пройдены |
| Backup/restore и MCP на Mac | на отдельной synthetic базе backup/restore сохранил идентичные SHA-256 SQLite; MCP initialize/tools/list и agent create/get/start/fail прошли без OpenAI вызова |
| Gatekeeper после загрузки реального unsigned файла | не пройден: проверены валидность подписи bundle и `spctl` rejection без Developer ID/notarization; скачивание из браузера и ручной per-app `Open Anyway` остаются непроверенными. Инструкция есть в README и DMG |
| GitHub обязательные checks и rulesets | workflow целится в arm64 `macos-26`; API приватного репозитория не разрешил прочитать branch protection/rulesets (403), поэтому обязательный статус не подтверждён |
| Stage 3 независимое ревью реализации | manifest `9dee77b5a1f6eccf01fee51ad4aea3b7f5712018673f1c43eb40f5decc8f79d8` на `c445f6a` завершился `CHANGES_REQUIRED` только из-за неактуального текста в этой таблице и task 5.4; code findings нет. Повторить после синхронизации |
| PR и GitHub CI | draft PR [#13](https://github.com/vivernet/ebb-style-dna/pull/13), ветка `plan-14`; CI run #127 для `c445f6a2594a5d8d8bfed6e8f1a25e6a0bc2c933` был queued при последней проверке, результат не получен |
| Codex Code Review на PR SHA | Review на `640e71e` нашёл JSDoc у helper checker и отсутствие Three.js runtime resolution; оба исправлены до `c445f6a`. Новый Codex Review для `c445f6a` запрошен, итог пока не получен |

Для implementation snapshot `c445f6a2594a5d8d8bfed6e8f1a25e6a0bc2c933` локальный `pnpm verify` прошёл: 105/105 тестов, JSDoc 21 TypeScript-файл + 4 строгих источника, smoke и OpenSpec 11/11. На целевом Mac 26.5.2 arm64 упаковка продукта из `b46683a` прошла runtime license inventory, self-test, подпись bundle и `hdiutil verify`; checksum записан выше. Коммит `c445f6a` меняет только тест изоляции `process.cwd()` относительно `b46683a`, не runtime bundle.

Изменённый app из финального DMG установлен и запущен на macOS 26.5.2 с изолированным временным home, чтобы приёмка не читала и не меняла пользовательский каталог Application Support. Core UI/browser flow, локальный server health/quit, backup/restore synthetic базы и MCP agent flow пройдены. В тесте OpenAI использовался бы синтетический env key; автоматический review заблокировал live HTTP execution path как потенциальный внешний вызов. Реальный OpenAI запрос не выполнялся; credential consent/CLI/HTTP refusal покрываются unit tests и кодом. Полный визуальный UI click-through, загрузка quarantined DMG и ручное Gatekeeper-разрешение не подтверждены.

## Оставшиеся обязательные шаги

1. Закрыть оставшийся acceptance: реальный браузерный download/quarantine и пользовательское `Open Anyway`; полный UI click-through; проверка безопасного CLI/HTTP отказа без запуска внешнего запроса. Backup/restore и MCP agent flow уже пройдены на synthetic данных.
2. Дождаться повторных Stage 3, macOS CI и Codex Code Review для следующего SHA после исправления JSDoc credentials.
3. До публикации решить, как исключить из публичных веток исторические commit metadata со вторым email: релизный squash с предоставленным автором или отдельное разрешение публиковать всю историю. GitHub API не дал прочитать branch protection (`403`); для rulesets на private repo GitHub отвечает, что нужна платная функция или public visibility.
4. После допуска перенести проверенный снимок в `master`, назначить `master` веткой по умолчанию, сделать репозиторий публичным и выпустить GitHub Release `v0.9.0` с исходниками, DMG и checksum.

Предыдущий Stage 3 `PASS` относится только к manifest `7f0c4e9549cd14650aed4430d65792708bbd5b00f6adbfdd9ca4d2abf8e34fce`; проверка реализации после устранения P2/P1 ещё выполняется. Пока перечисленные шаги не закрыты, README описывает подготовленную поставку, но не заявляет, что установщик опубликован или готов к распространению. Старые измерения и приёмочные результаты сохранены отдельно в [историческом отчёте Plan-9](reviews/release-readiness-plan-9.md); они не заменяют проверки текущей реализации.
