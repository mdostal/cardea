// S23.38 (s23-setting-and-approval, PANT-3499): docs/improve-for-others.md says, in plain words, what kinds leave, what
// never leaves, that the GitHub account is visible, that Cardea sends nothing itself and that a filed lesson is public
// under the MIT licence; and the help of the setting is the same words the doc carries.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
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

// S23.45 (s23-export, PANT-3500): the doc says how a share leaves: the file and the prefilled link, opened by a person
// in their own browser; Cardea makes no network call and holds no GitHub credential, and the repository address has no
// default. Not proven against the real GitHub form yet.
describe('S23.45 exporting, in docs/improve-for-others.md', () => {
  it('says how a share leaves, that Cardea calls nothing and holds no credential, and that the address has no default', () => {
    expect(flat).toContain('## Exporting an approved share');
    expect(flat).toContain('cardea share export');
    expect(flat).toContain('cardea share repository');
    expect(flat).toContain('lesson-<share id>.yaml');
    expect(flat).toContain('Cardea makes no network call and holds no GitHub credential.');
    expect(flat).toContain('The repository address has no default');
    expect(flat).toContain('own browser');
    expect(flat).toContain('share-export-real-github');
  });
});

// S23.50 (s23-proof, PANT-3501): the walk is proven on a seeded test home with invented data and a fake judge model;
// the same walk on a real install, with a real judge model and a real filing, is in the ledger as not run.
describe('S23.50 docs/live-checks.yaml', () => {
  it('holds share-proof-real-install as not run', () => {
    const ledger = parse(readFileSync(new URL('../../../../docs/live-checks.yaml', import.meta.url), 'utf8')) as {
      checks: { id: string; tickets: string[]; status: string; where: string; date: unknown; evidence: unknown }[];
    };
    const check = ledger.checks.find((c) => c.id === 'share-proof-real-install');
    expect(check).toMatchObject({ status: 'not_run', date: null, evidence: null });
    expect(check?.tickets).toContain('PANT-3501');
    expect(check?.where).toContain('share-proof.test.ts');
  });
});
