# plan-14: распространяемый macOS релиз 0.9.0

## Why

Проект запускается из исходного checkout и требует заранее настроенных Node.js/pnpm. Для владельца пока нет устанавливаемого приложения или опубликованного артефакта. OpenAI ключ принимается только из среды. Владелец утвердил публичные исходники и неподписанный DMG под MIT для Apple Silicon с macOS 26.5.2+, как на его Mac, без аккаунта Apple Developer.

## What Changes

- По уточнению владельца редактор позволяет создавать, редактировать, удалять и выбирать брифы, а также импортировать проверенный JSON-паспорт в библиотеку без перезаписи существующего стиля. Пропущен только полный ручной UI-проход; автоматизированная проверка изменённого поведения сохраняется.
- Добавляется macOS `.app` с встроенным Node.js runtime, production-зависимостями и локальным браузерным редактором; приложение поставляется через неподписанный arm64 `.dmg`.
- Приложение хранит данные в `~/Library/Application Support/Ebb Style DNA`, управляет жизненным циклом локального сервера и использует системный браузер.
- OpenAI API key можно ввести в приложении и хранить в macOS Keychain; применение `OPENAI_API_KEY` из окружения требует явного согласия.
- Версия обновляется до `0.9.0`; добавляются MIT LICENSE, release notes, SHA-256 и пользовательская инструкция о первом запуске неподписанного приложения.
- Текущий поддерживаемый продуктовый target ограничивается Apple Silicon macOS 26.5.2+; macOS 26 arm64 — единственный hosted CI runner. Более ранние macOS, Linux, Windows и Intel исключаются из активной поддержки, lockfile, CI и установщиков. Исторические результаты остаются историческими.
- Публичный GitHub релиз включает проверенный исходный код и DMG после аудита; `master` становится веткой по умолчанию. npm публикация не создаётся, `private: true` сохраняется.

## Capabilities

### New Capabilities
- `macos-app`: macOS app lifecycle, data location, Keychain credentials and unsigned DMG distribution.

### Modified Capabilities
- `local-style-editor`: installed-app storage and local server startup.
- `style-execution`: secure provider credential resolution and environment fallback consent.
- `development-toolchain`: Apple Silicon macOS-only toolchain and CI.
- `release-validation`: installable release and macOS-only acceptance.
