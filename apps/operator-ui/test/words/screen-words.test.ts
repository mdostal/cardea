// @vitest-environment node
// The word test (PANT-3613, s27-words): on every operator screen, "persona" and "character" never name a part of an
// assistant. The screens say "manner" and "face"; operation names, stored fields and paths keep their names (D108).
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { oldWordsOn, screenTexts } from '../support/screen-words';

const SRC = fileURLToPath(new URL('../../src/', import.meta.url));

describe('one word for each thing on every screen', () => {
  it('no screen calls a part of an assistant a persona or a character', () => {
    const texts = screenTexts(SRC);
    expect(texts.length).toBeGreaterThan(500);
    expect(oldWordsOn(texts).map((one) => `${one.file}:${one.line} ${one.text}`)).toEqual([]);
  });

  it('catches the old words in a sentence, a label and a built sentence', () => {
    const at = (text: string) => ({ file: 'x.tsx', line: 1, text });
    expect(
      oldWordsOn([
        at('Give a character'),
        at('Persona'),
        at('Character … '),
        at('Voice, persona and character'),
        at('Character:'),
      ]),
    ).toHaveLength(5);
  });

  it('reads one word between JSX tags as drawn text', () => {
    const dir = mkdtempSync(join(tmpdir(), 'screen-words-'));
    try {
      writeFileSync(join(dir, 'Part.tsx'), 'export const Part = (n: number) => <b>Show all {n} personas</b>;\n');
      expect(oldWordsOn(screenTexts(dir)).map((one) => one.text)).toEqual(['personas']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('leaves paths, lookups, keys and text lengths alone', () => {
    const at = (text: string) => ({ file: 'x.tsx', line: 1, text });
    expect(
      oldWordsOn([
        at('/characters/ …'),
        at('… /api/v1/characters/ … /model'),
        at('characters[ … ].name'),
        at('… -character'),
        at('persona: …'),
        at('The line is too long; 500 characters at most.'),
        at('The line is … characters; a sample says at most … .'),
      ]),
    ).toEqual([]);
  });
});
