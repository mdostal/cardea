// The project's public identity is written once (src/project.ts), and an install can name its own logo.
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { panelManifest } from '../src/panel/setup.js';
import { PROJECT, releasesUrl, repositoryUrl } from '../src/project.js';
import { parseInstallSetting, projectLogo } from '../src/settings/install.js';
import { whereHome } from './settings/where-harness.js';
import { plainAnswers, request } from './wizard/setup-support.js';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));

function* files(dir: string): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* files(path);
    else if (/\.(?:m?[jt]sx?|json)$/.test(entry.name)) yield path;
  }
}

describe('the project identity', () => {
  it('is spelled in one source file', () => {
    const [owner = '', name = ''] = PROJECT.repository.split('/');
    const spelled = [`${owner}/${name}`, `${owner}.github.io`];
    const found = ['apps/receptionist/src', 'apps/operator-ui/src', 'packages/conversation/src', 'scripts']
      .flatMap((dir) => [...files(join(ROOT, dir))])
      .filter((path) => spelled.some((text) => readFileSync(path, 'utf8').includes(text)))
      .map((path) => relative(ROOT, path));
    expect(found).toEqual(['apps/receptionist/src/project.ts']);
  });

  it('gives the addresses the code needs', () => {
    expect(repositoryUrl()).toBe(`https://github.com/${PROJECT.repository}`);
    expect(releasesUrl('example/fork')).toBe('https://github.com/example/fork/releases/download');
    expect(PROJECT.logo.startsWith(PROJECT.website)).toBe(true);
  });

  it('an install can show its own logo in the side panel; without one it is the project logo', async () => {
    const h = whereHome();
    expect(await projectLogo(h.home)).toBe(PROJECT.logo);
    await h.services.initInstance(h.home, request(plainAnswers('studio')));
    const logo = 'https://pictures.example.com/logo.png';
    expect(
      await h.services.setInstallSetting(
        h.home,
        { key: 'project.logo_url', value: logo },
        { actor: 'operator', via: 'cli', confirmedVia: 'prompt' },
      ),
    ).toMatchObject({ ok: true });
    expect(await projectLogo(h.home)).toBe(logo);
    expect(panelManifest('https://front.example.com/panel', logo)).toContain(logo);
  });

  it.each([
    'http://pictures.example.com/a.png',
    'https://127.0.0.1/a.png',
    'https://a.example.com/a.png?x=1',
    'logo.png',
  ])('refuses %s as a logo', (value) => {
    expect(() => parseInstallSetting('project.logo_url', value)).toThrow(/public https address/);
  });
});
