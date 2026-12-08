# Независимые ревью plan-12

**Актуальное решение владельца (8 декабря 2026 года):** независимое ревью реализации Stage 3 снято с ворот Plan-12. Исторические BLOCKED-записи ниже описывают предыдущие попытки и не являются текущим требованием. Stage 1 и Stage 2 повторно прошли с PASS после пересмотра области.

**Дополнение от 9 декабря 2026 года:** владелец расширил платформенную область Plan-12 на Linux x64; macOS также остаётся поддерживаемой, Windows — нет. Исторические записи о macOS-only относятся к прежнему решению. Причина Linux test failures и правка `XDG_CACHE_HOME` фиксируются внизу журнала.

## Этап плана

| Попытка | Автор | Ревьюер | База | SHA-256 плана | Охват | Проверки | Вердикт | Замечания |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Основная сессия | `/root/full_project_review` | `origin/develop` `6eef7e8` | `2947de0271b52c84d101422676bfdc58c45f64799089f186091852437f4fb45d` | Область, зависимости, две находки аудита, платформенное ограничение, Mise, измеримая приёмка | Статическая сверка плана и исходных конфигураций | CHANGES_REQUIRED | Уточнить численные пороги длительности/выборки браузерных замеров и проверять Host до выдачи страницы с токеном; изменения внесены в следующую редакцию. |
| 2 | Основная сессия | `/root/full_project_review` | `origin/develop` `6eef7e8` | `2947de0271b52c84d101422676bfdc58c45f64799089f186091852437f4fb45d` | Повторная проверка численных критериев Plan-8, защиты выдачи токена, macOS-only политики и Mise | Статическая сверка обновлённого плана | PASS | В следующем этапе спецификаций описать handshake начала и окончания каждого измерения, по которому сервер фиксирует длительность. |
| 3 | Основная сессия | `/root/full_project_review` | `origin/develop` `6eef7e8` | `ddc11e04d739d521fbbc872fb66c61c752cd279714d51b9d357a072ccc3abf2a` | Повторная проверка финального статуса и ворот этапов; сверка содержимого плана | Статическая сверка финального снимка | PASS | Изменён только статус/gating текст; scope, критерии, macOS-only политика и Mise-аудит сохранены. |
| 4 | Основная сессия | `/root/full_project_review` | `origin/develop` `6eef7e8` | `db4172b8f79d6cbb9912ac34d0b12ed0e58cfac5e784f03aa1d6a365ff6f7821` | Финальная проверка охвата активной `release-validation`-спецификации и неизменности критериев плана | Статическая сверка финального снимка | PASS | Дельта `release-validation` добавлена в этап 2; политика только для macOS и критерии безопасного отчёта сохранены. |

Ревьюер отдельно подтвердил, что в плане зафиксирована только macOS и не названы иные операционные системы. Реализация и OpenSpec-комплект не начинались.

## Этап OpenSpec-комплекта

| Попытка | Автор | Ревьюер | База | SHA-256 манифеста | Охват | Проверки | Вердикт | Замечания |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Основная сессия | `/root/full_project_review` | `origin/develop` `6eef7e8` | `5106b7b6ef7d6920acbe2994d3fe721405693655343ead92bcc007cb061845df` | Proposal, design, tasks и дельты четырёх возможностей | `openspec validate plan-12 --type change --strict` PASS; базовые спецификации 11/11 PASS | CHANGES_REQUIRED | Не было серверно проверяемого подтверждения пятисекундного прогрева; добавлен отдельный прогревочный handshake и временные границы. |
| 2 | Основная сессия | `/root/full_project_review` | `origin/develop` `6eef7e8` | `095f76c5277187b4eaecadc25d7c3d3d0854b21ddc6337d756fa7105a403a9d3` | Повторная проверка изменённых требований измерения, всех задач и дельт | `openspec validate plan-12 --type change --strict` PASS; базовые спецификации 11/11 PASS | PASS | Handshake подтверждает прогрев 5 000–6 000 мс и измерение 30 000–31 000 мс по серверным часам; граничные регрессии заданы. Блокеров нет. |

## Этап реализации

| Попытка | Автор | Ревьюер | База | SHA-256 манифеста | Охват | Проверки | Вердикт | Замечания |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Основная сессия | `/root/full_project_review` | `origin/develop` `6eef7e8` | `749078ac84bc3e80f89e807da1c238dac0eb947bf13633847682ef49f00804f8` | Полный снимок реализации Plan-12: symlink containment, Plan-8 HTTP API и замеры, macOS-only документы/CI/Mise | JSDoc 20 файлов PASS; TypeScript build/typecheck PASS; 22 targeted tests PASS; change strict PASS; base specs 11/11 PASS; diff check PASS; полный Vitest: 77 PASS / 18 ошибок среды | CHANGES_REQUIRED | Независимый ревьюер нашёл частичную уборку report/манифеста при отказе записи, отсутствие очистки частично скопированного external job, нехватку route-level тестов, ошибочно составленный заголовок `ebb-style-dna-specification.md`; все четыре замечания исправляются. Целевой Mac/Mise остаётся недоступен в текущем Linux-контейнере. |
| 2 | Основная сессия | `/root/full_project_review` | `origin/develop` `6eef7e8` | `6f5b6a8a3a3a346890c3234aea3cde9387770cfd48461bc328ea668eb8dc6d7f` | Повторная проверка четырёх предыдущих замечаний и сверка оставшихся задач реализации | TypeScript, JSDoc, 24 целевых теста, OpenSpec и diff check PASS | CHANGES_REQUIRED | Предыдущие четыре замечания закрыты. Требовалась отдельная регрессия, показывающая, что browser-report 1.0 остаётся историческим свидетельством и не проходит актуальную приёмку; добавлены `parseAnimatedBrowserReport` и тест на отклонение без изменения байтов. Целевой Mac/Mise остаётся недоступен. |
| 3 | Основная сессия | `/root/full_project_review` | `origin/develop` `6eef7e8` | `43bd556b7d5b2339708e353291f72a81cac4c944c7a40b4c8c5f598cb02b47c1` | Повторная проверка регрессии исторического browser-report 1.0 и полноты закрытых замечаний | JSDoc 20, typecheck/build, 25 целевых тестов, strict OpenSpec, базовые спецификации 11/11 и diff check PASS; полный suite 80 PASS / 18 ошибок среды | BLOCKED | Предыдущие обязательные замечания устранены, новых дефектов реализации не выявлено. Для Stage-3 PASS необходимы доказательства `mise lock/install` и полного чистого `pnpm verify` на целевом Mac; 18 тестов текущего контейнера не могут записать в `/home/agent/.cache/ebb-style-dna`.
| 5 | Основная сессия | `/root/full_project_review` | `origin/develop` `6eef7e8` | `ea118aa586074eaca9561d6ab3122686ba859fbbc8b289921ab81d925efabecc` | Статусная актуализация плана после Stage-3 BLOCKED; scope и критерии | Повторное сравнение с проверенной редакцией `c35ae884…c78827` | PASS | Изменена только строка статуса: реализация доступна, Stage-3 заблокировано целевыми проверками Mise/macOS, закрытие не выполнялось. Объём и критерии не менялись. |
| 4 | Основная сессия | `/root/full_project_review` | `origin/develop` `6eef7e8` | `5cc06fd70829082438a569dfa292d523ce9e9f9fc7e67c7093400bc0f9442f99` | Актуальное полное Stage-3 ревью после статусной актуализации | Manifest перепроверен независимо; сохранены все результаты попытки 3 | BLOCKED | Status-only изменение плана не устраняет необходимость целевого `mise lock/install` и полного чистого `pnpm verify` на Mac. Политика в дельтах и документации, а также кодовые исправления проверены; закрытие остаётся заблокированным до доказательств. |
| 6 | Основная сессия | `/root/full_project_review` | `origin/develop` `6eef7e8` | `edcd172f5ee391ca9f8d2d8d081c67d9f671bc5f77b6ada8821ca9321c087f7e` | Пересмотр критериев: Mise CLI validation снята по решению владельца | Статическая сверка изменения цели, acceptance и macOS-only требований | PASS | Цель изменена только в части Mise verification gates; `pnpm check:toolchain`, статические macOS-only lockfile записи и проверка приложения на целевом Mac сохранены. |

## Этап OpenSpec-комплекта — пересмотр после снятия Mise-gate

| Попытка | Автор | Ревьюер | База | SHA-256 манифеста | Охват | Проверки | Вердикт | Замечания |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 3 | Основная сессия | `/root/full_project_review` | `origin/develop` `6eef7e8` | `81d233c5b2a7233bb125a284ea6c726fe4eddaa2962f4f541ec206d8a0cfc6d2` | Новый пересмотр полного OpenSpec-комплекта после исключения Mise CLI checks из acceptance | `openspec validate plan-12 --type change --strict` PASS; базовые спецификации 11/11 PASS; diff check PASS | PASS | Design, tasks, development-toolchain delta и CI согласованы: статические macOS-only записи и version consistency сохраняются; Mise CLI проверки, checksum-verification и `mise install --locked` как acceptance gates удалены. |
| 5 | Основная сессия | `/root/full_project_review` | `origin/develop` `6eef7e8` | `30b8f1671b9f7e8f9695405ebd1a14c03995c501e5ae70403f71275d22975737` | Stage-3 review полного снимка после снятия Mise-gate | 25 targeted tests PASS; OpenSpec strict PASS; root specs 11/11 PASS; diff check PASS; полный suite ранее 80 PASS / 18 ошибок среды | BLOCKED | Новых замечаний по реализации нет; Mise CLI/checksum checks исключены из ворот. Остался обязательный полный `pnpm install`, `pnpm check:toolchain` и `pnpm verify` на целевом Mac. |

## Решение владельца

8 декабря 2026 года владелец прямо отменил требование Stage-3 независимого ревью для Plan-12. Исторические BLOCKED-вердикты Stage 3 сохраняются как сведения о прошлых проверках, но не являются текущим gate и не блокируют выполнение плана. По решению владельца отдельная проверка `pnpm verify` на целевом Mac удалена из задач плана; полный набор запускается в macOS CI. Mise CLI проверки также исключены. Это исключение локально для Plan-12 и не меняет общий порядок разработки проекта.

## Повторное ревью после отмены Stage 3 для Plan-12

| Этап | Хэш | Вердикт | Результат |
| --- | --- | --- | --- |
| Stage 1 | `7d91ee3250ac4c6cd887d66a3207c74a520ee1d615b325e74ca38f5ae7891bd1` | PASS | Независимый ревьюер подтвердил waiver Stage 3; остальные критерии сохранены. |
| Stage 2 | `887bfd31202ca7397854374b0f8cfb25b239164a25186490faa900b62b3e0b4b` | PASS | Proposal, design, tasks и дельты не требуют Stage 3; замечаний нет. |

## Linux x64 и исправление тестовой среды

9 декабря владелец добавил поддержку Linux x64 и запросил устранение всех тестовых сбоев. Полный Vitest-прогон в sandbox ранее падал, потому что процесс не мог создать guard-каталог под `/home/agent/.cache`. `dataDirectoryGuardPath` теперь использует абсолютный `XDG_CACHE_HOME`, если он задан; Vitest выделяет ему временный каталог в доступном `/tmp`. Release smoke допускает macOS и Linux x64, CI запускает обе платформы, а `mise.lock` включает Node.js `linux-x64` с checksum официального Node.js release manifest.

После правок полный `CI=true XDG_DATA_HOME=/tmp/ebb-style-dna-pnpm-data XDG_CACHE_HOME=/tmp/ebb-style-dna-xdg-cache pnpm verify` прошёл на Linux x64: toolchain, TypeScript, JSDoc (20 файлов), Vitest (**12 файлов, 100/100 тестов**), схема, сборка, Linux release smoke и базовые OpenSpec (11/11). `openspec validate plan-12 --type change --strict` и `git diff --check` также прошли. Удалённый macOS CI для незапубликованного снимка здесь запустить нельзя; его результат остаётся PR-проверкой перед слиянием. Stage 3 по решению владельца не восстановлен как gate.
