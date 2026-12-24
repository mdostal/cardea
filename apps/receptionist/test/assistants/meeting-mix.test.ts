// PANT-3387 (D108): a role with several assistants picks the assistant of a meeting when the meeting is
// booked, by the same rules as a call: an assistant the operator named wins, the person who booked meets the
// assistant they met before, anyone else gets one by weight. The pick is stored on the meeting, so the
// invitation's assistant, the name in the room and the call record all agree. Invented text only.
import { firstNumberLimits } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { pickMeetingAssistant, readMeetingPick, writeMeetingAssistant } from '../../src/assistants/meeting.js';
import { seededRandom } from '../../src/assistants/model.js';
import { meetingNamesOf, pairedPresence } from '../../src/assistants/presence.js';
import { consoleContact } from '../../src/channels/console/adapter.js';
import { storedSettings } from '../../src/cli/services.js';
import { openReceptionistRuntime } from '../../src/core/receptionist-runtime.js';
import { meetingDisplayName } from '../../src/meetings/runner.js';
import { openReceptionistFile } from '../../src/store/receptionist-store.js';
import type { Store } from '../../src/store/sqlite.js';
import { say } from '../answers/support.js';
import { inviteRig } from '../meetings/invite-rig.js';
import { MINUTE, NOON } from '../meetings/store-rig.js';
import { baseInput } from '../screening/fixtures.js';
import { type SettingsHome, settingsHome } from '../settings/helpers.js';
import { onCleanup, slug } from '../store/fixtures.js';
import { bookingDb } from '../support/booking-store.js';
import { invite } from '../support/calendar-double.js';
import { recordingModel } from '../support/compromised-model.js';

const person = { confirm: async () => true };

async function ok(h: SettingsHome, argv: string[]): Promise<string> {
  const result = await h.run(argv, person);
  expect(result.err, argv.join(' ')).toBe('');
  return result.out;
}

/** `studio` gives each call Ada or Bo by equal weight and keeps a person's assistant; Cy it does not allow. */
async function mixedStudio() {
  const h = await settingsHome();
  const { operatorSegments: _segments, ...screening } = baseInput();
  await h.storeRuleBlock('studio', 'screening', { version: 1, ...screening });
  await ok(h, ['assistants', 'set', 'ada', '--name', 'Ada', '--meeting-name', 'Ada from Example Studio']);
  await ok(h, ['assistants', 'set', 'bo', '--name', 'Bo', '--meeting-name', 'Bo from Example Studio']);
  await ok(h, ['assistants', 'set', 'cy', '--name', 'Cy']);
  await ok(h, [
    ...['roles', 'assign', 'studio', '--audience', 'outside', '--default', 'ada', '--allow', 'bo'],
    ...['--pick', 'mix', '--weight', 'ada=1', '--weight', 'bo=1'],
  ]);
  return h;
}

async function withStudio<T>(h: SettingsHome, run: (store: Store) => Promise<T>): Promise<T> {
  const file = await openReceptionistFile(h.home, slug('studio'));
  try {
    return await run(file.store);
  } finally {
    await file.close();
  }
}

async function withMeeting(store: Store, id: string): Promise<void> {
  await store.run(
    `insert into meetings (id, event_uid, original_start, starts_at, ends_at, state, platform, way_in, origin, sequence, title, created_at, updated_at)
       values (?, ?, 'a', 'a', 'b', 'scheduled', 'unknown', 'none', 'invitation', 0, 'Studio catch-up', 'a', 'a')`,
    [id, id],
  );
}

/** The names the meeting shows and speaks by, decided as `meetings-live` decides them for its assistant. */
async function roomNames(h: SettingsHome, assistant: string | undefined) {
  const names = meetingNamesOf(await pairedPresence(h.home, 'studio', assistant), () => ({
    receptionistName: 'studio own name',
    displayName: undefined,
  }));
  return { shown: meetingDisplayName(names.receptionistName, names.displayName), spoken: names.receptionistName };
}

describe('a mixed role picks the assistant of a meeting at booking (PANT-3387)', () => {
  it('stores one pick by weight, keeps it, and both assistants get meetings', async () => {
    const h = await mixedStudio();
    await withStudio(h, async (store) => {
      const random = seededRandom(7);
      const seen = new Set<string>();
      for (let i = 0; i < 12; i += 1) {
        await withMeeting(store, `meeting-${i}`);
        const pick = await pickMeetingAssistant(h.home, 'studio', store, `meeting-${i}`, { random });
        expect(pick?.from).toBe('mix');
        seen.add(pick?.assistant ?? '');
        // Asked again (the join, a restart), the meeting keeps its pick.
        for (let j = 0; j < 5; j += 1) {
          expect(await pickMeetingAssistant(h.home, 'studio', store, `meeting-${i}`, { random })).toEqual(pick);
        }
      }
      expect([...seen].sort()).toEqual(['ada', 'bo']);
      // No meeting, no row.
      expect(await pickMeetingAssistant(h.home, 'studio', store, 'meeting-none', { random })).toBeUndefined();
      expect(await readMeetingPick(store, 'meeting-none')).toBeUndefined();
    });
  });

  it('an assistant the operator named wins, before or after the pick', async () => {
    const h = await mixedStudio();
    await withStudio(h, async (store) => {
      await withMeeting(store, 'named-first');
      await writeMeetingAssistant(store, 'named-first', 'bo');
      expect(await pickMeetingAssistant(h.home, 'studio', store, 'named-first')).toEqual({
        assistant: 'bo',
        from: 'requested',
      });

      await withMeeting(store, 'named-after');
      const picked = await pickMeetingAssistant(h.home, 'studio', store, 'named-after', { random: () => 0 });
      expect(picked?.from).toBe('mix');
      const other = picked?.assistant === 'ada' ? 'bo' : 'ada';
      await writeMeetingAssistant(store, 'named-after', other);
      expect(await readMeetingPick(store, 'named-after')).toEqual({ assistant: other, from: 'requested' });
      expect(await pickMeetingAssistant(h.home, 'studio', store, 'named-after')).toEqual({
        assistant: other,
        from: 'requested',
      });
    });
  });

  it('a returning person meets the assistant they met before, and the meeting does not reopen their pick', async () => {
    const h = await mixedStudio();
    await withStudio(h, async (store) => {
      // Their earlier call met Bo; that call is long over.
      await store.run(
        `insert into assistant_picks (contact_id, assistant, picked_at, assistant_from, open) values ('c1', 'bo', ?, 'mix', 1)`,
        [Date.now() - 24 * 60 * 60 * 1000],
      );
      for (let i = 0; i < 8; i += 1) {
        await withMeeting(store, `back-${i}`);
        expect(
          await pickMeetingAssistant(h.home, 'studio', store, `back-${i}`, {
            contactId: 'c1',
            random: seededRandom(i),
          }),
        ).toEqual({ assistant: 'bo', from: 'returning' });
      }
      // Kept as the one this person met, not as an open call's pick.
      expect(await store.get('select assistant, open from assistant_picks where contact_id = ?', ['c1'])).toEqual({
        assistant: 'bo',
        open: 0,
      });
    });
  });

  it('a role without a mix stores nothing: its default answers as before', async () => {
    const h = await mixedStudio();
    await ok(h, ['roles', 'assign', 'studio', '--audience', 'outside', '--default', 'ada', '--allow', 'bo', '--yes']);
    await withStudio(h, async (store) => {
      await withMeeting(store, 'plain');
      expect(await pickMeetingAssistant(h.home, 'studio', store, 'plain')).toBeUndefined();
      expect(await readMeetingPick(store, 'plain')).toBeUndefined();
    });
  });

  it('shows and speaks by the picked assistant in the room', async () => {
    const h = await mixedStudio();
    const pick = await withStudio(h, async (store) => {
      await withMeeting(store, 'room');
      return pickMeetingAssistant(h.home, 'studio', store, 'room', { random: seededRandom(3) });
    });
    const name = pick?.assistant === 'ada' ? 'Ada' : 'Bo';
    expect(await roomNames(h, pick?.assistant)).toEqual({ shown: `${name} from Example Studio`, spoken: name });
  });
});

describe('the sync tells of a meeting booked here (PANT-3387)', () => {
  const START = NOON + 30 * MINUTE;
  const booked = (n: number) =>
    invite(START + n * 60 * MINUTE, {
      uid: `booked${n}@calendar.example.com`,
      attendees: [{ address: 'guest@example.com' }],
      booked: { receptionist: 'studio', event: `booked${n}`, booking: `bk_${n}` },
    });

  it('names the booked event of a new meeting once, and none for an invitation', async () => {
    const added: [string, string | undefined][] = [];
    const rig = await inviteRig({
      meetings: { invite_address: undefined },
      receptionist: 'studio',
      booked: async () => new Set(['booked1']),
      added: async (meeting, event) => void added.push([meeting.eventUid, event]),
    });
    rig.calendar.events = [booked(1), invite(START + 5 * 60 * MINUTE, { uid: 'invited-5@example.com' })];
    await rig.read();
    await rig.read();
    expect(added).toEqual([['booked1@calendar.example.com', 'booked1']]);
  });

  it('a failing hook does not stop the sync', async () => {
    const rig = await inviteRig({
      meetings: { invite_address: undefined },
      receptionist: 'studio',
      booked: async () => new Set(['booked1']),
      added: async () => {
        throw new Error('registry is busy');
      },
    });
    rig.calendar.events = [booked(1)];
    expect(await rig.read()).toMatchObject({ ok: true, counts: { scheduled: 1 } });
    expect(await rig.all()).toHaveLength(1);
  });

  it('finds the contact a booked event was booked for', async () => {
    const { db, store } = await bookingDb();
    onCleanup(() => db.close());
    const base = {
      eventTypeId: 'et',
      slotStart: '2026-12-01T10:00:00.000Z',
      attendeeName: 'A',
      attendeeTimeZone: 'UTC',
    };
    await store.create({ ...base, contactId: 'c1', state: 'booked', providerBookingId: 'ev-1' });
    await store.create({ ...base, state: 'booked', providerBookingId: 'ev-2', origin: 'operator' });
    await store.create({ ...base, contactId: 'c3', state: 'requested', providerBookingId: 'ev-3' });
    expect(await store.contactOfBookedEvent('ev-1')).toBe('c1');
    expect(await store.contactOfBookedEvent('ev-2')).toBeUndefined();
    expect(await store.contactOfBookedEvent('ev-3')).toBeUndefined();
    expect(await store.contactOfBookedEvent('ev-none')).toBeUndefined();
  });
});

describe('the meeting call answers with the pick and records it (PANT-3387)', () => {
  it('names the picked assistant and records it as the mix', async () => {
    const h = await mixedStudio();
    await ok(h, ['settings', 'set', 'studio', 'recording.audio_default', 'false']);
    const pick = await withStudio(h, async (store) => {
      await withMeeting(store, 'call-meeting');
      return pickMeetingAssistant(h.home, 'studio', store, 'call-meeting', { random: seededRandom(11) });
    });
    expect(pick?.from).toBe('mix');
    const llm = recordingModel([say('Hello, how can I help?')]);
    const opened = h.mechanism.open(h.home);
    onCleanup(() => opened.close());
    // What `meetings-live` passes for a meeting whose assistant was picked at booking.
    const runtime = await openReceptionistRuntime({
      home: h.home,
      slug: slug('studio'),
      runtime: opened,
      registry: h.mechanism.registry,
      settings: storedSettings,
      path: {
        channelId: 'channel.console',
        runtimeId: 'test',
        runtimeAudioRecording: false,
        assistant: pick?.assistant ?? '',
        assistantFrom: 'mix',
      },
      limits: firstNumberLimits,
      llm,
    });
    onCleanup(() => runtime.close());
    const name = pick?.assistant === 'ada' ? 'Ada' : 'Bo';
    expect((await runtime.screening()).assistantName).toBe(name);

    const live = await runtime.host.begin({ channelSessionRef: 'meeting', contact: consoleContact(runtime.salt, 'm') });
    const turn = { sessionId: live.sessionId, parts: [{ type: 'text', text: 'Hello there.', origin: 'party' }] };
    for await (const _event of live.handler(turn as never, live.signal));
    await live.finish({ how: 'hangup' } as never);

    const rows = await withStudio(h, (store) => store.all('select assistant, assistant_from from calls'));
    expect(rows).toEqual([{ assistant: pick?.assistant, assistant_from: 'mix' }]);
  });
});
