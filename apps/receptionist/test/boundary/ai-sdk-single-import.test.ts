import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import {
  collectModuleReferences,
  engineDependencyFindings,
  listSourceFiles,
  parseFile,
  readJson,
} from '../../../../test/support/source-scan.js';

const appSrc = fileURLToPath(new URL('../../src', import.meta.url));
const repoRoot = fileURLToPath(new URL('../../../..', import.meta.url));

/** The application files allowed to import the AI SDK: embeddings, models, speech, and Gemini Live's wire (D33, PANT-2921). */
const WRAPPERS = [
  ['adapters', 'embeddings', 'ai-sdk.ts'].join(sep),
  ['adapters', 'llm', 'ai-sdk.ts'].join(sep),
  ['adapters', 'tts', 'ai-sdk-speech.ts'].join(sep),
  ['adapters', 'voice-runtime', 'gemini-live', 'wire.ts'].join(sep),
];

const isSdk = (specifier: string) =>
  specifier === 'ai' || specifier.startsWith('ai/') || specifier.startsWith('@ai-sdk/');

/** Every file under `srcDir` that names the AI SDK, relative to `srcDir`. */
function sdkImporters(srcDir: string): string[] {
  const files = new Set<string>();
  for (const file of listSourceFiles(srcDir)) {
    for (const ref of collectModuleReferences(parseFile(file))) {
      if (isSdk(ref.specifier)) files.add(relative(srcDir, file));
    }
  }
  return [...files].sort();
}

const scratch: string[] = [];
afterAll(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

describe('AI SDK boundary', () => {
  it('only the two wrappers import the SDK', () => {
    expect(sdkImporters(appSrc)).toEqual(WRAPPERS);

    // The engine still lists only the zod peer: the SDK stays in the application.
    const engine = readJson(join(repoRoot, 'packages', 'conversation', 'package.json'));
    const lockfile = readJson(join(repoRoot, 'package-lock.json'));
    expect(engineDependencyFindings(engine, lockfile)).toEqual([]);

    // The scan sees a planted further importer, in any import form.
    for (const planted of [
      "import { generateText } from 'ai';\nexport { generateText };\n",
      "export { createOpenAI } from '@ai-sdk/openai';\n",
      "export const load = () => import('ai/test');\n",
    ]) {
      const dir = mkdtempSync(join(tmpdir(), 'cardea-ai-sdk-'));
      scratch.push(dir);
      mkdirSync(join(dir, 'core'));
      writeFileSync(join(dir, 'core', 'planted.ts'), planted);
      expect(sdkImporters(dir)).toEqual([join('core', 'planted.ts')]);
    }
  });
});
