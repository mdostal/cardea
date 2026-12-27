// The words a person reads on the operator screens (PANT-3613): the text between tags and every string literal that
// reads as words. Keys, operation names, stored fields, class names and paths are left out: one token with no space
// that starts in lower case, or holds a dot, slash, dash, underscore or colon, names code, not a thing on screen.
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import ts from 'typescript';

export interface ScreenText {
  file: string;
  line: number;
  text: string;
}

const isKey = (text: string) => !/\s/.test(text.trim()) && (/^[a-z]/.test(text.trim()) || /[./_:\\-]/.test(text));

function textsOf(file: string, source: string): ScreenText[] {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found: ScreenText[] = [];
  const add = (node: ts.Node, text: string) => {
    const trimmed = text.replace(/\s+/g, ' ').trim();
    if (!trimmed || isKey(trimmed)) return;
    found.push({ file, line: tree.getLineAndCharacterOfPosition(node.getStart()).line + 1, text: trimmed });
  };
  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return;
    if (ts.isJsxAttribute(node) && ['className', 'autoCapitalize', 'id', 'htmlFor', 'key'].includes(node.name.getText()))
      return;
    if (ts.isJsxText(node)) add(node, node.text);
    else if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) add(node, node.text);
    else if (ts.isTemplateExpression(node)) {
      add(node, [node.head.text, ...node.templateSpans.map((span) => span.literal.text)].join(' … '));
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return found;
}

/** Every piece of screen text in the given source folder. */
export function screenTexts(root: string): ScreenText[] {
  const all: ScreenText[] = [];
  for (const file of readdirSync(root, { recursive: true, encoding: 'utf8' })) {
    if (!/\.tsx?$/.test(file) || /\.d\.ts$/.test(file)) continue;
    all.push(...textsOf(relative(root, join(root, file)), readFileSync(join(root, file), 'utf8')));
  }
  return all;
}

/** "Persona" and "character" said of a part of an assistant: the screens say "manner" and "face" (s27-words). */
export const OLD_WORDS = /\b(personas?|characters?)\b/i;
