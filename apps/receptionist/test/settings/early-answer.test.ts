// PANT-3435: `speech.early_answer` lets a voice turn start the model before the pause is over. It is off until
// set, any surface may set it (it moves no knowledge and acts on nothing), and the stored value is what the
// runtime reads.
import { describe, expect, it } from 'vitest';
import { protectedBlockOf } from '../../src/settings/protected.js';
import { earlyAnswerOf } from '../../src/settings/schema.js';
import { settingsHome } from './helpers.js';

describe('PANT-3435 settings: speech.early_answer', () => {
  it('is off until set, is set and cleared by a script, and rejects anything but true or false', async () => {
    expect(earlyAnswerOf({})).toBe(false);
    expect(earlyAnswerOf({ speech: { early_answer: 'true' } })).toBe(false);
    expect(protectedBlockOf('speech.early_answer')).toBeUndefined();
    const h = await settingsHome();
    const show = async () => (await h.run(['settings', 'show', 'studio'])).out;
    expect(await show()).toMatch(/^speech\.early_answer\s+false$/m);

    const on = await h.run(['settings', 'set', 'studio', 'speech.early_answer', 'true']);
    expect(on.err).toBe('');
    expect(on.code).toBe(0);
    expect(await show()).toMatch(/^speech\.early_answer\s+true$/m);

    const bad = await h.run(['settings', 'set', 'studio', 'speech.early_answer', 'sometimes']);
    expect(bad.code).toBe(1);
    expect(bad.err).toMatch(/true or false/);
    expect(await show()).toMatch(/^speech\.early_answer\s+true$/m);

    expect((await h.run(['settings', 'set', 'studio', 'speech.early_answer', 'false'])).code).toBe(0);
    expect(await show()).toMatch(/^speech\.early_answer\s+false$/m);
  });
});
