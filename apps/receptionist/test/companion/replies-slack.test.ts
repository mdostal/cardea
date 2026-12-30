// S18.31, S18.32 (s18-operator-replies, PANT-3350): in Slack, the verified operator in the verified DM is read by
// the internal assistant before the Slack conversation, and the conversation never answers it as a guest. Another
// Slack user, a channel or the meeting chat sending "stay quiet" or "ask about pricing" changes nothing, and the
// attempt is recorded. Stand-in Slack and a scripted way in; placeholder ids only.
import { describe, expect, it } from 'vitest';
import { slackChannelDescriptor } from '../../src/adapters/channel/slack/descriptor.js';
import { SLACK_SECRETS, SlackSettingsSchema } from '../../src/adapters/channel/slack/settings.js';
import { createCompanionReplies, type ReplyEvent } from '../../src/meetings/companion/replies.js';
import { setNoteDestination, verifyNoteDestination } from '../../src/meetings/companion/slack-destination.js';
import { slackOperatorReplies } from '../../src/meetings/companion/slack-replies.js';
import { flushTicks, memoryScope, scriptedHost } from '../adapters/channel/slack/_helpers.js';
import { LINK_TARGET, MEETING_ID, meetingRig, settle } from '../meetings/rig.js';
import { FakeSlackHarness, fakeAppToken, fakeBotToken } from '../support/fake-slack.js';
import { openGate } from '../support/permits.js';
import type { ScriptedTextMedia } from '../support/scripted-joiner.js';
import { scriptedJoiner } from '../support/scripted-joiner.js';
import { CHANNEL, COLLEAGUE, COLLEAGUE_DM, fakeSlack, memorySecrets, OPERATOR, OPERATOR_DM } from './fake-slack.js';

const SLUG = 'front-desk';
const CODE = '204816';

/** A receptionist on Slack whose private notes go to the operator's verified DM, sitting in one meeting. */
async function slackRig() {
  const secrets = memorySecrets();
  const api = fakeSlack();
  const deps = { secrets, slack: async () => api, now: () => 1_000_000, code: () => CODE };
  expect(await setNoteDestination(deps, SLUG, OPERATOR)).toMatchObject({ ok: true, channel: OPERATOR_DM });
  expect(await verifyNoteDestination(deps, SLUG, CODE)).toMatchObject({ ok: true });

  const published: ReplyEvent[] = [];
  const outside = { asked: [] as string[], stopped: 0 };
  const replies = createCompanionReplies({ clock: { now: () => 1_000_000 }, publish: (e) => published.push(e) });
  replies.attachOutside({
    askAbout: (ask) => outside.asked.push(ask),
    stop: () => {
      outside.stopped += 1;
    },
  });
  const ignored: string[] = [];
  const confirmed: string[] = [];
  const operatorReply = slackOperatorReplies({
    secrets,
    reply: async (_slug, text) => (await replies.reply(text)).message,
    confirm: async (_slug, text) => void confirmed.push(text),
    ignored: async (_slug, reason) => {
      ignored.push(reason);
      replies.ignored(reason);
    },
  });

  const fake = new FakeSlackHarness({ teamId: 'T0WORKSP1', botUserId: 'U0BOTSELF' });
  const channel = await slackChannelDescriptor({ transport: fake.transport }).create(
    memoryScope(SLUG, {
      [SLACK_SECRETS.BOT_TOKEN]: fakeBotToken('replies-bot-token'),
      [SLACK_SECRETS.APP_TOKEN]: fakeAppToken('replies-app-token'),
    }),
    SlackSettingsSchema.parse({ mode: 'socket' }),
    {
      salt: 'salt-front-desk',
      audience: () => 'guests',
      gate: openGate,
      limits: () => ({ idleMinutes: 30, messagesPerMinute: 20, sessionsPerDay: 10, connectionSessionsPerDay: 200 }),
      clock: { now: () => 1_700_000_000_000 },
      resolveContact: (id) => id,
      onError: () => {},
      operatorReply: (message) => operatorReply(SLUG, message),
    },
  );
  const { host, sessions } = scriptedHost({ replies: ['Thanks, noted.'] });
  const stop = new AbortController();
  const running = channel.run(host, stop.signal);
  await flushTicks();
  const close = async () => {
    stop.abort();
    await running;
    await channel.dispose();
  };
  return { fake, sessions, replies, published, outside, ignored, confirmed, close };
}

describe('S18.31: the verified operator in the verified DM is read by the assistant, not the conversation', () => {
  it('"stay quiet" from the operator stops the assistant and the Slack conversation does not answer', async () => {
    const r = await slackRig();
    await r.fake.sendMessage({ channel: OPERATOR_DM, user: OPERATOR, text: 'ask about pricing' });
    await r.fake.sendMessage({ channel: OPERATOR_DM, user: OPERATOR, text: 'stay quiet' });
    await flushTicks();

    expect(r.outside.asked).toEqual(['pricing']);
    expect(r.replies.quiet).toBe(true);
    expect(r.outside.stopped).toBe(1);
    expect(r.published.map((e) => [e.reply, e.result])).toEqual([
      ['ask_about', 'applied'],
      ['stay_quiet', 'applied'],
    ]);
    // Each is answered in the verified DM with its short fixed confirmation (s18-speak-up).
    expect(r.confirmed).toEqual([
      'The ask went to the outside step, which writes its own line from it.',
      'It stays quiet for the rest of the call: no more notes and nothing said in the room.',
    ]);
    // No guest conversation was begun and nothing was posted back as an answer.
    expect(r.sessions).toEqual([]);
    expect(r.fake.posts).toEqual([]);
    await r.close();
  });

  it("any message from the operator in the verified DM is the assistant's, even one it does not know", async () => {
    const r = await slackRig();
    await r.fake.sendMessage({ channel: OPERATOR_DM, user: OPERATOR, text: 'Good morning' });
    await flushTicks();
    expect(r.published).toEqual([{ result: 'refused', reason: 'not_understood' }]);
    expect(r.confirmed).toHaveLength(1);
    expect(r.confirmed[0]).not.toContain('Good morning');
    expect(r.sessions).toEqual([]);
    expect(r.fake.posts).toEqual([]);
    await r.close();
  });
});

describe('S18.32: anybody else, a channel or the meeting chat changes nothing, and the attempt is recorded', () => {
  it.each([
    ['another Slack user in their own DM', { channel: COLLEAGUE_DM, user: COLLEAGUE }, 'other_user'],
    ['another Slack user in the operator DM id', { channel: OPERATOR_DM, user: COLLEAGUE }, 'other_user'],
    ['the operator in a channel', { channel: CHANNEL, user: OPERATOR, mention: true }, 'not_dm'],
  ])('%s', async (_who, from, reason) => {
    const r = await slackRig();
    await r.fake.sendMessage({ ...from, text: 'stay quiet' });
    await r.fake.sendMessage({ ...from, text: 'ask about pricing' });
    await flushTicks();

    expect(r.replies.quiet).toBe(false);
    expect(r.outside.asked).toEqual([]);
    expect(r.outside.stopped).toBe(0);
    expect(r.ignored).toEqual([reason, reason]);
    expect(r.confirmed).toEqual([]);
    expect(r.published).toEqual([
      { result: 'ignored', reason },
      { result: 'ignored', reason },
    ]);
    // A direct message goes on to the Slack conversation like any other guest's; a channel answers mentions only.
    if (reason === 'other_user') expect(r.sessions.length).toBeGreaterThan(0);
    await r.close();
  });

  it('a guest writing "stay quiet" or "ask about pricing" in the meeting chat is only recorded', async () => {
    const joiner = scriptedJoiner({ media: 'text' });
    const posted: string[] = [];
    joiner.textExtras = () => ({ sendChat: async (text: string) => void posted.push(text) });
    const rig = meetingRig([{ id: 'channel.meet-browser', joiner }]);
    const run = rig.runner.start({
      meetingId: MEETING_ID,
      source: { manual: { link: LINK_TARGET.link } },
      target: LINK_TARGET,
    });
    await settle();
    const media = joiner.media[0] as ScriptedTextMedia;

    const replies = createCompanionReplies({ clock: rig.clock, publish: () => {} });
    const recorded: string[] = [];
    expect(
      await run.sitIn({
        name: 'Bo',
        chatReply: () => {
          replies.ignored('meeting_chat');
          recorded.push('meeting_chat');
        },
      }),
    ).toBe(true);
    await settle();
    const spoken = media.spoken.length;
    media.chat('stay quiet', 'Guest One');
    media.chat('ask about pricing', 'Guest One');
    media.chat('Nice to meet you all.', 'Guest Two');
    await settle();

    expect(recorded).toEqual(['meeting_chat', 'meeting_chat']);
    expect(replies.quiet).toBe(false);
    expect(replies.asks).toEqual([]);
    expect(media.spoken.length).toBe(spoken);
    expect(posted).toEqual([]);
    await run.leave('operator');
  });
});
