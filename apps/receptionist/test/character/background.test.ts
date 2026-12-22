import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { defaultCharacterDir } from '../../src/character/default.js';
import { importCharacterFromFolder, placeImage, readInstalledCharacter } from '../../src/character/store.js';
import { cliServices } from '../../src/cli/services.js';
import { operations } from '../../src/operations/index.js';
import { runApprove } from '../../src/operations/interactive/approvals.js';
import { initialised, signIn, uiServer } from '../control/ui/support.js';

it('S9.52 fresh character and panel reads agree on approved image and palette backgrounds', async () => {
  const home = await initialised();
  const dir = join(home, 'example');
  mkdirSync(dir);
  for (const file of ['idle.png', 'scene.png']) copyFileSync(join(defaultCharacterDir(), 'idle.png'), join(dir, file));
  writeFileSync(
    join(dir, 'character.yaml'),
    `format_version: 1
name: Example
states: {idle: idle.png}
backgrounds: {garden: scene.png}
palette: {background: "#123", accent: "#abc"}
`,
  );
  const imported = importCharacterFromFolder(home, 'studio', dir, { adapter: 'character.local', source: 'local' });
  if (!imported.ok) throw new Error('fixture failed');
  const server = uiServer(home);
  const { token } = await signIn(server, home);
  const post = (operation: string, input = {}) =>
    server.inject({
      method: 'POST',
      url: `/api/v1/operations/character.${operation}`,
      headers: { authorization: `Bearer ${token}` },
      payload: { slug: 'studio', ...input },
    });
  const read = () => readInstalledCharacter(home, 'studio');
  const gallery = async () => (await post('gallery')).json().data;
  const scene = imported.character.images.find((i) => i.path === 'scene.png')?.id;
  expect((await gallery()).backgrounds).toEqual([scene, '#123', '#abc']);
  expect(placeImage(imported.character, 'background', '#bad')).toBe(false);
  for (const [image, path] of [
    [scene, 'scene.png'],
    ['#abc', '#abc'],
  ]) {
    const before = read()?.defaultBackground;
    const response = await post('place', { state: 'background', image });
    expect(response.statusCode).toBe(202);
    expect(read()?.defaultBackground).toBe(before);
    await runApprove(
      response.json().data.pending_approval.id,
      { home },
      {
        registry: operations,
        services: cliServices(),
        env: {},
        isTerminal: true,
        stdout: () => {},
        stderr: () => {},
        setExitCode: () => {},
        ask: async (question) => /Type "([A-Z0-9]+)" to apply this change/.exec(question)?.[1] ?? '',
      },
    );
    expect(read()?.defaultBackground).toBe(path);
    expect((await gallery()).background).toBe(image);
  }
});
