// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const src = fileURLToPath(new URL('../../src', import.meta.url));

/** Ways to turn a string into markup or code. None of them may appear in the UI source. */
const FORBIDDEN = [
  'dangerouslySetInnerHTML',
  'innerHTML',
  'outerHTML',
  'insertAdjacentHTML',
  'document.write',
  'createContextualFragment',
  'DOMParser',
  'srcdoc',
  'srcDoc',
  'javascript:',
  'eval(',
  'new Function',
  'setHTMLUnsafe',
  'parseHTMLUnsafe',
];

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? files(join(dir, entry.name)) : [join(dir, entry.name)],
  );
}

describe('UI.23 source scan', () => {
  it('no raw html sinks in source', () => {
    const found: string[] = [];
    const all = files(src);
    expect(all.length).toBeGreaterThan(10);
    for (const file of all) {
      const text = readFileSync(file, 'utf8');
      for (const name of FORBIDDEN) if (text.includes(name)) found.push(`${relative(src, file)}: ${name}`);
    }
    expect(found).toEqual([]);
  });
});
