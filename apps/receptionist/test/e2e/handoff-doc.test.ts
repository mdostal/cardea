// The three documents of the meetings lead somewhere wherever they point. What was never tried with a real
// service is in docs/live-checks.yaml.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const read = (file: string) => readFileSync(join(ROOT, file), 'utf8');
const DOCUMENTS = ['docs/meetings.md', 'docs/calendar.md', 'docs/first-meeting.md'];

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

describe('the documents of the meetings epic (J3.126)', () => {
  it('lead somewhere wherever they point', () => {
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
