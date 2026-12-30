// PANT-3665 (D141): Cardea asks Plivo to place a call in four places only. The approved dispatch is one. The second is
// operator-call/dial.ts, which rings the operator's own confirmed number and has no way to be given another. The third
// is phone/ring-target.ts (PANT-4151), which puts a caller through to a configured target and takes its id, no number.
// The fourth is phone-plivo/meeting-dial.ts (PANT-4256), which dials the bridge of a meeting. It is the only one whose
// number comes from an invitation, so it is guarded from both sides: nothing but the shared leg table's `join` reaches
// it (meeting-dial-only-from-join.test.ts), and `join` checks the number against the number policy right before it.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { afterAll, describe, expect, it } from 'vitest';
import { listSourceFiles, parseFile } from '../../../../test/support/source-scan.js';
import { operatorCallStartOperation } from '../../src/operations/ops/operator-call.js';
import { ringTarget } from '../../src/phone/ring-target.js';

const appSrc = fileURLToPath(new URL('../../src', import.meta.url));
const DIALER = join('operator-call', 'dial.ts');
const RINGER = join('phone', 'ring-target.ts');
const BRIDGE = join('adapters', 'channel', 'phone-plivo', 'meeting-dial.ts');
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
  it('come from the approved dispatch, the call to the operator, the put-through and a meeting only', () => {
    expect(dials(appSrc)).toEqual([
      BRIDGE,
      MAIN,
      DIALER,
      RINGER,
      `request ${join('adapters', 'numbers', 'plivo', 'adapter.ts')}`,
    ]);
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

  it('a put-through rings what the settings hold for a target id, never a number it is given', async () => {
    const source = parseFile(join(appSrc, RINGER));
    const exported = source.statements.filter(
      (one): one is ts.FunctionDeclaration =>
        ts.isFunctionDeclaration(one) && (one.modifiers ?? []).some(({ kind }) => kind === ts.SyntaxKind.ExportKeyword),
    );
    expect(exported.map((one) => one.name?.text)).toEqual(['ringTarget']);
    expect(source.text).toContain('const target = await targets.resolve(targetId);');
    const rung: string[] = [];
    const ask = {
      line: { number: '+15550100103', answerUrl: 'https://cardea.example/ring' },
      callerNumber: '+15550100123',
      ringSeconds: 25,
    };
    const ring = (targetId: string, e164?: string) =>
      ringTarget(
        { resolve: async (id) => (id === 'desk' && e164 ? { id, label: 'Desk', e164 } : undefined) },
        { dial: async (_from, to) => (rung.push(to), 'request') },
        targetId,
        ask,
      );
    expect(await ring('desk', '+15550100142')).toEqual({ rang: true, request: 'request', number: '+15550100142' });
    for (const [id, e164] of [
      ['+15550100199', '+15550100142'],
      ['desk', undefined],
      ['desk', 'sip:x'],
    ] as const)
      expect(await ring(id, e164)).toEqual({ rang: false, why: 'unknown_target' });
    // Neither the phone they call from nor the line itself.
    for (const own of [ask.callerNumber, ask.line.number])
      expect(await ring('desk', own)).toEqual({ rang: false, why: 'callers_own_phone' });
    expect(rung).toEqual(['15550100142']);
  });

  it('a meeting is dialled in one place, after the number policy said yes to that very number', () => {
    const legs = parseFile(join(appSrc, 'adapters', 'channel', 'phone-meeting', 'legs.ts')).text;
    expect(legs.match(/\.place\(/g)).toHaveLength(1);
    const joins = legs.slice(legs.indexOf('const join = async'), legs.indexOf('.place('));
    expect(joins).toContain('const why = refusal(target);');
    expect(legs.slice(legs.indexOf('.place('))).toMatch(/^\.place\(\{[^}]*\bto: target\.dialIn\?\.e164\b/);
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
