import ts from "typescript";
import { tsImport } from "tsx/esm/api";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

/** Рекурсивно собирает TypeScript-файлы исходного каталога. */
async function findSources(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = await Promise.all(entries.map(async (entry) => {
    const path = join(directory, entry.name);
    return entry.isDirectory() ? findSources(path) : path.endsWith(".ts") ? [path] : [];
  }));
  return files.flat();
}

/** Проверяет, что экспортируемые объявления содержат русскоязычный JSDoc. */
export function hasRussianJSDoc(source, checkLocalVariables = false) {
  const sourceFile = ts.createSourceFile("source.ts", source, ts.ScriptTarget.Latest, true);
  const errors = sourceFile.parseDiagnostics.map((diagnostic) => `ошибка синтаксиса: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, " ")}`);
  const isDocumented = (node) => ts.getJSDocCommentsAndTags(node)
    .some((doc) => /[А-Яа-яЁё]/u.test(doc.getText(sourceFile)));
  const declarationKinds = new Set([
    ts.SyntaxKind.FunctionDeclaration,
    ts.SyntaxKind.MethodDeclaration,
    ts.SyntaxKind.Constructor,
    ts.SyntaxKind.GetAccessor,
    ts.SyntaxKind.SetAccessor,
    ts.SyntaxKind.ClassDeclaration,
    ts.SyntaxKind.InterfaceDeclaration,
    ts.SyntaxKind.TypeAliasDeclaration,
    ts.SyntaxKind.EnumDeclaration,
    ts.SyntaxKind.EnumMember,
    ts.SyntaxKind.PropertyDeclaration,
    ts.SyntaxKind.PropertySignature,
    ts.SyntaxKind.MethodSignature,
  ]);
  const checkNode = (node) => {
    let subject = null;
    if (declarationKinds.has(node.kind)) subject = node;
    if (ts.isArrowFunction(node)) subject = node;
    if (ts.isVariableStatement(node) && (checkLocalVariables || ts.getModifiers(node)?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword))) {
      subject = node;
    }
    if (subject && !isDocumented(subject)) {
      const name = ts.isVariableStatement(subject)
        ? subject.declarationList.declarations.map((declaration) => declaration.name.getText(sourceFile)).join(", ")
        : subject.name?.getText(sourceFile) ?? subject.parent?.name?.getText(sourceFile) ?? "объявление";
      errors.push(`${name}: отсутствует русскоязычный JSDoc`);
    }
    if (ts.isCallExpression(node) && node.expression.getText(sourceFile) === "z.object") {
      const shape = node.arguments[0];
      if (shape && ts.isObjectLiteralExpression(shape)) {
        for (const property of shape.properties) {
          if (!isDocumented(property)) {
            errors.push(`${property.name?.getText(sourceFile) ?? "свойство"}: отсутствует русскоязычный JSDoc`);
          }
        }
      }
    }
    ts.forEachChild(node, checkNode);
  };
  checkNode(sourceFile);
  return errors;
}

/** Проверяет русскоязычный JSDoc у всех точных локальных объявлений, переданных для контроля. */
function missingJSDocForDeclarations(source, declarationText) {
  /** AST-дерево исходника, в котором ищутся проверяемые объявления. */
  const sourceFile = ts.createSourceFile("source.ts", source, ts.ScriptTarget.Latest, true);
  /** Признаки наличия русского JSDoc у найденных объявлений. */
  const matches = [];
  /** Рекурсивно собирает все объявления с переданным точным началом. */
  const visit = (node) => {
    if (ts.isVariableStatement(node) && node.getText(sourceFile).startsWith(declarationText)) {
      matches.push(ts.getJSDocCommentsAndTags(node)
        .some(
          /** Определяет, содержит ли JSDoc русский текст. */
          (doc) => /[А-Яа-яЁё]/u.test(doc.getText(sourceFile)),
        ));
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return matches.length === 0 || matches.some(
    /** Считает нарушением отсутствие JSDoc хотя бы у одного совпадения. */
    (isDocumented) => !isDocumented,
  );
}

/** Строго проверяет JSDoc всех локальных объявлений и свойств внутри выбранного тестового callback. */
function missingJSDocInTestBody(source, testTitle) {
  /** AST-дерево тестового файла для поиска сценария по заголовку. */
  const sourceFile = ts.createSourceFile("test-source.ts", source, ts.ScriptTarget.Latest, true);
  /** Callback теста, чьи внутренние объявления нужно проверить. */
  let testBody = null;
  /** Ищет callback единственного теста с указанным заголовком. */
  const visit = (node) => {
    if (ts.isCallExpression(node)
      && node.expression.getText(sourceFile) === "it"
      && node.arguments[0]
      && ts.isStringLiteralLike(node.arguments[0])
      && node.arguments[0].text === testTitle
      && node.arguments[1]
      && ts.isArrowFunction(node.arguments[1])) {
      testBody = node.arguments[1];
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  if (!testBody) return [`${testTitle}: тестовый callback не найден`];
  return hasRussianJSDoc(source.slice(testBody.getFullStart(), testBody.end), true);
}

/** Проверяет русскоязычные комментарии перед локальными Swift bindings и closure в app launcher. */
function missingSwiftJSDoc(source) {
  /** Строки Swift launcher, используемые для проверки расположения комментариев. */
  const lines = source.split(/\r?\n/u);
  /** Ошибки, найденные в объявлениях и closure без русского пояснения. */
  const errors = [];
  /** Проверяет небольшой блок над объявлением или closure на русскоязычный комментарий. */
  const hasDocBefore = (lineIndex) => /\/\*\*[\s\S]*?[А-Яа-яЁё]|\/\/\/[^\n]*[А-Яа-яЁё]/u.test(lines.slice(Math.max(0, lineIndex - 4), lineIndex).join("\n"));
  for (let index = 0; index < lines.length; index += 1) {
    /** Текущая строка проверяемого Swift исходника. */
    const line = lines[index];
    /** Binding declaration, включая привязки if/guard let внутри условия. */
    const isBinding = /^\s*(?:(?:private|public|internal|fileprivate|static|weak|unowned|class|lazy|final|override)\s+)*(?:let|var)\s+[A-Za-z_]|^\s*(?:guard|if)\b.*\blet\s+[A-Za-z_]/u.test(line);
    /** Closure literal в присваивании или вызове API, исключая блоки control-flow и методы. */
    const isClosure = !/^\s*(?:func|struct|class|enum|extension|protocol|if|else|guard|switch|do|catch)\b/u.test(line)
      && /(?:=|\))\s*\{(?:\s*\[[^\]]+\])?/u.test(line);
    if ((isBinding || isClosure) && !hasDocBefore(index)) {
      errors.push(`строка ${index + 1}: объявление Swift или closure без русского JSDoc`);
    }
  }
  return errors;
}

/** Завершает проверку с ненулевым кодом при неполной документации. */
async function main() {
  const files = await findSources("src");
  const errors = [];
  for (const file of files) {
    const source = await readFile(file, "utf8");
    errors.push(...hasRussianJSDoc(source).map((error) => `${file}: ${error}`));
    if (file.endsWith("editor-page.ts")) {
      /** Загружаем исходный модуль вместе с разметкой и обработчиками до сборки dist. */
      const pageModule = await tsImport(pathToFileURL(file).href, import.meta.url);
      const generatedPage = pageModule.editorPage("local-session");
      const embeddedScript = generatedPage.match(/<script>\s*([\s\S]*?)\s*<\/script>/u)?.[1];
      if (embeddedScript) {
        errors.push(...hasRussianJSDoc(embeddedScript, true).map((error) => `${file}: generated browser JS ${error}`));
      }
    }
  }
  /** Исходники со строгой проверкой JSDoc у внутренних объявлений и переменных. */
  const sourcesWithLocalJSDoc = [
    "scripts/package-macos.mjs",
    "scripts/check-runtime-licenses.mjs",
    "src/openai-credentials.ts",
    "test/editor-credentials.test.ts",
    "test/editor-briefs.test.ts",
    "test/editor-export.test.ts",
    "test/mcp-version.test.ts",
    "src/reference-study.ts",
    "test/execution-import.test.ts",
    "test/execution-reconciliation.test.ts",
    "test/reference-study.test.ts",
    "test/reference-study-http.test.ts",
  ];
  for (const sourcePath of sourcesWithLocalJSDoc) {
    /** Исходник, проходящий тот же языковой JSDoc-контроль, что TypeScript. */
    const source = await readFile(sourcePath, "utf8");
    errors.push(...hasRussianJSDoc(source, true).map(
      /** Добавляет путь исходника к сообщению о недокументированном объявлении. */
      (error) => `${sourcePath}: ${error}`,
    ));
  }
  /** Новые локальные объявления Plan-14 контролируются без устаревших локалов остальных модулей. */
  const requiredLocalDeclarations = [
    ["src/editor-service.ts", "const credentialsHost = request.headers.host;"],
    ["src/editor-service.ts", "const credentials = options.credentials ?? openAiCredentials;"],
    ["src/editor-service.ts", "let environmentKeyConsent = false;"],
    ["src/editor-service.ts", "const action = url.pathname.slice(\"/api/credentials/\".length);"],
    ["src/editor-service.ts", "const body = await readJsonBody(request, 8192)"],
    ["src/editor-service.ts", "const body = await readJsonBody(request, 1024)"],
    ["src/editor-service.ts", "const status = await credentials.status();"],
    ["src/editor-service.ts", "const apiKey = (await credentials.resolve(environmentKeyConsent)).key;"],
    ["src/editor-service.ts", "const openAiApiKey = body.mode === \"openai\"\n            ? (await credentials.resolve(environmentKeyConsent)).key\n            : undefined;"],
    ["src/cli.ts", "const apiKey = (await openAiCredentials.resolve(false)).key;"],
    ["test/asset-study.test.ts", "const consent = await fetch(`${baseUrl}/api/credentials/environment-consent`,"],
  ];
  for (const [sourcePath, declarationText] of requiredLocalDeclarations) {
    /** Исходник проверяемого локального объявления. */
    const source = await readFile(sourcePath, "utf8");
    if (missingJSDocForDeclarations(source, declarationText)) {
      errors.push(`${sourcePath}: локальное объявление ${declarationText.split("\\n", 1)[0]} отсутствует или не содержит русскоязычный JSDoc`);
    }
  }
  /** Новые тестовые callback-и, для которых следует проверять локалы и свойства типов. */
  const requiredTestBodies = [
    ["test/reference-workflow.test.ts", "читает fixture из runtime-пути, когда в рабочем каталоге нет примера"],
  ];
  for (const [sourcePath, testTitle] of requiredTestBodies) {
    /** Исходник с тестом, внутренние объявления которого проходят строгий JSDoc-контроль. */
    const source = await readFile(sourcePath, "utf8");
    errors.push(...missingJSDocInTestBody(source, testTitle).map(
      /** Добавляет путь тестового файла к каждой JSDoc ошибке. */
      (error) => `${sourcePath}: ${error}`,
    ));
  }
  /** Проверяет внутренние объявления и closure в нативном launcher отдельно от TypeScript. */
  const swiftSource = await readFile("macos/AppLauncher.swift", "utf8");
  errors.push(...missingSwiftJSDoc(swiftSource).map(
    /** Добавляет путь Swift файла к локальной документационной ошибке. */
    (error) => `macos/AppLauncher.swift: ${error}`,
  ));
  /** Исходник checker-модуля для строгой проверки новых внутренних реализаций. */
  const checkerSource = await readFile(new URL(import.meta.url), "utf8");
  /** AST модуля checker для выбора новой функции точечной проверки. */
  const checkerSourceFile = ts.createSourceFile("check-jsdoc.mjs", checkerSource, ts.ScriptTarget.Latest, true);
  /** Helper-ы checker-модуля, локальные объявления которых проверяются самопроверкой. */
  const checkerFunctionNames = ["missingJSDocForDeclarations", "missingJSDocInTestBody", "missingSwiftJSDoc"];
  for (const functionName of checkerFunctionNames) {
    /** Объявление helper по имени, для которого включена самопроверка. */
    const checkerFunction = checkerSourceFile.statements.find(
      /** Сопоставляет имя корневого объявления с выбранным helper. */
      (statement) => ts.isFunctionDeclaration(statement) && statement.name?.text === functionName,
    );
    if (!checkerFunction) {
      errors.push(`scripts/check-jsdoc.mjs: не найдена функция ${functionName}`);
    } else {
      errors.push(...hasRussianJSDoc(checkerSource.slice(checkerFunction.getFullStart(), checkerFunction.end), true).map(
        /** Помечает ошибки самопроверки локальных объявлений checker-а. */
        (error) => `scripts/check-jsdoc.mjs: ${error}`,
      ));
    }
  }
  if (errors.length) {
    process.stderr.write(`${errors.join("\n")}\n`);
    process.exitCode = 1;
  } else {
    process.stdout.write(`JSDoc проверен в ${files.length} TypeScript-файлах и ${sourcesWithLocalJSDoc.length} файлах с локальными объявлениями.\n`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
