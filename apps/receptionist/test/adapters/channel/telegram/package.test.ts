// C4.80: the Telegram package is imported only inside the Chat SDK boundary and is pinned to the exact
// version of `chat`. The boundary test covers every platform package; this one names Telegram's.
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  collectModuleReferences,
  listSourceFiles,
  parseFile,
  readJson,
} from '../../../../../../test/support/source-scan.js';

const app = fileURLToPath(new URL('../../../../', import.meta.url));
const PACKAGE = '@chat-adapter/telegram';

describe('channel.telegram package', () => {
  it('package inside the boundary', () => {
    const src = join(app, 'src');
    const importers = listSourceFiles(src)
      .filter((file) => collectModuleReferences(parseFile(file)).some((ref) => ref.specifier === PACKAGE))
      .map((file) => relative(src, file));
    expect(importers).toEqual([['adapters', 'channel', 'chat-sdk', 'telegram.ts'].join(sep)]);

    const { dependencies } = readJson(join(app, 'package.json')) as { dependencies: Record<string, string> };
    expect(dependencies[PACKAGE]).toMatch(/^\d+\.\d+\.\d+$/);
    expect(dependencies[PACKAGE]).toBe(dependencies.chat);

    const lock = readJson(join(app, '..', '..', 'package-lock.json')) as {
      packages: Record<string, { version: string; license?: string; hasInstallScript?: boolean }>;
    };
    const locked = lock.packages[`node_modules/${PACKAGE}`];
    expect(locked).toMatchObject({ version: dependencies.chat, license: 'MIT' });
    expect(locked?.hasInstallScript).toBeUndefined();
  });
});
