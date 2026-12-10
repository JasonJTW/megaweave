import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const CLIENT_ROOT = fileURLToPath(new URL("..", import.meta.url));
const SKIPPED = new Set([
  "node_modules",
  "__tests__",
  "e2e",
  "messages",
  "public",
]);

const EXCLUDED_FILES = new Set([
  // Developer-only Sentry demonstration page, outside the translated product UI.
  "app/[locale]/sentry-example-page/page.tsx",
  // Developer-only Sentry demonstration endpoint, outside the translated product UI.
  "app/api/sentry-example-api/route.ts",
  // Developer-only Lalamove sandbox, outside the translated product UI.
  "app/components/Lalamove/SandboxPanel.tsx",
  // Developer-only card demonstration page, outside the translated product UI.
  "app/[locale]/Card/page.tsx",
  // Driver-facing order data and Taiwan address normalization deliberately stay Chinese.
  "utils/lalamove.ts",
  // Only partner proper names remain Chinese; the rest of this page uses the catalogs.
  "app/[locale]/about/page.tsx",
]);

type Finding = { file: string; line: number; text: string };

function hardcodedTextIn(file: string, text: string): Finding[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const findings: Finding[] = [];
  const hasHan = (value: string): boolean => /\p{Script=Han}/u.test(value);
  const visit = (node: ts.Node): void => {
    const containsHan = ts.isTemplateExpression(node)
      ? [
          node.head.text,
          ...node.templateSpans.map((span) => span.literal.text),
        ].some(hasHan)
      : (ts.isStringLiteralLike(node) || ts.isJsxText(node)) &&
        hasHan(node.text);
    if (containsHan) {
      const raw = node.getText(source);
      const position =
        node.getStart(source) + raw.length - raw.trimStart().length;
      findings.push({
        file,
        line: source.getLineAndCharacterOfPosition(position).line + 1,
        text: raw.trim(),
      });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return findings;
}

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (SKIPPED.has(entry.name) || entry.name.startsWith(".")) return [];
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return /\.(ts|tsx|js|jsx|mjs|cjs)$/.test(entry.name) &&
      !entry.name.endsWith(".d.ts")
      ? [full]
      : [];
  });
}

describe("hardcoded UI text scanner", () => {
  it("reports JSX text, string literals and interpolated templates with their line numbers", () => {
    const source = [
      "const view = <span>測試</span>;",
      'toast("儲存成功");',
      "const label = `第 ${n} 張`;",
      "const plain = `中文`;",
      'const attribute = <img alt="圖片" />;',
      "const tail = `Image ${n} 張`;",
      "const middle = `${n} 張 ${suffix}`;",
    ].join("\n");
    assert.deepEqual(hardcodedTextIn("example.tsx", source), [
      { file: "example.tsx", line: 1, text: "測試" },
      { file: "example.tsx", line: 2, text: '"儲存成功"' },
      { file: "example.tsx", line: 3, text: "`第 ${n} 張`" },
      { file: "example.tsx", line: 4, text: "`中文`" },
      { file: "example.tsx", line: 5, text: '"圖片"' },
      { file: "example.tsx", line: 6, text: "`Image ${n} 張`" },
      { file: "example.tsx", line: 7, text: "`${n} 張 ${suffix}`" },
    ]);
  });

  it("ignores comments and regex literals, including those inside template expressions", () => {
    const source = [
      "// 中文註解",
      "const view = <span>{/* 中文註解 */}English</span>;",
      "const pattern = /中文/g;",
      "const label = `English ${/中文/.test(value)}`;",
      "/* 中文註解 */",
    ].join("\n");
    assert.deepEqual(hardcodedTextIn("example.tsx", source), []);
  });
});

describe("client UI text", () => {
  it("keeps Chinese text in translation catalogs or explicitly excluded files", () => {
    const findings = sourceFiles(CLIENT_ROOT).flatMap((file) => {
      const relative = path
        .relative(CLIENT_ROOT, file)
        .split(path.sep)
        .join("/");
      return EXCLUDED_FILES.has(relative)
        ? []
        : hardcodedTextIn(relative, fs.readFileSync(file, "utf8"));
    });
    assert.equal(
      findings.length,
      0,
      findings
        .map(({ file, line, text }) => `${file}:${line}: ${text}`)
        .join("\n"),
    );
  });
});
