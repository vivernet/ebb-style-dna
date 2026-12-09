import ts from "typescript";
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

/** Завершает проверку с ненулевым кодом при неполной документации. */
async function main() {
  const files = await findSources("src");
  const errors = [];
  for (const file of files) {
    const source = await readFile(file, "utf8");
    errors.push(...hasRussianJSDoc(source).map((error) => `${file}: ${error}`));
    if (file.endsWith("editor-page.ts")) {
      const javascriptModule = ts.transpileModule(source, {
        compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 },
      }).outputText;
      const moduleUrl = `data:text/javascript;base64,${Buffer.from(javascriptModule).toString("base64")}`;
      const pageModule = await import(moduleUrl);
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
  ];
  for (const sourcePath of sourcesWithLocalJSDoc) {
    /** Исходник, проходящий тот же языковой JSDoc-контроль, что TypeScript. */
    const source = await readFile(sourcePath, "utf8");
    errors.push(...hasRussianJSDoc(source, true).map(
      /** Добавляет путь исходника к сообщению о недокументированном объявлении. */
      (error) => `${sourcePath}: ${error}`,
    ));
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
