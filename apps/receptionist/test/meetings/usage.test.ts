// PANT-2889: a meeting's usage is counted like a call's, under the adapters that did the work: the
// joiner carried and heard the meeting, and spoke unless the receptionist's TTS voice did.
import { describe, expect, it } from 'vitest';
import type { LiveConversation } from '../../src/contracts/index.js';
import { type ConversationEvent, createEventBus, withEvents } from '../../src/events/index.js';
import { buildJoinerKinds, meetingSpeech } from '../../src/meetings/joiners.js';
import { fakeClock, partyTurn, runTurn, SCOPE_ID } from '../support/record-events.js';
import { createStubHost } from '../support/stub-host.js';

const voice = async () => 'tts.elevenlabs';
const noVoice = async () => undefined;

describe('who hears and speaks in a meeting', () => {
  it('the hosted bot hears, the receptionist voice speaks', async () => {
    expect(await meetingSpeech('channel.meet-hosted', 'hosted', 'zoom', voice)).toEqual({
      stt: 'channel.meet-hosted',
      tts: 'tts.elevenlabs',
    });
  });

  it('Google Meet in Chrome speaks with the receptionist voice; the meeting bot elsewhere speaks itself', async () => {
    expect(await meetingSpeech('channel.meet-browser', 'browser', 'google_meet', voice)).toEqual({
      stt: 'channel.meet-browser',
      tts: 'tts.elevenlabs',
    });
    expect(await meetingSpeech('channel.meet-browser', 'browser', 'teams', voice)).toEqual({
      stt: 'channel.meet-browser',
      tts: 'channel.meet-browser',
    });
  });

  it('a dial-in call is the carrier speech, and a joiner without a voice speaks itself', async () => {
    expect(await meetingSpeech('channel.phone-twilio', 'dial_in', 'zoom', voice)).toEqual({
      stt: 'channel.phone-twilio',
      tts: 'channel.phone-twilio',
    });
    expect(await meetingSpeech('channel.meet-hosted', 'hosted', 'zoom', noVoice)).toEqual({
      stt: 'channel.meet-hosted',
      tts: 'channel.meet-hosted',
    });
  });

  it('a finished meeting publishes its usage under the joiner and the voice', async () => {
    const clock = fakeClock();
    const bus = createEventBus({ clock });
    const seen: ConversationEvent[] = [];
    bus.subscribe({ scopeId: SCOPE_ID }, (e) => {
      seen.push(e);
    });
    const stub = createStubHost({ replies: ['Thanks, I will pass that on.'] });
    const joinerId = 'channel.meet-hosted';
    const host = withEvents(
      {
        begin: async (init: Parameters<typeof stub.begin>[0]): Promise<LiveConversation> => ({
          ...(await stub.begin(init)),
          openingLine: 'Hello, I take notes for Sam.',
          usage: () => ({ inputTokens: 900, outputTokens: 60, operatorChars: 0 }),
        }),
      },
      bus,
      {
        scopeId: SCOPE_ID,
        channel: { id: joinerId, kind: 'live' },
        clock,
        modelId: 'model.anthropic',
        opening: (line) => line,
        speech: () => meetingSpeech(joinerId, buildJoinerKinds(joinerId), 'google_meet', voice),
      },
    );
    const meeting = await host.begin({
      channelSessionRef: 'meeting-1',
      contact: { contactId: 'ct_0123456789abcdef01234567', assurance: 'claimed' },
    });
    await runTurn(meeting.handler, partyTurn(meeting.sessionId, 'Please tell Sam the launch moved.'));
    clock.advance(30 * 60_000);
    await meeting.finish({ by: 'caller_hung_up' });
    expect(seen.find((e) => e.type === 'usage.recorded')?.data).toEqual({
      items: [
        { capability: 'carrier', adapterId: joinerId, unit: 'ms', amount: 30 * 60_000 },
        { capability: 'stt', adapterId: joinerId, unit: 'ms', amount: 30 * 60_000 },
        {
          capability: 'tts',
          adapterId: 'tts.elevenlabs',
          unit: 'chars',
          amount: 'Hello, I take notes for Sam.'.length + 'Thanks, I will pass that on.'.length,
        },
        { capability: 'model', adapterId: 'model.anthropic', unit: 'input_tokens', amount: 900 },
        { capability: 'model', adapterId: 'model.anthropic', unit: 'output_tokens', amount: 60 },
      ],
    });
  });
});
