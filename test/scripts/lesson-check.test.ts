// scripts/lesson-check.mjs (s23-lesson-format, S23.9): the repository side of the shared lesson checker, layers 1,
// 2 and 4, on lesson files. It runs on the checker's source here (CARDEA_LESSON_CHECKER=src), so no build is needed.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { lessonFileText } from '../../apps/receptionist/src/share/lesson.js';
import { STYLE_NOTE } from '../../apps/receptionist/test/share/fixtures.js';

const script = fileURLToPath(new URL('../../scripts/lesson-check.mjs', import.meta.url));
// The files live in a scratch directory, so tsx is named by where the repository installed it.
const tsx = import.meta.resolve('tsx');
const scratch: string[] = [];
afterAll(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

function home(files: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), 'cardea-lessons-'));
  scratch.push(dir);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(dir, path, '..'), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  return dir;
}

function run(cwd: string, args: string[] = []) {
  const result = spawnSync(process.execPath, ['--import', tsx, script, ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, CARDEA_LESSON_CHECKER: 'src' },
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

const file = (text: string) =>
  lessonFileText({ format: 'cardea-lesson/1', share_id: '0123456789abcdef', lessons: [{ ...STYLE_NOTE, text }] });

describe('scripts/lesson-check.mjs', () => {
  it('passes clean lesson files under lessons/inbox', () => {
    const dir = home({ 'lessons/inbox/lesson-a.yaml': file('Say the next step, then wait.') });
    const result = run(dir);
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/lesson-check: 1 file\(s\) checked, none refused/);
  });

  it('prints each refusal as path, lesson, layer, field and rule, never the text, and exits 1', () => {
    const dir = home({
      'lessons/inbox/lesson-a.yaml': file('Ask whether Halvorsen called from 555'),
      'lessons/inbox/lesson-b.yaml': file('Say the next step, then wait.'),
    });
    const result = run(dir);
    expect(result.status).toBe(1);
    expect(result.stdout.split('\n').filter(Boolean)).toEqual([
      'lessons/inbox/lesson-a.yaml lesson 0 shape text digits',
      'lessons/inbox/lesson-a.yaml lesson 0 proper_noun text capitalized_word',
      'lesson-check: 2 file(s) checked, 1 refused',
    ]);
    expect(result.stdout + result.stderr).not.toMatch(/Halvorsen|555/);
  });

  it('checks the files it is given', () => {
    const dir = home({ 'filed/from-issue.yaml': file('Ask whether Halvorsen called') });
    const result = run(dir, ['filed/from-issue.yaml']);
    expect(result.status).toBe(1);
    expect(result.stdout).toMatch(/^filed\/from-issue\.yaml lesson 0 proper_noun text capitalized_word$/m);
  });

  it('refuses a file that is not a lesson file', () => {
    const dir = home({ 'lessons/inbox/notes.yaml': 'notes: the call with Halvorsen\n', 'lessons/inbox/x.yaml': '[' });
    const result = run(dir);
    expect(result.status).toBe(1);
    expect(result.stdout).toMatch(/^lessons\/inbox\/notes\.yaml - record file unrecognized_keys$/m);
    expect(result.stdout).toMatch(/^lessons\/inbox\/x\.yaml - record file yaml$/m);
    expect(result.stdout).not.toMatch(/Halvorsen/);
  });

  it('says so and exits 0 when there is nothing to check', () => {
    const result = run(home({}));
    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/lesson-check: no lesson files to check/);
  });
});
