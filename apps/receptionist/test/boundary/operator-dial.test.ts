// PANT-3665 (D141): Cardea asks Plivo to place a call in two places only. The approved dispatch is one; the other
// is operator-call/dial.ts, which rings the operator's own confirmed number and has no way to be given another.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { afterAll, describe, expect, it } from 'vitest';
import { listSourceFiles, parseFile } from '../../../../test/support/source-scan.js';
import { operatorCallStartOperation } from '../../src/operations/ops/operator-call.js';

const appSrc = fileURLToPath(new URL('../../src', import.meta.url));
const DIALER = join('operator-call', 'dial.ts');
const MAIN = join('core', 'main.ts');

/** Every `<something>.dial(from, to, answer)`: a call of the phone company's dial has three arguments or more. */
function dials(src: string): string[] {
  const found: string[] = [];
  for (const path of listSourceFiles(src)) {
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
        const { expression, name } = node.expression;
        const on = expression.getText();
        if (name.text === 'dial' && node.arguments.length >= 3 && /numbers|PlivoNumbers/i.test(on)) {
          found.push(relative(src, path));
        }
      }
      // The same request spelled as an address.
      if (ts.isStringLiteralLike(node) && node.text === 'Call/') found.push(`request ${relative(src, path)}`);
      ts.forEachChild(node, visit);
    };
    visit(parseFile(path));
  }
  return found.sort();
}

const scratch: string[] = [];
afterAll(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

describe('calls placed through Plivo', () => {
  it('come from the approved dispatch and the call to the operator only', () => {
    expect(dials(appSrc)).toEqual([MAIN, DIALER, `request ${join('adapters', 'numbers', 'plivo', 'adapter.ts')}`]);
  });

  it('the operator is rung by a function that takes no number', () => {
    const source = parseFile(join(appSrc, DIALER));
    const exported = source.statements.filter(
      (one): one is ts.FunctionDeclaration => ts.isFunctionDeclaration(one) && one.name !== undefined,
    );
    expect(exported.map((one) => one.name?.text)).toEqual(['ringOperator']);
    expect(exported[0]?.parameters.map((one) => `${one.name.getText()}: ${one.type?.getText()}`)).toEqual([
      'home: HomePath',
      'line: OutgoingLine',
      'purpose: CallPurpose',
    ]);
    // The line is the install's own number, the one it calls from; the number rung comes from the store.
    expect(source.text).toMatch(/const to = purpose === 'confirm' \? phone\.pending : phone\.number;/);
  });

  it('no input of the operation holds a number', () => {
    expect(operatorCallStartOperation.input.safeParse({}).success).toBe(true);
    for (const input of [{ number: '+14155550188' }, { to: '+14155550188' }, { phone: '+14155550188' }]) {
      expect(operatorCallStartOperation.input.safeParse(input).success).toBe(false);
    }
  });

  it('the scan sees a planted call', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cardea-operator-dial-'));
    scratch.push(dir);
    mkdirSync(join(dir, 'calls'));
    writeFileSync(join(dir, 'calls', 'ring.ts'), "export const go = (numbers: any) => numbers.dial('1', '2', 'x');\n");
    expect(dials(dir)).toEqual([join('calls', 'ring.ts')]);
  });
});
