// s18-speak-up, S18.51 and S18.54 (proposed D127): the role's `meetings.companion.room_voice` is protected, so ask
// set over the API is only a pending approval until a person approves it at the terminal, and auto is its own step
// up; a meeting's own choice only narrows what the role allows. Stand-in room and outside step; invented lines only.
import { describe, expect, it } from 'vitest';
import { createApiPlugin } from '../../src/control/api/plugin.js';
import { createTerminalApprovals } from '../../src/control/approvals/terminal.js';
import { createOperatorServer } from '../../src/http/operator.js';
import { createSpeakUp, type RoomLineEvent } from '../../src/meetings/companion/speak-up.js';
import { type CompanionRoom, roomOutputOf } from '../../src/meetings/companion/store.js';
import { operations } from '../../src/operations/index.js';
import { type CompanionRoomVoice, meetingsOf, type SettingsDocument } from '../../src/settings/schema.js';
import { bearer, captureLogger, TOKEN } from '../http/support.js';
import { LINK_TARGET, MEETING_ID, meetingRig, settle } from '../meetings/rig.js';
import { settingsHome } from '../settings/helpers.js';
import type { ScriptedTextMedia } from '../support/scripted-joiner.js';
import { scriptedJoiner } from '../support/scripted-joiner.js';

const KEY = 'meetings.companion.room_voice';
const LINE = 'Earlier you said you would come back to pricing; is now a good time?';

describe('S18.51 ask set over the API: a pending approval, and nothing changes until approved at the terminal', () => {
  it('ask, then auto, each wait for a person at the terminal', async () => {
    const h = await settingsHome();
    const roomVoice = async () =>
      meetingsOf((await h.stored('studio')).document as SettingsDocument).companion.room_voice;
    const approvals = createTerminalApprovals({ home: h.home, ops: operations, services: h.service as never });
    const app = createOperatorServer({
      version: 'test',
      host: '127.0.0.1',
      port: 0,
      logger: captureLogger().log,
      api: { readToken: async () => TOKEN, listReceptionists: async () => [] },
      control: createApiPlugin(operations, { home: h.home, services: h.service as never, approvals }),
    });
    await app.ready();
    const set = async (value: string) => {
      const response = await app.inject({
        method: 'POST',
        url: '/api/v1/operations/settings.set',
        headers: bearer(TOKEN),
        payload: { slug: 'studio', key: KEY, value },
      });
      expect(response.statusCode, value).toBe(202);
      return (response.json() as { data: { pending_approval: { id: string; summary: string } } }).data.pending_approval;
    };

    expect(await roomVoice()).toBe('off');
    const ask = await set('ask');
    expect(ask.summary).toContain('put lines to you for a yes');
    expect(await roomVoice()).toBe('off');
    expect(await approvals.approve(ask.id, 'operator-example')).toMatchObject({ ok: true });
    expect(await roomVoice()).toBe('ask');

    // Auto is a step up of its own: ask approved does not make it.
    const auto = await set('auto');
    expect(auto.summary).toContain('without asking you');
    expect(await roomVoice()).toBe('ask');
    expect(await approvals.approve(auto.id, 'operator-example')).toMatchObject({ ok: true });
    expect(await roomVoice()).toBe('auto');
    await app.close();

    const rows = (await h.audit('studio')).filter((row) => row.setting_key === KEY);
    expect(rows.map((row) => [row.from_value, row.to_value, row.confirmed_via])).toEqual([
      ['off', 'ask', 'prompt'],
      ['ask', 'auto', 'prompt'],
    ]);
  });
});

/** One meeting the assistant sits in, with speak-up built only when the role and the meeting allow a room line. */
async function sitting(role: CompanionRoomVoice, room: CompanionRoom) {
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

  const events: RoomLineEvent[] = [];
  let asked = 0;
  const output = roomOutputOf(role, room);
  const speakUp =
    output === undefined
      ? undefined
      : createSpeakUp({
          ...output,
          limits: { linesPerCall: 2, gapMs: 5 * 60_000, pauseMs: 2000 },
          timers: rig.clock,
          name: 'Bo',
          outside: {
            async run() {
              asked += 1;
              return { status: 'candidates', candidates: [{ text: LINE, reason: 'unanswered', by: 'room' }] };
            },
          },
          deliver: (text, via) => run.companionRoomLine?.(text, via) ?? Promise.resolve(false),
          record: (event) => void events.push(event),
          newId: () => 'r1',
        });
  expect(
    await run.sitIn({
      name: 'Bo',
      ...(speakUp && {
        room: {
          heard: (line) => speakUp.heard(line),
          speaking: (now) => speakUp.speaking(now),
          stop: () => speakUp.stop(),
        },
      }),
    }),
  ).toBe(true);
  await settle();
  const announced = media.spoken.length;
  media.hear('We will come back to pricing later.', 'Guest One');
  await settle();
  rig.clock.elapse(2000);
  await settle();
  if (speakUp !== undefined && output?.mode === 'ask') speakUp.approve('r1');
  rig.clock.elapse(2000);
  await settle();
  const said = media.spoken.slice(announced);
  await run.leave('operator');
  return { posted, said, events, asked: () => asked };
}

describe('S18.54 the meeting choice only narrows the role', () => {
  it('meeting on chat, role allowing room lines: posted to the chat, never spoken', async () => {
    for (const role of ['ask', 'auto'] as const) {
      const r = await sitting(role, 'chat');
      expect(r.posted, role).toEqual([LINE]);
      expect(r.said, role).toEqual([]);
      expect(r.events.at(-1), role).toEqual({ state: 'posted', lineId: 'r1', text: LINE, by: 'room' });
    }
  });

  it('meeting on voice, role off: nothing is said or posted, and the outside step is never asked', async () => {
    const r = await sitting('off', 'voice');
    expect(r.posted).toEqual([]);
    expect(r.said).toEqual([]);
    expect(r.events).toEqual([]);
    expect(r.asked()).toBe(0);
  });

  it('meeting on voice, role allowing: said aloud, not posted', async () => {
    const r = await sitting('auto', 'voice');
    expect(r.said).toEqual([LINE]);
    expect(r.posted).toEqual([]);
  });
});
