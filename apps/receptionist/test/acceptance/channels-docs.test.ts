// Every channel that ships is described, and every operation of the channels is in the reference of the control
// surfaces. What nobody tried with a real account is in docs/live-checks.yaml.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { operations } from '../../src/operations/index.js';

const ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const read = (file: string) => readFileSync(join(ROOT, file), 'utf8');
const DOCUMENTS = ['docs/channels.md', 'docs/a2a.md', 'docs/first-receptionist.md'];
const withoutCode = (text: string) => text.replace(/```[\s\S]*?```/g, '');
const anchorsOf = (file: string) =>
  [...withoutCode(read(file)).matchAll(/^#{1,6} (.+)$/gm)].map(([, heading = '']) =>
    heading
      .trim()
      .toLowerCase()
      .replace(/[^\p{L}\p{N} _-]/gu, '')
      .replace(/ /g, '-'),
  );
describe('the documents of the channels epic (C4.102)', () => {
  it('are complete and lead somewhere', () => {
    // Every text channel that ships has its own section.
    const channels = read('docs/channels.md');
    const shipping = readdirSync(join(ROOT, 'apps/receptionist/src/adapters/channel'), { withFileTypes: true })
      .map(({ name }) => `channel.${name}`)
      .filter((id) => channels.includes(`(\`${id}\`)`));
    expect(shipping).toEqual(
      expect.arrayContaining(['channel.a2a', 'channel.discord', 'channel.slack', 'channel.telegram']),
    );
    for (const id of shipping) {
      expect(channels).toMatch(new RegExp(`^## .+\\(\`${id}\`\\)$`, 'm'));
    }

    const surfaces = read('docs/control-surfaces.md');
    const ofEpic = operations.operations
      .map(({ name }) => name)
      .filter((name) => /^(channels|a2a|contacts\.identities)\./.test(name));
    expect(ofEpic).toHaveLength(11);
    for (const name of ofEpic) expect(surfaces, name).toContain(`| \`${name}\` |`);

    const broken = DOCUMENTS.flatMap((file) =>
      [...withoutCode(read(file)).matchAll(/\]\(([^)\s]+)\)/g)].flatMap(([, link = '']) => {
        if (/^[a-z]+:/.test(link)) return [];
        const [path = '', anchor] = link.split('#');
        const target = path === '' ? file : join(dirname(file), path);
        if (!existsSync(join(ROOT, target))) return [`${file}: ${link}`];
        return anchor === undefined || anchorsOf(target).includes(anchor) ? [] : [`${file}: ${link}`];
      }),
    );
    expect(broken).toEqual([]);
  });
});
