// S1.125: with the S1 steps added, a scripted run (an answers file or `--yes`) is still held to the
// foundation rules. It cannot let the receptionist respond on its own, it cannot skip the recording
// choice, and it cannot carry a protected value inline. Each refusal names the field and creates
// nothing: no home, no receptionist, no carrier request.
import { existsSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { type FakeInstall, fakeInstall, MODEL_KEY } from '../support/fake-providers.js';

let install: FakeInstall | undefined;
afterEach(async () => {
  await install?.close();
  install = undefined;
});

describe('the foundation rules with the S1 steps (S1.125)', () => {
  it('scripted runs keep the foundation guarantees', async () => {
    install = fakeInstall();
    const h = install;
    const refused = async (argv: string[], pattern: RegExp) => {
      const run = await h.run(argv);
      expect(run.exitCode).toBe(1);
      expect(run.out).toBe('');
      expect(run.err).toMatch(pattern);
      expect(run.err).not.toContain(MODEL_KEY);
      expect(existsSync(h.home)).toBe(false);
      expect(h.twilio.requests).toEqual([]);
    };

    // Responding on its own is never a question of setup, under either of its names.
    await refused(
      ['init', '--answers', h.answersFile({ 'response_rules.may_respond': true })],
      /response_rules\.may_respond cannot be set during setup/,
    );
    await refused(
      ['init', '--answers', h.answersFile({ may_respond: true })],
      /may_respond (cannot be set during setup|is not a question of this setup)/,
    );
    await refused(['init', '--answers', h.answersFile({ level: 'responding' })], /level is not a question/);

    // The recording choice has no silent default.
    await refused(
      ['init', '--answers', h.answersFile({ 'recording.audio_default': undefined })],
      /recording\.audio_default has no answer/,
    );
    await refused(
      ['init', '--yes', '--receptionist', 'studio', '--brand', 'Example Studio', '--blurb', 'Design consulting.'],
      /recording\.audio_default has no answer/,
    );

    // A protected value written in the file is refused, for the model and for the carrier.
    await refused(
      ['init', '--answers', h.answersFile({ 'llm.openai.API_KEY_FILE': undefined, 'llm.openai.API_KEY': MODEL_KEY })],
      /llm\.openai\.API_KEY is a protected value.*never given inline/s,
    );
    await refused(
      [
        'init',
        '--answers',
        h.answersFile({ 'numbers.twilio.AUTH_TOKEN_FILE': undefined, 'numbers.twilio.AUTH_TOKEN': 'inline-token' }),
      ],
      /numbers\.twilio\.AUTH_TOKEN is a protected value/,
    );

    // A script buys nothing unless it names the number or asks for the first match.
    await refused(
      ['init', '--answers', h.answersFile({ 'phone.buy': undefined })],
      /phone\.number must name the number to buy, or phone\.buy must be first_match/,
    );
    // A forward number that is not one is refused by its own step.
    await refused(['init', '--answers', h.answersFile({ 'forward.number': 'call me' })], /forward\.number/);
    // An answers file that is not flat, or names a key file that is not there, is refused as a whole.
    await refused(['init', '--answers', `${h.scratch}/missing.yaml`], /cannot be read/);
    await refused(
      ['init', '--answers', h.answersFile({ 'llm.openai.API_KEY_FILE': `${h.scratch}/no-such.key` })],
      /llm\.openai\.API_KEY_FILE names a file that cannot be read/,
    );

    // The same file, unchanged, is accepted: the refusals above were about the one changed answer.
    const ok = await h.run(['init', '--answers', h.answersFile()]);
    expect(ok.err).toBe('');
    expect(ok.exitCode).toBe(0);
    const shown = await h.run(['settings', 'show', 'studio']);
    expect(shown.out).toMatch(/response_rules\.may_respond\s+false/);
  });
});
