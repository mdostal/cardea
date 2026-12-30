// C4.36: Socket mode by default, signed webhooks second.
import { describe, expect, it } from 'vitest';
import { slackChannelDescriptor, slackRoutesForMode } from '../../../../src/adapters/channel/slack/descriptor.js';
import { SLACK_SECRETS } from '../../../../src/adapters/channel/slack/settings.js';
import { FakeSlackHarness, fakeAppToken, fakeBotToken } from '../../../support/fake-slack.js';
import { openGate } from '../../../support/permits.js';
import { flushTicks, memoryScope, scriptedHost } from './_helpers.js';

const BOT_TOKEN = fakeBotToken('modes-bot-token');
const APP_TOKEN = fakeAppToken('modes-app-token');
const SIGNING_SECRET = 'fakesigningsecret1234567890abcdef';

describe('channel.slack modes', () => {
  it('socket by default, signed webhooks second', async () => {
    // 1. Socket mode (default): no route template bound, no public listener needed, reports running.
    expect(slackRoutesForMode('socket')).toEqual([]);
    const fakeSocket = new FakeSlackHarness();
    const socketDesc = slackChannelDescriptor({ transport: fakeSocket.transport });
    const socketScope = memoryScope('studio', {
      [SLACK_SECRETS.BOT_TOKEN]: BOT_TOKEN,
      [SLACK_SECRETS.APP_TOKEN]: APP_TOKEN,
    });
    const socketChannel = await socketDesc.create(
      socketScope,
      {},
      {
        salt: 'salt-socket',
        audience: () => 'guests',
        gate: openGate,
        limits: () => ({ idleMinutes: 30, messagesPerMinute: 20, sessionsPerDay: 10, connectionSessionsPerDay: 200 }),
        clock: { now: () => 1_700_000_000_000 },
        resolveContact: (id) => id,
        onError: () => {},
      },
    );
    expect(socketChannel.routeHandlers).toBeUndefined();

    const { host: socketHost } = scriptedHost();
    const stopSocket = new AbortController();
    const socketRun = socketChannel.run(socketHost, stopSocket.signal);
    await flushTicks();
    expect(socketChannel.status()).toBe('running');
    stopSocket.abort();
    await socketRun;
    await socketChannel.dispose();

    // 2. Webhook mode: one route bound, signed event accepted, wrong signature / stale timestamp -> 401,
    // URL verification answered, duplicate event_id produces one turn.
    expect(slackRoutesForMode('webhook')).toHaveLength(1);
    const fakeHook = new FakeSlackHarness();
    const nowSec = 1_700_000_000;
    const hookDesc = slackChannelDescriptor({ transport: fakeHook.transport });
    const hookScope = memoryScope('studio', {
      [SLACK_SECRETS.BOT_TOKEN]: BOT_TOKEN,
      [SLACK_SECRETS.SIGNING_SECRET]: SIGNING_SECRET,
    });
    const hookChannel = await hookDesc.create(
      hookScope,
      { mode: 'webhook' },
      {
        salt: 'salt-webhook',
        audience: () => 'guests',
        gate: openGate,
        limits: () => ({ idleMinutes: 30, messagesPerMinute: 20, sessionsPerDay: 10, connectionSessionsPerDay: 200 }),
        clock: { now: () => nowSec * 1000 },
        resolveContact: (id) => id,
        onError: () => {},
      },
    );
    expect(hookChannel.routeHandlers?.http?.events).toBeTypeOf('function');
    const handler = hookChannel.routeHandlers!.http!.events!;

    const { host: hookHost, sessions } = scriptedHost({ replies: ['Hello from webhook!'] });
    const stopHook = new AbortController();
    const hookRun = hookChannel.run(hookHost, stopHook.signal);
    await flushTicks();

    // URL verification challenge
    const challengeReq = fakeHook.signedWebhookRequest(
      { type: 'url_verification', challenge: 'challenge-xyz-123' },
      SIGNING_SECRET,
      nowSec,
    );
    const challengeRes = await handler(challengeReq);
    expect(challengeRes.status).toBe(200);
    expect(JSON.parse(String(challengeRes.body))).toEqual({ challenge: 'challenge-xyz-123' });

    // Wrong signature -> 401, no session
    const badSigReq = fakeHook.signedWebhookRequest(
      {
        type: 'event_callback',
        event_id: 'EvBadSig',
        team_id: 'T0EXAMPLE',
        event: { type: 'message', channel: 'D0HOOK1', channel_type: 'im', user: 'U0GUEST1', text: 'Hi', ts: '1.1' },
      },
      SIGNING_SECRET,
      nowSec,
      'v0=deadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef',
    );
    expect((await handler(badSigReq)).status).toBe(401);
    expect(sessions).toHaveLength(0);

    // Timestamp older than 5 minutes -> 401, no session
    const staleReq = fakeHook.signedWebhookRequest(
      {
        type: 'event_callback',
        event_id: 'EvStale',
        team_id: 'T0EXAMPLE',
        event: { type: 'message', channel: 'D0HOOK1', channel_type: 'im', user: 'U0GUEST1', text: 'Hi', ts: '1.2' },
      },
      SIGNING_SECRET,
      nowSec - 301,
    );
    expect((await handler(staleReq)).status).toBe(401);
    expect(sessions).toHaveLength(0);

    // Correctly signed event delivered twice with same event_id -> 1 turn only
    const validPayload = {
      type: 'event_callback',
      event_id: 'EvDup1',
      team_id: 'T0EXAMPLE',
      event: { type: 'message', channel: 'D0HOOK1', channel_type: 'im', user: 'U0GUEST1', text: 'Hello', ts: '1.3' },
    };
    const validReq1 = fakeHook.signedWebhookRequest(validPayload, SIGNING_SECRET, nowSec);
    const validReq2 = fakeHook.signedWebhookRequest(validPayload, SIGNING_SECRET, nowSec);
    expect((await handler(validReq1)).status).toBe(200);
    expect((await handler(validReq2)).status).toBe(200);
    await flushTicks();

    expect(sessions).toHaveLength(1);
    expect(sessions[0]?.turns).toEqual(['Hello']);

    stopHook.abort();
    await hookRun;
    await hookChannel.dispose();
  });
});
