// B4.22: the testing entry takes the test framework as a parameter and never
// imports it, in code or in types (R0.17).
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { collectModuleReferences, listSourceFiles, parseFile } from '../../../test/support/source-scan.js';

const testingSrc = fileURLToPath(new URL('../src/testing', import.meta.url));

const TEST_FRAMEWORKS = /^(vitest|@vitest\/|jest|@jest\/|mocha|chai|node:test$)/;

/** Every reference to a test framework module in the source files under `dir`. */
function frameworkReferences(dir: string): string[] {
  return listSourceFiles(dir).flatMap((file) =>
    collectModuleReferences(parseFile(file))
      .filter((ref) => TEST_FRAMEWORKS.test(ref.specifier))
      .map((ref) => `${relative(dir, ref.file)}:${ref.line} ${ref.kind} ${ref.specifier}`),
  );
}

const scratch: string[] = [];
afterAll(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

describe('testing entry', () => {
  it('testing entry does not import vitest', () => {
    const files = readdirSync(testingSrc);
    expect(files).toContain('conformance.ts');
    expect(files).toContain('index.ts');
    expect(frameworkReferences(testingSrc)).toEqual([]);
  });

  it('the scan catches a vitest import in code and in types', () => {
    const forms = [
      "import { it } from 'vitest';\nexport { it };\n",
      "import type { expect } from 'vitest';\nexport type E = typeof expect;\n",
      "export type { Assertion } from 'vitest';\n",
      "export type T = import('vitest').Assertion;\n",
      "export const v = import('vitest');\n",
      "import type { Mock } from '@vitest/spy';\nexport type M = Mock;\n",
    ];
    for (const contents of forms) {
      const dir = mkdtempSync(join(tmpdir(), 'cardea-testing-entry-'));
      scratch.push(dir);
      writeFileSync(join(dir, 'planted.ts'), contents);
      expect(frameworkReferences(dir), contents).toHaveLength(1);
    }
  });
});
