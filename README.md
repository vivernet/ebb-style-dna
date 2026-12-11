# Ebb Style DNA

Ebb Style DNA — локальное приложение для подготовки, версионирования и применения паспортов графического стиля. Оно помогает собрать правила стиля и бриф, подготовить задания для исполнителя и проверить полученные файлы. Поддерживаемая среда релиза 0.9.0 — macOS 26.5.2 или новее на Apple Silicon.

## Установка

Релиз 0.9.0 готовится к публикации и пока не выпущен. Предусмотрен самостоятельный `.dmg`: Node.js, pnpm и mise пользователю устанавливать не нужно. Текущие результаты и оставшиеся шаги описаны в [сводке готовности](docs/release-readiness.md).

1. После публикации скачайте `Ebb-Style-DNA-0.9.0-macos-arm64.dmg` и файл с контрольной суммой из GitHub Release.
2. Откройте DMG и перетащите `Ebb Style DNA.app` в `Applications`.
3. Откройте приложение. Сервер запускается только на этом Mac, после проверки готовности редактор открывается в браузере.
4. Если macOS блокирует приложение, откройте **System Settings → Privacy & Security** и подтвердите **Open Anyway** для Ebb Style DNA.

Сборка 0.9.0 не подписана Developer ID и не нотарифицирована. App bundle имеет только ad-hoc подпись для проверки целостности; она не является сертификатом Developer ID и не отменяет предупреждение Gatekeeper. При первом запуске macOS может запросить ручное разрешение для этого приложения.

Чтобы обновить приложение, установите новую версию из DMG в `Applications`; каталог данных и Keychain key сохраняются. Чтобы удалить приложение, завершите его и удалите `Ebb Style DNA.app` из `Applications`. Каталог с данными и ключ в Keychain останутся; удалите ключ через настройки редактора до удаления приложения, а каталог данных удаляйте отдельно только если он больше не нужен.

## Локальные данные и OpenAI

Данные редактора хранятся в `~/Library/Application Support/Ebb Style DNA`. Перед переносом или переустановкой macOS завершите приложение и скопируйте этот каталог в резервное место.

Встроенная команда резервного копирования также доступна через bundled Node runtime. Выполняйте её только после выхода из приложения:

```sh
APP="/Applications/Ebb Style DNA.app/Contents/Resources"
"$APP/node" "$APP/runtime/dist/cli.js" backup create \
  "$HOME/Library/Application Support/Ebb Style DNA" \
  "$HOME/Desktop/ebb-style-dna-backup"
```

Восстановление создаёт новый каталог; приложение должно быть закрыто. После успешного восстановления завершите app, сохраните текущий каталог под новым именем и поставьте восстановленную копию на его место:

```sh
APP="/Applications/Ebb Style DNA.app/Contents/Resources"
"$APP/node" "$APP/runtime/dist/cli.js" backup restore \
  "$HOME/Desktop/ebb-style-dna-backup" \
  "$HOME/Library/Application Support/Ebb Style DNA restored"
mv "$HOME/Library/Application Support/Ebb Style DNA" \
  "$HOME/Library/Application Support/Ebb Style DNA previous"
mv "$HOME/Library/Application Support/Ebb Style DNA restored" \
  "$HOME/Library/Application Support/Ebb Style DNA"
```

OpenAI API key можно ввести в приложении и сохранить в macOS Keychain. Введённый ключ не возвращается в браузер и не записывается в файлы проекта. Если ключ не сохранён, приложение покажет отдельный запрос согласия на использование `OPENAI_API_KEY` из окружения процесса. Такое согласие действует только до закрытия приложения. Локальные функции редактирования паспортов доступны без ключа.

При отправке референсов или запуске внешнего исполнения приложение показывает получателя и запрашивает подтверждение. Python-скрипты пилотов входят в автономный пакет; сам Blender пользователь устанавливает локально отдельно. Автоматического облачного рендерера приложение не запускает.

## Работа с дизайном

1. Создайте паспорт графического стиля или импортируйте существующий.
2. Запишите правила и их основания, затем утвердите редакцию паспорта.
3. Создайте бриф с категорией, форматом, размерами и критериями результата.
4. Подготовьте задание для внешнего исполнителя или запустите поддерживаемый OpenAI workflow.
5. Импортируйте результат, проверьте технические требования и оцените визуальное соответствие стилю.

Для SVG и 3D доступны файловые handoff-процессы. Их подготовка и импорт не требуют внешнего рендер-сервиса. Blender-сцены можно отрендерить на этом Mac при установленном Blender.

Чтобы импортировать референсы в установленное приложение, подготовьте manifest с путями к файлам относительно самого manifest и выполните:

```sh
APP="/Applications/Ebb Style DNA.app/Contents/Resources"
DATA="$HOME/Library/Application Support/Ebb Style DNA"
(cd "$DATA" && "$APP/node" "$APP/runtime/dist/cli.js" references import "/absolute/path/to/manifest.json")
```

Исходные изображения остаются в местах, указанных manifest; backup каталога приложения не копирует внешние файлы референсов. Сохраняйте их отдельно и не перемещайте без повторного импорта.

## Сборка для разработчиков

Разработка и выпуск 0.9.0 выполняются на Apple Silicon с macOS 26.5.2+. Версии Node.js `24.22.3` и pnpm `11.25.0` закреплены проектом.

```sh
mise install --locked
mise exec -- pnpm install --frozen-lockfile
mise exec -- pnpm verify
mise exec -- pnpm package:macos
```

Сборка создаёт `release/Ebb-Style-DNA-0.9.0-macos-arm64.dmg` и `.sha256`. Архив содержит самостоятельное приложение с Node.js и production-зависимостями.

`pnpm verify` проверяет согласованность версий инструментов, типы, русскоязычный JSDoc, тесты, схему, сборку, release smoke и OpenSpec.

## Лицензия

MIT. См. [LICENSE](LICENSE).
Список third-party компонентов, лицензии и upstream источники см. [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## Документы

- [Локальный редактор](docs/local-editor.md)
- [Порядок разработки](docs/development-workflow.md)
- [Статус приёмки релиза](docs/release-readiness.md)
- [Паспорта стиля](openspec/specs/style-passport/spec.md)
- [План передачи стиля](openspec/specs/style-handoff/spec.md)
