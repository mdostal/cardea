// PANT-2412 (C4.33): research scripts stay outside the application: nothing that ships imports one.
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { collectModuleReferences, listSourceFiles, parseFile } from '../../../../test/support/source-scan.js';

const SOURCES = ['apps/receptionist/src', 'apps/operator-ui/src', 'packages/conversation/src'];

describe('research scripts', () => {
  it('research scripts stay outside the application', () => {
    const found = SOURCES.flatMap((dir) =>
      listSourceFiles(fileURLToPath(new URL(`../../../../${dir}`, import.meta.url))),
    )
      .flatMap((file) => collectModuleReferences(parseFile(file)).map((ref) => `${file}: ${JSON.stringify(ref)}`))
      .filter((line) => /scripts\/research|docs\/research/.test(line));
    expect(found).toEqual([]);
  });
});
