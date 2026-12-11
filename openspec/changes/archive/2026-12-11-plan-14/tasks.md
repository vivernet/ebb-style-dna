# plan-14. Задачи реализации

## Проверка исходной архитектуры

- [x] 1.1 Зафиксировать API запуска сервера, default data path, listener lifecycle, OpenAI key flow, build output и используемые runtime зависимости. Текущее состояние: TypeScript/Node CLI+HTTP/browser; default `.ebb-style-dna/editor` относительно CWD; server loopback; fixed default port 4173; OpenAI key только из `process.env.OPENAI_API_KEY`; нет app bundle/DMG, LICENSE или packaging scripts; repo private, default branch `develop`.
- [ ] 1.2 Проверить публичный Git history и все материалы, предназначенные для публикации; выявленные секреты/личные данные удалить из публикуемого снимка и повторно проверить историю. Локальный поиск ключевых шаблонов в рабочем снимке и доступной Git-истории не нашёл секретов; владелец разрешил публикацию обоих адресов, локальных путей и сведений о Mac; перед публичным открытием остаётся проверить настройки и фактический состав публикации.

## Desktop app и локальные данные

- [x] 2.5 Реализовать редактирование, добавление и удаление нескольких брифов с сохранением дополнительных профилей и обработкой конфликтов; проверки: изменения, удаление и повторное открытие, выбор разрешения конфликта с сохранением брифов, SVG/3D round-trip, ошибки и сохранность старых редакций и заданий.
- [x] 2.6 Добавить выбор ID сохранённого брифа при создании задания; проверки: два разных брифа дают соответствующие манифесты, старое задание неизменно.
- [x] 2.7 Добавить безопасный импорт JSON-паспорта до 1 МиБ без передачи пути; проверки: корректный импорт как черновик, приём файла ровно 1 048 576 байт, существующий ID, невалидные JSON/схема и превышение размера отклоняются без изменения данных, SVG и model3d сохраняются.
- [ ] 2.8 Обновить пользовательскую документацию и автоматически проверить изменённые пути; пройти независимые Stage 2/3 и все CI/Codex review по актуальному снимку.
- [x] 2.1 Реализовать arm64 launcher для macOS 26.5.2+, который запускает bundled Node runtime/server, ожидает health check, открывает default browser и гарантированно останавливает child process при выходе. Запуск на целевой macOS 26.5.2 уже принят на Mac владельца; deployment metadata проверяется отдельной задачей упаковки.
- [x] 2.2 Обновить сервер на выбор свободного loopback port и передачу фактического URL launcher-у; добавить безопасный отказ при неуспешном bind/health check.
- [x] 2.3 Поддержать app data directory `~/Library/Application Support/Ebb Style DNA`, назначать его working directory server process для reference catalog, сохранить исходный CLI `--data-dir` и dev fallback; не выполнять неявную перезапись или миграцию.
- [x] 2.4 Подготовить документированный путь backup/restore данных из checkout в каталог установленного приложения.

## OpenAI credentials

- [x] 3.1 Добавить Swift Security.framework helper для Keychain add/read/update/delete без передачи секрета в argv, URL, env helper или логи. Проверка Keychain требует целевого macOS-прогона.
- [x] 3.2 Добавить в web editor masked API key form, состояния «ключ сохранён/не задан», замену и удаление; хранить secret только в Keychain.
- [x] 3.3 Обновить OpenAI adapter для использования Keychain credential и добавления в service request только в памяти.
- [x] 3.4 Если Keychain пуст, явно запросить согласие перед применением `OPENAI_API_KEY`; отказ не должен выполнять внешнюю отправку и не блокирует локальные функции.
- [x] 3.5 Проверить отсутствие ключей в логах, exports, backups, ошибки, URL, browser storage и тестовых снимках. Секрет передаётся только в запросе на localhost и в памяти адаптера; ответ Keychain содержит лишь флаги, OpenAI ошибки записывают безопасные статусы, браузерное хранилище не используется; тесты используют только синтетические значения и проверяют отсутствие ключа в credential status.
- [x] 3.6 Проверять точные loopback `Host` и same-origin `Origin` для Keychain/consent endpoints; отклонять отсутствующий или чужой origin и DNS-rebinding hostname до вызова helper.
- [x] 3.7 Для standalone CLI блокировать env-key без consent; оставить MCP только agent-mode/import инструментом без прямого OpenAI вызова; для HTTP execution требовать consent текущего app server process.

## Build, toolchain и публикация

- [x] 4.1 Подготовить воспроизводимый arm64 `.app` bundle с Node.js 24, production code, runtime dependencies и Swift launcher; проверить, что devDependencies и пользовательские данные не попали в архив. Собрать bundle можно только на целевом Mac runner.
- [x] 4.2 Добавить macOS-only CI/release workflow на arm64 runner `macos-26` для install, `pnpm verify`, проверки `LSMinimumSystemVersion=26.5.2`, Swift deployment target `26.5.2`, arm64 build и сохранения неподписанного `.dmg` как artefact; удалить Ubuntu job и fail-fast если `process.arch !== "arm64"`. Локальные команды metadata/arm64-проверки прошли на Mac владельца; запуск hosted workflow отслеживается на PR #13 и SHA `83357d2aa9f07a0cd5d12779807531cdd118a14d`.
- [x] 4.3 Удалить `linux-x64` и `macos-x64` targets из `mise.lock`; оставить только `macos-arm64`.
- [x] 4.4 Установить версию `0.9.0`, сохранить `private: true`, добавить MIT LICENSE и release notes, проверить лицензии включённых runtime dependencies и добавить notices в поставку.
- [x] 4.5 Создать неподписанный `.dmg` на Apple Silicon macOS 26.5.2+, установить и выполнить первый запуск именно на Mac владельца с минимальной системой 26.5.2; проверить SHA-256, образ, `LSMinimumSystemVersion=26.5.2`, Swift deployment target `26.5.2` и arm64 архитектуру в собранном bundle. Выполнено на Mac владельца 9 декабря 2026 года: новая сборка установлена, plist и Mach-O minimum равны 26.5.2, launcher arm64, `shasum -c` и `hdiutil verify` прошли. CI job содержит повторные проверки этих значений; hosted run выполняется для PR #13.
- [x] 4.6 Обновить README, AGENTS, development workflow, release-readiness и документацию редактора по macOS-only scope; документировать Gatekeeper, Keychain и отсутствие Developer ID/notarization. Active OpenSpec синхронизируется штатной архивацией после Stage 3 PASS.
- [ ] 4.7 Проверить GitHub rules/settings; оставить только macOS checks обязательными. После PASS и аудита исходников создать `master` squash из принятого снимка, выбрать default branch, сделать публичным репозиторий и выпустить GitHub Release `v0.9.0` с исходником, DMG и checksum.

## Независимые проверки и приёмка

- [x] 5.1 Пройти строгую OpenSpec валидацию и весь `pnpm verify` на доступной проверочной среде; целевой Mac acceptance остаётся отдельной задачей.
- [x] 5.2 Передать полный OpenSpec комплект на независимый Stage 2 review; повторный актуальный снимок получил PASS в `docs/reviews/plan-14.md`.
- [ ] 5.3 На macOS 26.5.2 выполнить пользовательские acceptance scenarios: чистая установка, launch/quit/relaunch, работа с данными, локальное редактирование/backup без ключа и сети, Keychain flow, same-origin/cross-origin key endpoint, env consent/decline из UI, блокировка не согласованных CLI/HTTP OpenAI вызовов и подтверждение, что MCP работает только с agent-mode задачами и импортом, architecture, DMG checksum и инструкция Gatekeeper. На macOS 26.5.2 ранее проверены установка, запуск/выход/повторный запуск, library без ключа, Keychain save/delete синтетического ключа, env consent/decline/reset, same-origin/cross-origin/Host и архитектура. Владелец подтвердил запуск браузерного DMG CI #138 (`911e6e9`) после предупреждения и «Открыть всё равно», установку в Applications и повторный запуск; Safari quarantine и SHA-256 `6fdfd3c2a1a34622868fdcf6a0b996bb75bd32b7001a4d543c258d2e135d0388` подтверждены на Mac. Подпись установленного app проверена, launcher совпадает с DMG. Полный UI click-through, сохранность данных между запусками, редактирование и сохранение без ключа и сети, открытие восстановленных пользовательских данных и оставшиеся CLI/HTTP acceptance cases не подтверждены; backup/restore synthetic базы и MCP agent flow проверены отдельно.
  По решению владельца от 11 декабря 2026 года полный ручной UI click-through пропускается; непройденные отдельные проверки и их результаты не подменяются этим решением.
  По последующему решению владельца от 11 декабря 2026 года оставшиеся ручные и отдельные приёмочные тесты пропускаются ради выпуска, в том числе проверка отказа OpenAI-вызова; это решение не является подтверждением их успешного прохождения. Автоматический CI и Codex Review отслеживаются отдельно на итоговом SHA.
  11 декабря backup и restore пользовательского каталога установленного приложения выполнены CLI в изолированном временном каталоге с проверкой хэшей и целостности SQLite; `EditorStore` открыл восстановленный каталог и прочитал список стилей. Временные копии удалены; browser UI для восстановленного каталога ещё не проверялся.
- [ ] 5.4 Получить Stage 3 independent review на полном снимке и Codex Code Review на PR SHA; обязательный macOS CI должен пройти на том же implementation snapshot. Полный Stage 3 для реализации `6d8d023314c1309ffe02fdf73cc20ee10ba36cf1` получил PASS на документальном manifest `8bab96ac454a46cf94f2b0f252c62787831d67cb825a678507cfcd4680c945e4`. CI run #138 и Codex review прошли на PR SHA `911e6e9ce3c54cd1518e48e94a1dbdcd9f11aa39`; review не выявил существенных замечаний. Новый снимок включает изменения runtime и тестов брифов и импорта; для него требуются актуальный Stage 3, macOS CI и Codex review итогового SHA.
- [x] 5.5 Записать доказательства и ограничения в `docs/reviews/plan-14.md` и release-readiness; не заявлять готовый релиз при незапущенной целевой проверке. Текущие результаты и оставшиеся блокеры записаны; релиз по-прежнему обозначен как неготовый.
