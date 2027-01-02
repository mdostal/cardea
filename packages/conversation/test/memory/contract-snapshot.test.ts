// M5.87: the memory contract is frozen. Three adapters (built-in, the MCP server's and the test one)
// keep it, and an adapter outside this build would too. A change of a type, a method or a conformance
// case changes a committed file that a reviewer reads: run this file with `-u`, and say in the pull
// request what every adapter has to do about it.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { memoryConformance } from '../../src/testing/index.js';
import { MEMORY_SAMPLES } from '../support/memory-samples.js';

const source = (path: string) => readFileSync(new URL(`../../src/${path}`, import.meta.url), 'utf8');

/** Every exported interface, type, constant and class or function head of a module, without its comments. */
function surfaceOf(path: string): string {
  const code = source(path)
    .replace(/\/\*\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
  const declared = code.match(/^export (?:interface|class) [\s\S]*?^\}$|^export type [\s\S]*?;$/gm) ?? [];
  const functions = code.match(/^export function [\s\S]*? \{$/gm) ?? [];
  const constants = code.match(/^export const .*$/gm) ?? [];
  return `${[...declared, ...functions.map((one) => one.replace(/ \{$/, ';')), ...constants]
    .map((one) => one.replace(/\n\s*\n/g, '\n'))
    .join('\n\n')}\n`;
}

/** The names of the conformance cases, as an adapter's test run lists them. */
function caseNames(): string[] {
  const names: string[] = [];
  const note = (name: string) => void names.push(name);
  memoryConformance(
    { id: 'memory.any', create: async () => Promise.reject(new Error('not run')) },
    {
      describe: (_name: string, body: () => void) => body(),
      it: note,
      expect,
    } as never,
    MEMORY_SAMPLES,
  );
  return names;
}

describe('the memory contract (M5.87)', () => {
  it('memory contract is frozen', async () => {
    const contract = surfaceOf('memory/contract.ts');
    for (const name of ['MemoryCapability', 'KnowledgeGraph', 'ExportRecord', 'checkPut'])
      expect(contract).toContain(name);
    await expect(contract).toMatchFileSnapshot('./frozen/memory-contract.txt');
    await expect(surfaceOf('memory/public-entry.ts')).toMatchFileSnapshot('./frozen/public-entry.txt');
    const cases = caseNames();
    expect(cases.length).toBeGreaterThan(20);
    await expect(`${cases.join('\n')}\n`).toMatchFileSnapshot('./frozen/memory-conformance-cases.txt');
  });

  it('the contract no longer calls itself unstable', () => {
    expect(source('memory/contract.ts')).not.toMatch(/unstable/i);
  });
});
