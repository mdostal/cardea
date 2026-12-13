// `cardea talk <slug>` after the wizard (s1-wizard-e2e): the typed conversation runs on the
// receptionist as it is stored. No `--config` file and no environment variable: the screening rules,
// the forward target, the model and the recording choice all come from the settings the wizard
// stored, and the finished conversation is kept in the receptionist's own file like a call.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { fixtureDecisions } from '../adapters/phone/helpers.js';
import {
  type FakeInstall,
  FORWARD_LABEL,
  FORWARD_NUMBER,
  fakeInstall,
  MODEL_KEY,
  SLUG,
} from '../support/fake-providers.js';
import { conversationFixture } from '../support/scripted-conversation.js';

let install: FakeInstall | undefined;
afterEach(async () => {
  await install?.close();
  install = undefined;
});

/** The answers of a receptionist reached in the terminal only: a model, screening, a forward target. */
const TERMINAL_ONLY = {
  'reach.phone': false,
  'numbers.twilio.ACCOUNT_SID_FILE': undefined,
  'numbers.twilio.AUTH_TOKEN_FILE': undefined,
  'numbers.twilio.number_choice': undefined,
  'numbers.twilio.country': undefined,
  'numbers.twilio.area_code': undefined,
  'channel.phone-twilio.same_account_as_number': undefined,
  'phone.buy': undefined,
  'public_address.provider': undefined,
};

describe('cardea talk on the stored receptionist', () => {
  it('talk reads the model, the rules and the recording choice from what the wizard stored', async () => {
    install = fakeInstall();
    const h = install;
    const init = await h.run(['init', '--answers', h.answersFile(TERMINAL_ONLY), '--json']);
    expect(init.err).toBe('');
    // No phone path was asked for: nothing about a phone in the result, nothing asked of a carrier.
    expect(JSON.parse(init.out)).not.toHaveProperty('phone');
    expect(h.twilio.requests).toEqual([]);

    // A fit caller, typed: the model the settings name answers (the scripted one stands behind it).
    const decisions = (await fixtureDecisions('fit-forward.convo.yaml')).map((decision) =>
      decision.action?.type === 'forward'
        ? { ...decision, action: { ...decision.action, targetId: 'operator' } }
        : decision,
    );
    h.script(decisions);
    const script = JSON.parse(
      readFileSync(conversationFixture('fit-forward.convo.yaml'), 'utf8').replace(/,(\s*[}\]])/g, '$1'),
    ) as { model: unknown; expect?: unknown };
    const scriptFile = join(h.scratch, 'fit.convo.yaml');
    writeFileSync(scriptFile, JSON.stringify({ ...script, model: decisions }));
    const talk = await h.run(['talk', SLUG, '--script', scriptFile]);
    expect(talk.err).toBe('');
    expect(talk.exitCode).toBe(0);
    // The forward is simulated in the terminal and names the stored target's label, never its number.
    expect(talk.out).toContain(`would forward to ${FORWARD_LABEL}`);
    expect(talk.out).not.toContain(FORWARD_NUMBER);
    expect(talk.out).not.toContain(MODEL_KEY);

    // The conversation was stored like a call, with the stored recording choice applied: a typed
    // conversation has no audio, so it is kept as a transcript.
    const calls = JSON.parse((await h.run(['calls', 'list', SLUG, '--json'])).out).calls as {
      channel_id: string;
      outcome: { kind: string; targetId?: string; mode?: string };
      recording_state: string;
      recording_mode: string | null;
    }[];
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      channel_id: 'channel.console',
      outcome: { kind: 'forwarded', targetId: 'operator', mode: 'simulated' },
      recording_state: 'on',
      recording_mode: 'transcript_only',
    });

    // A receptionist that does not exist is refused with the fix, and `start` says no one answers a phone.
    const missing = await h.run(['talk', 'nobody']);
    expect(missing.exitCode).toBe(1);
    expect(missing.err).toContain('cardea receptionist list');
    const start = await h.run(['start']);
    expect(start.out).toContain('Not connected to any channel yet');
  });

  it('a typed conversation is kept as a transcript whatever the audio choice', async () => {
    install = fakeInstall();
    const h = install;
    const answers = h.answersFile({ ...TERMINAL_ONLY, 'recording.audio_default': false });
    expect((await h.run(['init', '--answers', answers])).err).toBe('');
    h.script(await fixtureDecisions('no-fit-message.convo.yaml'));
    const talk = await h.run(['talk', SLUG, '--script', conversationFixture('no-fit-message.convo.yaml')]);
    expect(talk.err).toBe('');
    expect(talk.out).toContain('message taken (no fit)');
    const calls = JSON.parse((await h.run(['calls', 'list', SLUG, '--json'])).out).calls as {
      recording_state: string;
      recording_mode: string | null;
    }[];
    // The audio choice is about call audio; the terminal has none, so the transcript is what is kept.
    expect(calls).toEqual([expect.objectContaining({ recording_state: 'on', recording_mode: 'transcript_only' })]);
    // The message itself is still taken and listed.
    const messages = JSON.parse((await h.run(['messages', 'list', SLUG, '--json'])).out).messages as unknown[];
    expect(messages).toHaveLength(1);
  });
});
