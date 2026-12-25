// S23.38 (s23-setting-and-approval, PANT-3499): docs/improve-for-others.md says, in plain words, what kinds leave, what
// never leaves, that the GitHub account is visible, that Cardea sends nothing itself and that a filed lesson is public
// under the MIT licence; and the help of the setting is the same words the doc carries.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SHARE_HELP, SHARE_NOTICE } from '../../src/operations/ops/share.js';
import { LESSON_KINDS } from '../../src/share/lesson.js';

const doc = readFileSync(new URL('../../../../docs/improve-for-others.md', import.meta.url), 'utf8');
const flat = doc.replace(/\s+/g, ' ');

describe('S23.38 docs/improve-for-others.md', () => {
  it('names every kind that can leave', () => {
    expect(flat).toContain('Four kinds of general lesson only');
    for (const kind of LESSON_KINDS) expect(doc).toContain(`\`${kind}\``);
  });

  it('says what never leaves, that Cardea sends nothing, that the account shows and the MIT licence', () => {
    expect(flat).toContain('## What never leaves');
    for (const never of ['a transcript', 'a name', 'a phone number', 'an email address', 'persona text', 'a key'])
      expect(flat).toContain(never);
    expect(flat).toContain('Cardea sends nothing itself.');
    expect(flat).toContain('Your GitHub account is visible on what you file');
    expect(flat).toContain('a filed lesson is public under the MIT licence');
  });

  it('carries the help of the setting and the line above every share word for word', () => {
    for (const line of SHARE_HELP) expect(flat).toContain(line);
    expect(flat).toContain(SHARE_NOTICE);
  });

  it('says one share per approval and that the audit holds no text', () => {
    expect(flat).toContain('there is no approve-all');
    expect(flat).toContain('The audit holds no lesson text.');
    expect(flat).toContain('share-approve-real-install');
  });
});
