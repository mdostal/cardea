// J3.126: the handoff of the meetings epic says what was promised, with the evidence for each sentence of
// the epic's `done_when`, and what was never tried with a real service; and the four documents of the
// epic lead somewhere wherever they point.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const read = (file: string) => readFileSync(join(ROOT, file), 'utf8');
const DOCUMENTS = ['docs/meetings.md', 'docs/calendar.md', 'docs/first-meeting.md', 'docs/handoff-epic-3.md'];

const withoutCode = (text: string) => text.replace(/```[\s\S]*?```/g, '');
/** The anchor a heading gets, as the repository's host makes it. */
const anchorOf = (heading: string) =>
  heading
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N} _-]/gu, '')
    .replace(/ /g, '-');
const anchorsOf = (file: string) =>
  withoutCode(read(file))
    .split('\n')
    .flatMap((line) => /^#{1,6} (.+)$/.exec(line)?.[1] ?? [])
    .map(anchorOf);

const section = (text: string, heading: string): string =>
  text.split(/^## /m).find((part) => part.startsWith(`${heading}\n`)) ?? '';
const rowsOf = (text: string) =>
  text
    .split('\n')
    .filter((line) => line.startsWith('| '))
    .slice(1)
    .map((line) => line.split('|').map((cell) => cell.trim()));

describe('the documents of the meetings epic (J3.126)', () => {
  it('handoff says what was and was not proven', () => {
    const handoff = read('docs/handoff-epic-3.md');
    const epic = parse(read('.pHive/epics/cardea-s2-meetings/epic.yaml')) as { done_when: string; deferred: string[] };
    const promises = epic.done_when.trim().split(/(?<=\.)\s+(?=[A-Z])/);
    expect(promises.length).toBeGreaterThan(5);

    const rows = rowsOf(section(handoff, 'What was promised, and the evidence'));
    const evidence = new Map(rows.map(([, promise = '', proof = '']) => [promise, proof]));
    expect([...evidence.keys()]).toEqual(promises);
    for (const [promise, proof] of evidence) expect(proof.length, promise).toBeGreaterThan(20);
    const files = [...handoff.matchAll(/`((?:receptionist|operator-ui)\/[^`]+)`/g)].map(([, file]) => file as string);
    expect(files.length).toBeGreaterThan(15);
    expect(files.filter((file) => !existsSync(join(ROOT, 'apps', file)))).toEqual([]);

    // Each way in and each calendar is named among what nobody has tried for real.
    const live = section(handoff, 'Not verified against a live platform');
    const parts = rowsOf(live).map(([, part = '']) => part);
    for (const part of ['Dial-in', 'Browser bot', 'Hosted bot', 'Calendar feed', 'CalDAV', 'Google']) {
      expect(parts).toContain(part);
    }
    const deferred = section(handoff, 'Deferred')
      .split('\n')
      .filter((line) => line.startsWith('- '));
    expect(deferred).toHaveLength(epic.deferred.length);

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
