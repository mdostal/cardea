// PANT-3488 (S21, plan 9.2): on the 23 December call "Restarted." got no reply. Two places could drop it: the
// meeting's fragment rule, which counted only a question as something asked, and the Deepgram listener, which
// sent a phrase only on `speech_final`. A guided call moves on "done", so after a request both must let it through.
// Scripted model, fake clock, a fake Deepgram on loopback. No network beyond 127.0.0.1, example names only.
import type { AddressInfo } from 'node:net';
import { Secret } from '@cardea/conversation';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocketServer } from 'ws';
import { createDeepgramListener } from '../../src/adapters/stt/deepgram-listener.js';
import { asksToDo } from '../../src/meetings/behaviour/addressed.js';
import { createMeetingBehaviour, REQUEST_WAIT_MS } from '../../src/meetings/behaviour/behaviour.js';
import { isFragment, saysDone } from '../../src/meetings/behaviour/turns.js';
import { startTextSession } from '../../src/meetings/text-session.js';
import { createScriptedConversation, scriptedModel } from '../support/scripted-conversation.js';
import { scriptedTextMedia } from '../support/scripted-joiner.js';
import { meetingClock, settle } from './rig.js';

const NAME = 'Example Desk';
const REQUEST = 'Restart Cardea and tell me when it is back.';

/** A meeting with one guest; the model says `lines` in order. */
async function meeting(lines: readonly string[], listen: 'conversation' | 'addressed' = 'conversation') {
  const clock = meetingClock();
  const media = scriptedTextMedia();
  const behaviour = createMeetingBehaviour({ clock, names: { receptionistName: NAME, answersFor: 'Studio' }, listen });
  const scripted = createScriptedConversation(scriptedModel(lines), 'done-words');
  const contact = { contactId: 'meeting:test-contact', assurance: 'claimed' as const };
  const conversation = await behaviour
    .wrap({ begin: async () => ({ ...scripted, openingLine: 'This is the AI desk.' }) })
    .begin({ channelSessionRef: 'fixture', contact });
  const session = startTextSession({
    media,
    conversation,
    contact,
    timers: clock,
    mayInterrupt: behaviour.mayInterrupt,
  });
  await session.announced;
  const say = async (text: string): Promise<string[]> => {
    const before = media.spoken.length;
    media.hear(text, 'Guest');
    await settle();
    return media.spoken.slice(before);
  };
  return { clock, say, end: () => session.end({ by: 'caller_hung_up' }) };
}

describe('done words after a request (S21.04-S21.05)', () => {
  it('S21.04: "Restarted." after "Restart Cardea and tell me when it is back" gets a reply', async () => {
    const m = await meeting([REQUEST, 'Welcome back. Next, open the settings page.']);
    expect(await m.say('Can you walk me through the setup?')).toEqual([REQUEST]);
    // A restart takes a while: longer than the window for an answer to a question.
    m.clock.elapse(60_000);
    expect(await m.say('Restarted.')).toEqual(['Welcome back. Next, open the settings page.']);
    await m.end();
  });

  it('S21.04: in a meeting where it answers only when spoken to, a done word still answers its request', async () => {
    const m = await meeting([REQUEST, 'Welcome back.'], 'addressed');
    expect(await m.say(`${NAME}, can you walk me through the setup?`)).toEqual([REQUEST]);
    m.clock.elapse(60_000);
    expect(await m.say('Done.')).toEqual(['Welcome back.']);
    await m.end();
  });

  it('S21.05: with no open request, "Uh." gets no reply', async () => {
    const m = await meeting(['The proofs are ready.', 'Noted.']);
    expect(await m.say('Can you tell me about the proofs?')).toEqual(['The proofs are ready.']);
    expect(await m.say('Uh.')).toEqual([]);
    await m.end();
  });

  it('a filler stays a fragment even after a request, and the request closes after a while', async () => {
    const m = await meeting([REQUEST, 'Welcome back.']);
    expect(await m.say('Can you walk me through the setup?')).toEqual([REQUEST]);
    expect(await m.say('Uh.')).toEqual([]);
    m.clock.elapse(REQUEST_WAIT_MS + 60_000);
    expect(await m.say('Okay.')).toEqual([]);
    await m.end();
  });

  it('the closed list: done words answer a request, not a statement; fillers never do', () => {
    const fragment = (text: string, asked?: string) => isFragment(text, { receptionistName: NAME, asked });
    for (const said of [
      'Done.',
      'OK.',
      'Okay.',
      'Restarted.',
      'Finished.',
      "It's on.",
      'Yes.',
      'Next.',
      'Okay, done.',
    ]) {
      expect(saysDone(said), said).toBe(true);
      expect(fragment(said, REQUEST), said).toBe(false);
    }
    for (const said of ['Uh.', 'Mm.', 'Hmm, mm.']) {
      expect(saysDone(said), said).toBe(false);
      expect(fragment(said, REQUEST), said).toBe(true);
    }
    expect(saysDone('Done with the proofs.')).toBe(false);

    for (const said of [
      REQUEST,
      'Open the settings page and let me know once it loads.',
      'Now click Save.',
      'Say done when you see it.',
    ]) {
      expect(asksToDo(said), said).toBe(true);
    }
    for (const said of [
      'The proofs are ready.',
      'I will pass that on.',
      'Could you open it?',
      'This is the AI desk.',
    ]) {
      expect(asksToDo(said), said).toBe(false);
    }
  });
});

/** A fake Deepgram that answers the first audio with the given messages, in order. */
async function fakeDeepgram(messages: readonly object[]) {
  const server = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await new Promise((resolve) => server.once('listening', resolve));
  server.on('connection', (socket) => {
    socket.once('message', () => {
      for (const message of messages) socket.send(JSON.stringify(message));
    });
  });
  const { port } = server.address() as AddressInfo;
  return {
    url: `ws://127.0.0.1:${port}/v1/listen`,
    close: () =>
      new Promise<void>((resolve) => {
        for (const client of server.clients) client.terminate();
        server.close(() => resolve());
      }),
  };
}

const result = (transcript: string, isFinal: boolean, speechFinal: boolean) => ({
  type: 'Results',
  is_final: isFinal,
  speech_final: speechFinal,
  channel: { alternatives: [{ transcript }] },
});
const UTTERANCE_END = { type: 'UtteranceEnd', channel: [0, 1], last_word_end: 0.6 };

const servers: { close(): Promise<void> }[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) await server.close();
});

/** Streams one chunk of audio; the phrases heard until the last message was handled. */
async function hear(messages: readonly object[]) {
  const server = await fakeDeepgram(messages);
  servers.push(server);
  const phrases: { text: string; final: boolean }[] = [];
  const errors: unknown[] = [];
  const stream = createDeepgramListener({ apiKey: Secret.of('dg-test-key-1234567890'), url: server.url }).listen({
    encoding: 'mulaw',
    sampleRate: 8000,
    signal: new AbortController().signal,
    onPhrase: (phrase) => phrases.push(phrase),
    onError: (error) => errors.push(error),
  });
  stream.audio(new Uint8Array(160).fill(0xff));
  for (let i = 0; i < 200 && phrases.filter((p) => p.final).length === 0; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  // Anything sent after the first final phrase has arrived too.
  await new Promise((resolve) => setTimeout(resolve, 50));
  stream.close();
  return { finals: phrases.filter((p) => p.final).map((p) => p.text), errors };
}

describe('Deepgram sends a lone word on UtteranceEnd (S21.06)', () => {
  it('S21.06: "Done." with is_final and UtteranceEnd but no speech_final is delivered once', async () => {
    const { finals, errors } = await hear([result('Done.', true, false), UTTERANCE_END, UTTERANCE_END]);
    expect(errors).toEqual([]);
    expect(finals).toEqual(['Done.']);
  });

  it('a phrase sent on speech_final is not sent again on the UtteranceEnd after it', async () => {
    const { finals } = await hear([result('Restarted.', true, true), UTTERANCE_END]);
    expect(finals).toEqual(['Restarted.']);
  });
});
