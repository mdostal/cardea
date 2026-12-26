// S23.40 (s23-export, PANT-3500): the prefilled link to the public repository's `lesson` issue form. Decoding it gives
// the exact approved bytes; a link too long falls back to links of fewer lessons with the same share id; with no
// repository address the file is still written and no link is made. Invented lessons and addresses only; no network.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ISSUE_LINK_MAX, issueLinks } from '../../src/share/export.js';
import { LESSON_FORMAT, type Lesson, lessonFileText, parseLessonFileText } from '../../src/share/lesson.js';
import { CLEAN, STYLE_NOTE } from './fixtures.js';
import { personAtTerminal, seedShare, shareHome } from './share-support.js';

const REPO = 'example-org/lessons';
const ID = '00000000000000f1';
const BODY = lessonFileText({ format: LESSON_FORMAT, share_id: ID, lessons: [...CLEAN] });

/** The repository, form, label, title and file a link opens. */
function opened(link: string) {
  const url = new URL(link);
  return {
    at: `${url.origin}${url.pathname}`,
    template: url.searchParams.get('template'),
    labels: url.searchParams.get('labels'),
    title: url.searchParams.get('title'),
    lesson: url.searchParams.get('lesson') as string,
  };
}

const lessonsOf = (links: readonly string[]) =>
  links.map((link) => {
    const parsed = parseLessonFileText(opened(link).lesson);
    if (!parsed.ok) throw new Error('a part is not a lesson file');
    return parsed.file;
  });

describe('S23.40 the issue link', () => {
  it('opens the lesson issue form of the repository with the label and the exact bytes', () => {
    const links = issueLinks(REPO, BODY);
    expect(links).toHaveLength(1);
    const link = opened(links[0] as string);
    expect(link).toEqual({
      at: `https://github.com/${REPO}/issues/new`,
      template: 'lesson.yml',
      labels: 'lesson',
      title: `Lesson ${ID}`,
      lesson: BODY,
    });
    expect((links[0] as string).length).toBeLessThanOrEqual(ISSUE_LINK_MAX);
    expect(ISSUE_LINK_MAX).toBe(8000);
  });

  it('a link over the limit falls back to links of at most 2 lessons, then 1, with the same share id', () => {
    const whole = issueLinks(REPO, BODY)[0] as string;
    const pairs = issueLinks(REPO, BODY, whole.length - 1);
    expect(pairs).toHaveLength(3);
    const files = lessonsOf(pairs);
    expect(files.map((f) => f.lessons.length)).toEqual([2, 2, 1]);
    expect(files.every((f) => f.share_id === ID)).toBe(true);
    expect(files.flatMap((f) => f.lessons)).toEqual(CLEAN);
    expect(pairs.map((l) => opened(l).title)).toEqual([1, 2, 3].map((n) => `Lesson ${ID} (part ${n} of 3)`));

    const ones = issueLinks(REPO, BODY, Math.max(...pairs.map((l) => l.length)) - 1);
    expect(ones).toHaveLength(5);
    expect(lessonsOf(ones).map((f) => f.lessons as Lesson[])).toEqual(CLEAN.map((l) => [l]));
  });

  it('share.export gives the link whose file is the approved bytes, and none without an address', async () => {
    const s = await shareHome();
    await s.switchOn();
    const bare = '00000000000000f2';
    await seedShare(s.h.home, bare, [STYLE_NOTE], true);
    const none = await s.cli(['share', 'export', bare]);
    expect(none.err).toBe('');
    expect(none.json.links).toEqual([]);
    expect(none.json.next).toContain('cardea share repository');
    expect(readFileSync(none.json.path, 'utf8')).toBe(none.json.file);

    expect((await s.h.run(['share', 'repository', REPO], personAtTerminal().opts)).err).toBe('');
    const id = '00000000000000f3';
    await seedShare(s.h.home, id, CLEAN, true);
    const res = await s.api('share.export', { id });
    expect(res.status).toBe(200);
    expect(res.body.data.links).toHaveLength(1);
    expect(opened(res.body.data.links[0]).lesson).toBe(readFileSync(res.body.data.path, 'utf8'));
    expect(res.body.data.next).toContain('your own browser');
    await s.close();
  });
});
