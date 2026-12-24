// S20.05 (s20-camera-mirror, D22): a live picture never reaches a model. The frame type lives in
// `live-media/`; neither the conversation engine nor a model adapter (language model, voice runtime,
// speech in and out, translation, embeddings) may reach that module, directly or through a module they
// import. The scan reads source with the TypeScript compiler API, like the other boundary tests; it is
// lint, not a sandbox.
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { listSourceFiles } from '../../../../test/support/source-scan.js';
import {
  describeReference,
  inside,
  isRelativeSpecifier,
  reachedReferences,
  targetOf,
} from '../support/import-graph.js';

const appSrc = fileURLToPath(new URL('../../src', import.meta.url));
const engineSrc = fileURLToPath(new URL('../../../../packages/conversation/src', import.meta.url));

/** The adapters a model sits behind; one that does not exist yet is covered from its first file. */
const MODEL_ADAPTERS = ['llm', 'voice-runtime', 'stt', 'tts', 'translation', 'embeddings'].map((dir) =>
  join('adapters', dir),
);

const LIVE_MEDIA = 'live-media';

const modelFiles = (src: string) =>
  MODEL_ADAPTERS.map((dir) => join(src, dir))
    .filter((dir) => existsSync(dir))
    .flatMap(listSourceFiles);

/** Every reference from a model adapter, or a module one reaches, into `live-media/`. */
function adapterFindings(src: string): string[] {
  return reachedReferences(src, modelFiles(src))
    .filter((ref) =>
      isRelativeSpecifier(ref.specifier)
        ? inside(join(src, LIVE_MEDIA), targetOf(ref.file, ref.specifier))
        : ref.specifier.includes(LIVE_MEDIA),
    )
    .map((ref) => `${describeReference(src, ref)} reaches ${LIVE_MEDIA}/`);
}

/** Every reference in the engine that names live media; the engine reaches no app module at all. */
function engineFindings(engine: string): string[] {
  return reachedReferences(engine, listSourceFiles(engine))
    .filter(
      (ref) =>
        ref.specifier.includes(LIVE_MEDIA) ||
        (isRelativeSpecifier(ref.specifier) && !inside(engine, targetOf(ref.file, ref.specifier))),
    )
    .map((ref) => `engine ${describeReference(engine, ref)} reaches ${LIVE_MEDIA}/`);
}

const scratch: string[] = [];
afterAll(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

/** A fake app tree and engine in TMPDIR, with the live-media module and the given files. */
function planted(files: Record<string, string>): { src: string; engine: string } {
  const dir = mkdtempSync(join(tmpdir(), 'cardea-live-media-imports-'));
  scratch.push(dir);
  const all: Record<string, string> = {
    'src/live-media/index.ts': 'export interface CameraFrame { jpeg: Uint8Array }\n',
    'src/adapters/llm/index.ts': 'export const llm = 1;\n',
    'engine/loop/turn.ts': 'export const turn = 1;\n',
    ...files,
  };
  for (const [path, contents] of Object.entries(all)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), contents);
  }
  return { src: join(dir, 'src'), engine: join(dir, 'engine') };
}

describe('S20.05 live-media imports', () => {
  it('no model adapter and nothing in the engine reaches live media', () => {
    expect(adapterFindings(appSrc)).toEqual([]);
    expect(engineFindings(engineSrc)).toEqual([]);
    // The scans read the real trees.
    expect(modelFiles(appSrc).length).toBeGreaterThan(20);
    expect(listSourceFiles(engineSrc).length).toBeGreaterThan(20);
    expect(existsSync(join(appSrc, LIVE_MEDIA, 'index.ts'))).toBe(true);
  });

  it.each([
    [
      'src/adapters/llm/vision.ts',
      "import type { CameraFrame } from '../../live-media/index.js';\nexport type F = CameraFrame;\n",
    ],
    ['src/adapters/voice-runtime/peek.ts', "export const load = () => import('../../live-media/index.js');\n"],
    ['src/adapters/tts/again.ts', "export { createLiveMedia } from '../../live-media/index.js';\n"],
  ])('rejects %s importing it', (path, contents) => {
    const { src } = planted({ [path]: contents });
    expect(adapterFindings(src)).toEqual([expect.stringContaining(`${relative(src, join(dirname(src), path))}:1`)]);
  });

  it('rejects a model adapter that reaches it through another module', () => {
    const { src } = planted({
      'src/adapters/stt/hear.ts': "import { frame } from '../../core/frames.js';\nexport { frame };\n",
      'src/core/frames.ts': "export { createLiveMedia as frame } from '../live-media/index.js';\n",
    });
    expect(adapterFindings(src)).toEqual([
      'core/frames.ts:1 ../live-media/index.js via adapters/stt/hear.ts reaches live-media/',
    ]);
  });

  it('rejects the engine naming it', () => {
    const { engine } = planted({
      'engine/loop/look.ts':
        "import type { CameraFrame } from '../../src/live-media/index.js';\nexport type F = CameraFrame;\n",
      'engine/loop/named.ts': "export type { CameraFrame } from '@cardea/receptionist/live-media';\n",
    });
    expect(engineFindings(engine)).toHaveLength(2);
  });

  it('accepts the operator side importing it', () => {
    const { src } = planted({
      'src/http/live-media.ts':
        "import type { LiveMedia } from '../live-media/index.js';\nexport type L = LiveMedia;\n",
    });
    expect(adapterFindings(src)).toEqual([]);
  });
});
