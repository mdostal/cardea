// PANT-3654: a phone caller who got nobody is a `missed` push, `{kind, id}` and nothing else: a put-through nobody
// took that ended with no message, and a caller who hung up before saying a word. A message taken is a `message`
// push instead, and a meeting or a call that went somewhere is no missed call.
import { afterEach, describe, expect, it } from 'vitest';
import { generateVapidKeys } from '../../src/adapters/push/webpush.js';
import { createEventBus } from '../../src/events/bus.js';
import type { ConversationEvent } from '../../src/events/index.js';
import { setUiSessionPush } from '../../src/home/token.js';
import { missedCall } from '../../src/push/notify.js';
import { type PushService, startPushService } from '../../src/push/service.js';
import { initialised, signIn, uiServer } from '../control/ui/support.js';
import { createFakePushService } from '../support/fake-push.js';

type Ended = Extract<ConversationEvent, { type: 'session.ended' }>;
const ended = (data: Partial<Ended['data']>, channel = 'channel.phone-plivo'): Ended =>
  ({
    type: 'session.ended',
    scopeId: 'studio',
    sessionId: 'sess-1',
    channel: { id: channel, kind: 'live' },
    seq: 1,
    at: new Date(0).toISOString(),
    data: { outcome: 'ended', endedBy: 'engine', durationMs: 1000, turns: 2, callId: 'call-1', ...data },
  }) as Ended;

describe('which ended calls are missed', () => {
  it('is a put-through nobody took with no message, and a caller gone before a word', () => {
    expect(missedCall(ended({ outcome: 'forwarded', reached: 'no', endedBy: 'forward_result' }))).toBe(true);
    expect(missedCall(ended({ outcome: 'ended', why: 'caller_hung_up', turns: 0 }))).toBe(true);
    // Something of ours broke: one to ring back, however much was said (PANT-4160).
    expect(missedCall(ended({ outcome: 'ended', why: 'our_failure', endedBy: 'our_failure', turns: 4 }))).toBe(true);
  });

  it('is not a call that went through, left a message, talked, or was a meeting', () => {
    // As the call host ends a put-through nobody took (PANT-4292).
    expect(missedCall(ended({ outcome: 'ended', why: 'completed', endedBy: 'forward_result' }))).toBe(true);
    expect(missedCall(ended({ outcome: 'forwarded', reached: 'yes' }))).toBe(false);
    expect(missedCall(ended({ outcome: 'message_taken', why: 'forward_failed', messageId: 'm-1' }))).toBe(false);
    expect(missedCall(ended({ outcome: 'ended', why: 'caller_hung_up', turns: 3 }))).toBe(false);
    expect(missedCall(ended({ outcome: 'ended', why: 'completed', turns: 0 }))).toBe(false);
    expect(missedCall(ended({ outcome: 'ended', why: 'caller_hung_up', turns: 0 }, 'channel.meet-browser'))).toBe(
      false,
    );
  });
});

let service: PushService | undefined;
afterEach(() => {
  service?.close();
  service = undefined;
});

describe('the missed-call push', () => {
  it('sends {kind: missed, id: the call} for a failed put-through the caller hung up on', async () => {
    const home = await initialised();
    const server = uiServer(home);
    const session = await signIn(server, home);
    const pushService = createFakePushService();
    expect(setUiSessionPush(home, session.id, pushService.subscribe())).toBe(true);
    const vapid = generateVapidKeys();
    const bus = createEventBus({ clock: { now: () => Date.now() } });
    service = startPushService({ home, bus, vapid: async () => vapid, fetch: pushService.fetch, warn: () => {} });

    const { type, scopeId, sessionId, channel, data } = ended({
      outcome: 'forwarded',
      reached: 'no',
      targetId: 'operator',
      endedBy: 'forward_result',
    });
    bus.publish({ type, scopeId, sessionId, channel, data } as Parameters<typeof bus.publish>[0]);
    await service.notifier.settled();
    expect(pushService.sent).toHaveLength(1);
    const [sent] = pushService.sent;
    if (sent === undefined) throw new Error('no push');
    // The kind and an id only, never a number or words.
    expect(pushService.decrypt(sent)).toStrictEqual({ kind: 'missed', id: 'call-1' });
  });
});
