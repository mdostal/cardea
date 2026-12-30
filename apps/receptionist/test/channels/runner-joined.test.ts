// C4.19 with C4.9 to C4.14: a connected channel whose `create` returns `runTextChannel(parts, context)`
// holds a conversation in the running service. The audience and the limits are the stored settings,
// read again while it runs; the contact is derived with the receptionist's own salt; the conversation
// may pause for longer than a phone call could; stopping the service records it.
import { Secret, type TurnDecision } from '@cardea/conversation';
import { afterEach, describe, expect, it } from 'vitest';
import { TEXT_CONVERSATION_LIMITS, TEXT_LIMIT_MAXIMUMS, TEXT_LINES } from '../../src/channels/text/index.js';
import { scriptedTextChannel } from '../../src/channels/text/scripted.js';
import { readReceptionistFile } from '../../src/store/receptionist-store.js';
import type { Slug } from '../../src/store/slug.js';
import { type FakeInstall, fakeInstall, SLUG } from '../support/fake-providers.js';
import { CHAT, TYPED_TOKEN } from './harness.js';
import { newProbe, textChannel } from './support.js';

const says = (text: string): TurnDecision => ({ say: text, action: null });

let install: FakeInstall | undefined;
afterEach(async () => {
  await install?.close();
  install = undefined;
});

describe('connected channels run on the text session runner', () => {
  it('a message is answered under the stored audience and limits, and recorded', async () => {
    const { parts, platform } = scriptedTextChannel();
    install = fakeInstall({ adapters: [textChannel(CHAT, newProbe(), { parts })] });
    const h = install;
    expect((await h.run(['init', '--answers', h.answersFile()])).err).toBe('');
    const person = {
      confirm: true,
      isTerminal: true,
      ask: async () => 'yes',
      askSecret: async () => Secret.of(TYPED_TOKEN),
    };
    expect((await h.run(['channels', 'connect', SLUG, CHAT], person)).err).toBe('');
    h.script([says('Thank you. What is it about?'), says('Understood.')]);
    expect((await h.run(['start'])).err).toBe('');
    const post = (text: string, from = 'U-guest') => platform.post({ thread: `D-${from}`, from, text });
    const said = () => platform.delivered.map((d) => d.text);

    await post('Hello, is this the studio?');
    await expect.poll(said).toEqual([TEXT_LINES.operatorOnly]);

    // Widened from another process: the running service reads it again within its poll.
    expect((await h.run(['channels', 'audience', SLUG, CHAT, 'guests'], person)).err).toBe('');
    expect((await h.run(['settings', 'set', SLUG, 'text.sessions_per_contact_day', '1'], person)).err).toBe('');
    await expect.poll(() => h.started[0]?.channels()[0]?.channels[0]?.audience, { timeout: 8_000 }).toBe('guests');
    await post('Hello again, I have a project.', 'U-second');
    await expect.poll(said, { timeout: 8_000 }).toContain('Thank you. What is it about?');

    // On the durable record too, though this channel keeps nothing of its own in the file (s46-gate).
    const rows = await readReceptionistFile(h.home, SLUG as Slug, (db) =>
      db.all<{ direction: string }>('select direction from message_record order by seq'),
    );
    expect(rows.map((row) => row.direction)).toEqual(['heard', 'left', 'heard', 'left']);

    await h.started[0]?.close();
    const calls = await h.run(['calls', 'list', SLUG, '--json']);
    expect(calls.out).toContain(CHAT);
    expect(calls.out).not.toContain('U-second');
  });

  it('a pause a text channel allows never ends the conversation on an engine limit', () => {
    const idle = TEXT_LIMIT_MAXIMUMS.idleMinutes * 60_000;
    expect(TEXT_CONVERSATION_LIMITS.maxSilenceMs).toBeGreaterThan(idle);
    expect(TEXT_CONVERSATION_LIMITS.maxDurationMs).toBeGreaterThan(idle);
    expect(Object.values(TEXT_CONVERSATION_LIMITS).every(Number.isFinite)).toBe(true);
  });
});
