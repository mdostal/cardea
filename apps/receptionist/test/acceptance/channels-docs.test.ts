// C4.102: the handoff of the channels epic says what shipped with its evidence, what was not shipped and
// what nobody tried with a real account; every channel that ships is described; and every operation of the
// epic is in the reference of the control surfaces.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { operations } from '../../src/operations/index.js';

const ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const read = (file: string) => readFileSync(join(ROOT, file), 'utf8');
const DOCUMENTS = ['docs/channels.md', 'docs/a2a.md', 'docs/first-receptionist.md', 'docs/handoff-epic-4.md'];
const SECTIONS = [
  'What shipped, and the evidence',
  'Adapters that passed',
  'Replaced or not shipped',
  'Package checks',
  'Not verified by tests',
  'Deferred',
  'Open decisions',
];

const withoutCode = (text: string) => text.replace(/```[\s\S]*?```/g, '');
const anchorsOf = (file: string) =>
  [...withoutCode(read(file)).matchAll(/^#{1,6} (.+)$/gm)].map(([, heading = '']) =>
    heading
      .trim()
      .toLowerCase()
      .replace(/[^\p{L}\p{N} _-]/gu, '')
      .replace(/ /g, '-'),
  );
const section = (text: string, heading: string): string =>
  text.split(/^## /m).find((part) => part.startsWith(`${heading}\n`)) ?? '';
const rowsOf = (text: string) =>
  text
    .split('\n')
    .filter((line) => line.startsWith('| '))
    .slice(1)
    .map((line) => line.split('|').map((cell) => cell.trim()));

describe('the documents of the channels epic (C4.102)', () => {
  it('handoff and docs are complete', () => {
    const handoff = read('docs/handoff-epic-4.md');
    for (const heading of SECTIONS) expect(section(handoff, heading).length, heading).toBeGreaterThan(200);
    const epic = parse(read('.pHive/epics/cardea-s3-channels/epic.yaml')) as { done_when: string; deferred: string[] };
    const shipped = rowsOf(section(handoff, SECTIONS[0] as string)).map(([, promise]) => promise);
    expect(shipped).toEqual(epic.done_when.trim().split(/(?<=\.)\s+(?=[A-Z])/));
    // One was deferred and has been built since: erasing one person.
    const deferred = section(handoff, 'Deferred').match(/^- /gm);
    expect(deferred).toHaveLength(epic.deferred.filter((one) => !one.startsWith('A per-person erase')).length);

    const files = [...handoff.matchAll(/`((?:receptionist|operator-ui)\/[^`]+)`/g)].map(([, file]) => file as string);
    expect(files.length).toBeGreaterThan(12);
    expect(files.filter((file) => !existsSync(join(ROOT, 'apps', file)))).toEqual([]);

    // The versions in the table are the ones that are installed.
    const manifest = JSON.parse(read('apps/receptionist/package.json')) as { dependencies: Record<string, string> };
    const checked = rowsOf(section(handoff, 'Package checks')).flatMap(([, names = '', version]) =>
      [...names.matchAll(/`([^`]+)`/g)].map(([, name]) => [name, version]),
    );
    const ours = Object.entries(manifest.dependencies).filter(([name]) =>
      /^(chat$|@chat-adapter|@slack|@a2a)/.test(name),
    );
    expect(Object.fromEntries(checked)).toEqual(Object.fromEntries(ours));

    // Every text channel that ships: its own section, its place in the handoff and something to try.
    const channels = read('docs/channels.md');
    const shipping = readdirSync(join(ROOT, 'apps/receptionist/src/adapters/channel'), { withFileTypes: true })
      .map(({ name }) => `channel.${name}`)
      .filter((id) => channels.includes(`(\`${id}\`)`));
    expect(shipping).toEqual(
      expect.arrayContaining(['channel.a2a', 'channel.discord', 'channel.slack', 'channel.telegram']),
    );
    for (const id of shipping) {
      expect(channels).toMatch(new RegExp(`^## .+\\(\`${id}\`\\)$`, 'm'));
      expect(section(handoff, 'Adapters that passed')).toContain(`\`${id}\``);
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
