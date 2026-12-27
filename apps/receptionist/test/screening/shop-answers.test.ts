// PANT-3628: a private customer of a shop is not asked for a company twice, or at all; nothing they only asked
// about becomes a fact about them; a word before the sentence is not a turn of its own.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { unfinishedClause } from '../../src/adapters/unfinished-clause.js';
import { createAskedTracker, createScreeningPolicy, DEFAULT_QUESTIONS } from '../../src/screening/index.js';
import { fixedRulesText, operatorBlockText } from '../../src/screening/rules-text.js';
import { defaultSettings } from '../../src/settings/presets.js';
import { migrate } from '../../src/store/migrate.js';
import { openStore } from '../../src/store/sqlite.js';
import { baseConfig } from './fixtures.js';

const MIGRATIONS = join(import.meta.dirname, '../../src/store/migrations/receptionist');
const config = () => ({ ...baseConfig(), questions: DEFAULT_QUESTIONS.map((q) => ({ ...q })) });

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('PANT-3628 answers that suit a shop', () => {
  it('the company question is optional, and the model is told who it is for', () => {
    expect(DEFAULT_QUESTIONS.map((q) => [q.id, q.required])).toEqual([
      ['name', true],
      ['company', false],
      ['reason', true],
    ]);
    expect(operatorBlockText(config())).toContain(
      'Which company are you calling from? (optional: ask it only when the caller speaks for a company, never when they call for themselves)',
    );
  });

  it('an optional question is asked once, and missing it stops nothing', () => {
    const tracker = createAskedTracker(config());
    tracker.noteSaid('Which company are you calling from?');
    const facts = { name: 'Riley Sample', reason: 'squealing brakes' };
    expect(tracker.shape('We open at nine. Which company are you with?', facts, 'Okay.')).toBe('We open at nine.');
    expect(tracker.nextRequiredQuestion(facts)).toBeUndefined();
    expect(tracker.turnNotice(facts, 'Okay.')).toBe('Asked already and optional, so do not ask again: company.');
  });

  it('the progress notice leaves the company out of what is still missing', () => {
    const policy = createScreeningPolicy(config());
    const notice = policy.progressNotice({ name: 'Riley Sample' });
    expect(notice).toContain('Still without an answer before this turn: reason. company is optional:');
    expect(policy.progressNotice({ name: 'a', reason: 'b' })).toContain('No question is left');
    expect(policy.progressNotice({ name: 'a', company: 'b' })).not.toContain('optional');
  });

  it('a required question is still asked twice', () => {
    const tracker = createAskedTracker(config());
    tracker.noteSaid('May I have your name?');
    expect(tracker.letGo({})).toEqual([]);
    tracker.noteSaid('What is your name?');
    expect(tracker.letGo({})).toEqual(['name']);
  });

  it('the rules keep a question from becoming a fact, and an answer from coming twice', () => {
    const text = fixedRulesText(false);
    expect(text).toContain('What they only asked about is not a fact about them');
    expect(text).toContain('Never tell the caller again what you already told them');
  });

  it('a word before the sentence waits for the sentence; an answer does not', () => {
    for (const text of ['Fine.', 'Well,', 'So', 'Um...', 'All right.']) expect(unfinishedClause(text)).toBe(true);
    for (const text of ['Yes.', 'No.', 'Okay.', 'Fine, call me back.']) expect(unfinishedClause(text)).toBe(false);
  });

  it('receptionists with the standard questions follow; a changed question stays', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cardea-company-'));
    dirs.push(dir);
    const required = DEFAULT_QUESTIONS.map((q) => ({ ...q, required: true }));
    const document = defaultSettings();
    const own = required.map((q) => (q.id === 'company' ? { ...q, ask: 'Which firm are you with?' } : q));
    for (const [name, questions, after] of [
      ['standard', required, false],
      ['own', own, true],
    ] as const) {
      const store = await openStore(join(dir, `${name}.db`));
      try {
        await migrate(store, MIGRATIONS);
        await store.run("delete from schema_migrations where version = '0070'");
        await store.run('insert into settings (singleton, document, updated_at) values (1, ?, ?)', [
          JSON.stringify({
            ...document,
            response_rules: { ...document.response_rules, screening: { version: 1, questions } },
          }),
          '2026-01-01T00:00:00.000Z',
        ]);
        expect((await migrate(store, MIGRATIONS)).applied).toEqual(['0070_company_question_optional.sql']);
        const row = await store.get<{ document: string }>('select document from settings');
        expect(JSON.parse(row?.document ?? '{}').response_rules.screening.questions[1].required).toBe(after);
      } finally {
        await store.close();
      }
    }
  });
});
