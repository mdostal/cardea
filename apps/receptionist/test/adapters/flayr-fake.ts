import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import https from 'node:https';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { expect, vi } from 'vitest';
import { fixtureCleanup } from '../../../../test/support/fixture-cleanup.js';
import { defaultCharacterDir } from '../../src/character/default.js';
import { readInstalledCharacter } from '../../src/character/store.js';
import { createOperationContext } from '../../src/operations/context.js';
import { characterRefreshOperation as refresh } from '../../src/operations/ops/character.js';
import { collectAnswers } from '../../src/wizard/setup.js';
import { setupHome } from '../wizard/setup-support.js';
import { scriptedPrompter } from '../wizard/support.js';

export const KEY = 'example-sentinel-read-key';
const base = '/api/v2/characters';
/** The test file that uses the fake now: only its spies are taken down here. */
let usedBy: string | undefined;
fixtureCleanup(() => {
  if (usedBy !== undefined && usedBy === expect.getState().testPath) vi.restoreAllMocks();
});

// Flayr v2 response envelopes, at the HTTPS boundary so the real status,
// redirect and streaming limits run without contacting a network.
// Files are served at images.example by path. Other image paths return the default PNG.
export function fakeFlayr(files: Record<string, Buffer> = {}) {
  usedBy = expect.getState().testPath;
  const png = readFileSync(join(defaultCharacterDir(), 'idle.png'));
  const characters = [
    { id: 'one', name: 'Example One' },
    { id: 'two', name: 'Example Two' },
  ];
  const bible = {
    identity: { name: 'Example Desk', toneWords: ['warm'] },
    personality: { traits: ['kind'], humor: 'dry', boundaries: ['No quotes'], sampleLines: ['Hello'] },
    voice: { gatewayModelId: 'example-model', gatewayVoice: 'first', instructions: 'Calm' },
    look: { palette: ['#123456', '#abcdef'] },
  };
  const assets: {
    role: string;
    approved: boolean;
    url: string;
    state?: string;
    format?: string;
    bytes?: number;
    sha256?: string;
  }[] = [
    { role: 'hero', approved: true, url: 'https://images.example/hero' },
    { role: 'expression', approved: true, url: 'https://images.example/smile' },
    { role: 'expression', approved: false, url: 'https://images.example/draft' },
  ];
  const requests: { path: string; headers: unknown; method: string }[] = [];
  /** A status Flayr answers for a path instead of 200, e.g. 429. */
  const statuses: Record<string, number> = {};
  const routes: Record<string, unknown> = {
    [base + '?status=all']: { characters },
    [base + '/two/export']: {
      format: 'flayr.open-character',
      formatVersion: 1,
      character: characters[1],
      bibleVersionId: 'ver_1',
      bible,
      assets,
    },
    [base + '/two/assets']: { characterId: 'two', assets },
  };
  const serve = (url: URL, opts: https.RequestOptions, callback: (res: Readable) => void) => {
    const path = url.pathname + url.search;
    requests.push({ path, headers: opts.headers, method: opts.method ?? 'GET' });
    const body =
      url.hostname === 'images.example'
        ? path === '/html'
          ? Buffer.from('<html>')
          : (files[path] ?? png)
        : Buffer.from(JSON.stringify(routes[path] ?? {}));
    const res = Object.assign(Readable.from([body]), {
      statusCode: statuses[path] ?? (path === '/redirect' ? 302 : 200),
      headers: { location: 'https://127.0.0.1/private' },
      complete: true,
    });
    callback(res);
    return new EventEmitter();
  };
  vi.spyOn(https, 'get').mockImplementation(serve as unknown as typeof https.get);
  return { requests, bible, assets, files, statuses, routes };
}

export async function install() {
  const h = setupHome();
  const prompter = scriptedPrompter({
    slug: 'studio',
    brand: 'Example Studio',
    blurb: 'Design consulting.',
    'character.mode': 'character.flayr',
    'character.flayr.API_KEY': KEY,
    'character.flayr.character_id': '2. Example Two',
  });
  const ask = vi.spyOn(prompter, 'ask');
  const result = await h.run(['init'], (answers) =>
    collectAnswers({ registry: h.mechanism.registry, prompter, answers }),
  );
  expect(result.err).toBe('');
  expect(result.code).toBe(0);
  const read = () => readInstalledCharacter(h.home, 'studio');
  const ctx = createOperationContext({ home: h.home, services: h.services, via: 'cli', confirmedVia: 'prompt' });
  const input = refresh.input.parse({ slug: 'studio' });
  return {
    h,
    read,
    ask,
    result,
    shown: prompter.shown,
    preview: () => refresh.confirm?.preview?.(ctx, input),
    apply: () => refresh.handler(ctx, input),
  };
}
