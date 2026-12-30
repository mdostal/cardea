// J3.50: Cardea starts a phone call to a meeting in one place, for one reason. Each carrier's request is in its own
// `meeting-dial.ts`; only that carrier's `meeting.ts` can reach it, and only the shared leg table's `join` uses it
// (PANT-4256).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { afterAll, describe, expect, it } from 'vitest';
import { collectModuleReferences, listSourceFiles, parseFile } from '../../../../test/support/source-scan.js';

const appSrc = fileURLToPath(new URL('../../src', import.meta.url));
const at = (...path: string[]) => ['adapters', 'channel', ...path].join(sep);
const DIALER = at('phone-twilio', 'meeting-dial.ts');
const DIALERS = [at('phone-plivo', 'meeting-dial.ts'), DIALER];
const MEETINGS = [at('phone-plivo', 'meeting.ts'), at('phone-twilio', 'meeting.ts')];
const LEGS = at('phone-meeting', 'legs.ts');

/** The name of the function or constant a node is written in, the innermost first. */
function namesAround(node: ts.Node): string[] {
  const names: string[] = [];
  for (let at: ts.Node | undefined = node.parent; at !== undefined; at = at.parent) {
    if ((ts.isVariableDeclaration(at) || ts.isFunctionDeclaration(at) || ts.isMethodDeclaration(at)) && at.name) {
      names.push(at.name.getText());
    }
  }
  return names;
}

interface DialScan {
  /** Files that ask the carrier to create a call. */
  creates: string[];
  /** Files that import the dialer. */
  importers: string[];
  /** For each `.place(...)`: the file, and the names it is written in. */
  places: { file: string; within: string[] }[];
}

function scan(src: string): DialScan {
  const found: DialScan = { creates: [], importers: [], places: [] };
  for (const path of listSourceFiles(src)) {
    const file = relative(src, path);
    const source = parseFile(path);
    for (const ref of collectModuleReferences(source)) {
      if (!ref.specifier.startsWith('.')) continue;
      const target = relative(src, resolve(dirname(path), ref.specifier)).replace(/\.js$/, '.ts');
      if (DIALERS.includes(target)) found.importers.push(file);
    }
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
        const { expression, name } = node.expression;
        const on = expression.getText(source).replace(/[\s?!]/g, '');
        if (name.text === 'create' && /(^|\.)calls$/.test(on)) found.creates.push(file);
        if (name.text === 'place') found.places.push({ file, within: namesAround(node) });
      }
      // The same request spelled as an address.
      if (ts.isStringLiteralLike(node) && /\/Calls(\.json)?$/.test(node.text)) found.creates.push(file);
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return found;
}

const scratch: string[] = [];
afterAll(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

function planted(file: string, contents: string): DialScan {
  const dir = mkdtempSync(join(tmpdir(), 'cardea-dial-'));
  scratch.push(dir);
  const path = join(dir, file);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, contents);
  return scan(dir);
}

describe('outbound calls', () => {
  it('no other outbound call exists', () => {
    const { creates, importers, places } = scan(appSrc);
    expect(creates).toEqual([DIALER]);
    expect(importers.sort()).toEqual(MEETINGS);
    expect(places).toHaveLength(1);
    expect(places[0]?.file).toBe(LEGS);
    expect(places[0]?.within).toContain('join');
  });

  it('only the meeting runner asks a joiner to join', () => {
    const callers = listSourceFiles(appSrc).filter((path) => {
      const source = parseFile(path);
      let asks = false;
      const visit = (node: ts.Node): void => {
        if (
          ts.isCallExpression(node) &&
          ts.isPropertyAccessExpression(node.expression) &&
          node.expression.name.text === 'join' &&
          /joiner$/i.test(node.expression.expression.getText(source))
        ) {
          asks = true;
        }
        ts.forEachChild(node, visit);
      };
      visit(source);
      return asks;
    });
    expect(callers.map((path) => relative(appSrc, path))).toEqual([join('meetings', 'runner.ts')]);
  });

  it('the scan sees a planted call', () => {
    const body = 'export const go = (sdk: any) => sdk.calls.create({ to: "+14155550100" });\n';
    expect(planted(join('calls', 'again.ts'), body).creates).toHaveLength(1);
    expect(
      planted(join('calls', 'raw.ts'), 'export const path = "/2010-04-01/Accounts/x/Calls.json";\n').creates,
    ).toEqual([join('calls', 'raw.ts')]);
    const other = "import { createMeetingDialer } from '../adapters/channel/phone-twilio/meeting-dial.js';\n";
    expect(planted(join('calls', 'reach.ts'), other).importers).toEqual([join('calls', 'reach.ts')]);
    const place = 'export const ring = (d: any) => d.place({});\n';
    expect(planted(LEGS, place).places).toEqual([{ file: LEGS, within: ['ring'] }]);
  });
});
