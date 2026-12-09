# plan-14. Задачи реализации

## Проверка исходной архитектуры

- [x] 1.1 Зафиксировать API запуска сервера, default data path, listener lifecycle, OpenAI key flow, build output и используемые runtime зависимости. Текущее состояние: TypeScript/Node CLI+HTTP/browser; default `.ebb-style-dna/editor` относительно CWD; server loopback; fixed default port 4173; OpenAI key только из `process.env.OPENAI_API_KEY`; нет app bundle/DMG, LICENSE или packaging scripts; repo private, default branch `develop`.
- [ ] 1.2 Проверить публичный Git history и все материалы, предназначенные для публикации; выявленные секреты/личные данные удалить из публикуемого снимка и повторно проверить историю. Локальный поиск ключевых шаблонов в рабочем снимке и доступной Git-истории не нашёл секретов; до публичного открытия остаётся согласовать наличие двух адресов автора в истории и завершить проверку публикационного состава.

## Desktop app и локальные данные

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
- [ ] 5.3 На macOS 26.5.2 выполнить пользовательские acceptance scenarios: чистая установка, launch/quit/relaunch, работа с данными, локальное редактирование/backup без ключа и сети, Keychain flow, same-origin/cross-origin key endpoint, env consent/decline из UI, блокировка не согласованных CLI/HTTP OpenAI вызовов и подтверждение, что MCP работает только с agent-mode задачами и импортом, architecture, DMG checksum и инструкция Gatekeeper. На macOS 26.5.2 уже проверены установка, запуск/выход/повторный запуск, library без ключа, Keychain save/delete синтетического ключа, env consent/decline/reset, same-origin/cross-origin/Host и архитектура; backup/restore на установленных пользовательских данных, полный UI click-through, все CLI/HTTP/MCP acceptance cases и quarantine/Gatekeeper после загрузки остаются непроверенными.
- [ ] 5.4 Получить Stage 3 independent review на полном снимке и Codex Code Review на PR SHA; обязательный macOS CI должен пройти на том же implementation snapshot. Исторический Stage 3 PASS и CI #111 относятся только к `ae152d081e68317e680cf90a0ff0e394938314e5`. Статусная редакция `b2ea5fe39af3dbd44c7f4871350126a0722e39e6` получила отдельный review PASS на manifest `783d44998be9e1590f70915898a3eb562968984fe8d36f8a4a033275af96aa79`. Код и checker текущего снимка `6d8d023314c1309ffe02fdf73cc20ee10ba36cf1` прошли локальный verify (105/105); CI run #132 queued. Codex review `5fa13b12c2` выявил пропуски Swift JSDoc, исправленные и покрытые проверкой Swift bindings/closures в `6d8d023`. Новый Codex review и полный Stage 3 на текущем снимке ожидаются; проверка macOS CI ещё не завершилась.
- [x] 5.5 Записать доказательства и ограничения в `docs/reviews/plan-14.md` и release-readiness; не заявлять готовый релиз при незапущенной целевой проверке. Текущие результаты и оставшиеся блокеры записаны; релиз по-прежнему обозначен как неготовый.
