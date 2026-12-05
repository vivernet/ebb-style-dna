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
export function hasRussianJSDoc(source) {
  const sourceFile = ts.createSourceFile("source.ts", source, ts.ScriptTarget.Latest, true);
  const errors = [];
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
    if (ts.isVariableStatement(node) && ts.getModifiers(node)?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)) {
      subject = node;
    }
    if (subject && !isDocumented(subject)) {
      const name = subject.name?.getText(sourceFile) ?? subject.parent?.name?.getText(sourceFile) ?? "объявление";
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
    errors.push(...hasRussianJSDoc(await readFile(file, "utf8")).map((error) => `${file}: ${error}`));
  }
  if (errors.length) {
    process.stderr.write(`${errors.join("\n")}\n`);
    process.exitCode = 1;
  } else {
    process.stdout.write(`JSDoc проверен в ${files.length} файлах.\n`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
