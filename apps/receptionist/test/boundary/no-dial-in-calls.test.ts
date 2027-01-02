// The post-call code in src/calls decides what a finished call became; it must
// never place or forward a call itself (s1-call-outcomes, S1.49). Forwarding is
// the live channel's job; outcome code only reads the channel's ForwardResult.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { afterAll, describe, expect, it } from 'vitest';
import { collectModuleReferences, listSourceFiles, parseFile } from '../../../../test/support/source-scan.js';

const appSrc = fileURLToPath(new URL('../../src', import.meta.url));

/** App directories that can reach a phone network or the outside world. */
const DIALLING_DIRS = ['adapters', 'tunnel'];
/** Packages and built-ins that can dial or open a connection. */
const DIALLING_MODULES =
  /^(twilio|@twilio\/|node:(child_process|net|http|https|http2|dgram|tls)$|(child_process|net|http|https|http2|dgram|tls)$)/;
/** Names that only exist to place, route or forward a call. */
const DIALLING_NAMES = new Set(['LiveChannelAdapter', 'ResolvedTarget', 'NumbersAdapter']);
/** Methods that place or forward a call. */
const DIALLING_METHODS = new Set(['forward', 'dial', 'originate', 'transfer']);

function dialFindings(src: string): string[] {
  const findings: string[] = [];
  for (const file of listSourceFiles(join(src, 'calls'))) {
    const sf = parseFile(file);
    const where = (line: number) => `${relative(src, file)}:${line}`;
    for (const ref of collectModuleReferences(sf)) {
      const spec = ref.specifier;
      if (DIALLING_MODULES.test(spec)) findings.push(`${where(ref.line)} imports ${spec}`);
      if (spec.startsWith('.')) {
        const top = relative(src, resolve(dirname(file), spec)).split(sep)[0] ?? '';
        if (DIALLING_DIRS.includes(top)) findings.push(`${where(ref.line)} imports ${spec}`);
      }
    }
    const visit = (node: ts.Node): void => {
      const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
      if (ts.isIdentifier(node) && DIALLING_NAMES.has(node.text)) findings.push(`${where(line)} names ${node.text}`);
      if (
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        DIALLING_METHODS.has(node.expression.name.text)
      ) {
        findings.push(`${where(line)} calls .${node.expression.name.text}()`);
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  return findings;
}

const scratch: string[] = [];
afterAll(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

function planted(contents: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'cardea-calls-'));
  scratch.push(dir);
  const src = join(dir, 'src');
  mkdirSync(join(src, 'calls'), { recursive: true });
  writeFileSync(join(src, 'calls', 'finish.ts'), contents);
  return src;
}

describe('outcome code boundary', () => {
  it('outcome code cannot dial', () => {
    expect(listSourceFiles(join(appSrc, 'calls')).length).toBeGreaterThan(0);
    expect(dialFindings(appSrc)).toEqual([]);
  });

  it.each([
    ["import twilio from 'twilio';\n"],
    ["import { request } from 'node:https';\n"],
    ["import { spawn } from 'node:child_process';\n"],
    ["import { connect } from '../adapters/telephony/twilio.js';\n"],
    ["export const t = () => import('../tunnel/index.js');\n"],
    ["import type { LiveChannelAdapter } from '../contracts/index.js';\n"],
    ["import type { ResolvedTarget } from '../contracts/index.js';\n"],
    ['export const go = (ch: { forward(id: string): void }) => ch.forward("desk");\n'],
    ['export const go = (n: { dial(to: string): void }) => n.dial("+13035550100");\n'],
  ])('rejects planted dialling code: %s', (contents) => {
    expect(dialFindings(planted(contents))).toHaveLength(1);
  });

  it('accepts outcome code that only reads a forward result', () => {
    const src = planted(
      "import type { ForwardResult } from '../contracts/index.js';\nexport const ok = (r: ForwardResult) => r.reached === 'yes';\n",
    );
    expect(dialFindings(src)).toEqual([]);
  });
});
