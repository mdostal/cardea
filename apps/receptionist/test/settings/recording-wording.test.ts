// PANT-4294: how callers are told is a setting a person approves. One set up before keeps the long sentence, a new one
// starts short, the audit names the kind and never the sentence, and settings.recording shows the exact words.
import { describe, expect, it } from 'vitest';
import { writeAssistant, writeGreetings, writePairing } from '../../src/assistants/store.js';
import { readRecordingWords } from '../../src/core/recording-words.js';
import { createOperationContext } from '../../src/operations/context.js';
import { operations } from '../../src/operations/index.js';
import type { ApprovalCheck, OperationServices } from '../../src/operations/types.js';
import { RECORDING_ANNOUNCEMENT, SHORT_ANNOUNCEMENT, saysRecorded } from '../../src/recording/wording.js';
import { baseInput } from '../screening/fixtures.js';
import { plainAnswers, setupHome } from '../wizard/setup-support.js';
import { type SettingsHome, settingsHome } from './helpers.js';

const OWN = 'You should know that this call is recorded.';
const confirm = async () => true;
const set = (h: SettingsHome, value: string) =>
  h.run(['settings', 'set', 'studio', 'recording.wording', value], { confirm });

type Words = Awaited<ReturnType<typeof readRecordingWords>>;
const words = (h: SettingsHome, wording?: string) =>
  operations.invoke(
    createOperationContext({
      home: h.home,
      via: 'api',
      services: { recordingWords: readRecordingWords } as unknown as OperationServices,
    }),
    'settings.recording',
    { slug: 'studio', ...(wording === undefined ? {} : { wording }) },
  ) as Promise<Words>;

describe('recording.wording', () => {
  it('is set by a person and audited by its kind only', async () => {
    const h = await settingsHome();
    const refused = await h.run(['settings', 'set', 'studio', 'recording.wording', 'short', '--yes']);
    expect(refused.code).toBe(1);
    for (const value of ['short', OWN, 'long']) expect((await set(h, value)).err).toBe('');
    const rows = (await h.audit('studio')).filter((row) => row.setting_key === 'recording.wording');
    expect(rows.map((row) => [row.from_value, row.to_value])).toEqual([
      ['long', 'short'],
      ['short', 'own'],
      ['own', 'long'],
    ]);
    expect(JSON.stringify(rows)).not.toContain('You should know');
  });

  it('refuses a sentence that denies it, and changes nothing', async () => {
    const h = await settingsHome();
    const refused = await set(h, 'This call is not recorded.');
    expect(refused.code).toBe(1);
    expect(refused.err).toContain('recording.wording');
    expect((await words(h)).wording).toBe('long');
  });

  it('shows the person who approves it the exact sentence', async () => {
    const h = await settingsHome();
    const op = operations.get('settings.set');
    const input = { slug: 'studio', key: 'recording.wording', value: OWN } as never;
    const check = { home: h.home, services: {} } as unknown as ApprovalCheck;
    const summary = await op?.approvalSummary?.(input, check);
    const details = await op?.approvalDetails?.(input, check);
    expect(JSON.stringify([summary, details])).toContain(OWN);
  });

  it('a new receptionist starts with the short words', async () => {
    const h = setupHome();
    const { slug: _slug, ...answers } = plainAnswers('studio');
    const made = await h.services.initInstance(h.home, {
      answers: { slug: 'studio', ...answers },
      by: { actor: 'operator', via: 'cli' },
    } as never);
    expect(made).toMatchObject({ ok: true });
    expect((await h.settings('studio')).recording).toMatchObject({ wording: 'short' });
  });
});

describe('settings.recording', () => {
  it('shows the stored wording or one that is tried, and stores nothing', async () => {
    const h = await settingsHome();
    // Not set up far enough to have a greeting: the words alone.
    expect(await words(h)).toMatchObject({ greetings: 0, first_words: [RECORDING_ANNOUNCEMENT] });
    await h.storeRuleBlock('studio', 'screening', { version: 1, ...baseInput() });
    const stored = await words(h);
    expect(stored).toMatchObject({ wording: 'long', greetings: 1, later: RECORDING_ANNOUNCEMENT, long_added: false });
    expect(stored.first_words[0]?.startsWith(RECORDING_ANNOUNCEMENT)).toBe(true);
    const short = await words(h, 'short');
    expect(short).toMatchObject({ wording: 'short', later: SHORT_ANNOUNCEMENT });
    expect(short.first_words[0]).not.toContain(RECORDING_ANNOUNCEMENT);
    const other = await words(h, 'Dieser Anruf wird aufgezeichnet.');
    expect(other).toMatchObject({ wording: 'own', long_added: true });
    expect(other.first_words[0]).toContain(`${RECORDING_ANNOUNCEMENT} Dieser Anruf`);
    await expect(words(h, 'This call is not recorded.')).rejects.toThrow(/cannot be the wording/);
    expect((await words(h)).wording).toBe('long');
  });

  it('covers every one of the greetings an assistant takes in turn', async () => {
    const h = await settingsHome();
    await writeAssistant(h.home, { slug: 'ada', name: 'Ada', personality: {}, character: null });
    await writePairing(h.home, { role: 'studio', defaultAssistant: 'ada', allowed: [], audience: 'outside' } as never);
    await h.storeRuleBlock('studio', 'screening', { version: 1, ...baseInput() });
    await writeGreetings(h.home, 'ada', {
      lines: [
        { kind: 'hello', text: 'Hi, this is {name} at {answers_for}.', on: true, use: 'phone' },
        { kind: 'hello', text: 'Hey, {name} here.', on: true, use: 'phone' },
        { kind: 'asks_who', text: 'Who am I speaking with?', on: true, use: 'phone' },
      ],
      off: [],
    });
    const shown = await words(h, 'short');
    expect(shown.greetings).toBeGreaterThan(1);
    expect(shown.first_words.length).toBeGreaterThan(1);
    for (const line of shown.first_words) {
      expect(line).toMatch(/, on a recorded line\./);
      expect(saysRecorded(line)).toBe(true);
    }
  });
});
