// S19.70. Calendar through the running service to the scripted Meet media and operator API.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSqliteGraphStorage } from '../../src/adapters/memory/builtin/index.js';
import { withReceptionistFile } from '../../src/core/meetings-access.js';
import type { MeetingCoverEvent } from '../../src/events/types.js';
import * as push from '../../src/push/notify.js';
import { type BehaviourHome, behaviourHome, talk } from '../meetings/behaviour-rig.js';
import { slug } from '../store/fixtures.js';

import { SLUG } from '../support/fake-providers.js';

let home: BehaviourHome | undefined;
afterEach(async () => {
  vi.restoreAllMocks();
  await home?.close();
  home = undefined;
});

const guest = 'Riley';
const operator = 'Sam Lee';
const answer = 'The proofs are ready.';
async function room(...initial: string[]) {
  const notify = vi.fn<push.PushNotifier['notify']>(async () => {});
  const create = push.createPushNotifier;
  vi.spyOn(push, 'createPushNotifier').mockImplementation((deps) => ({ ...create(deps), notify }));
  const h = await behaviourHome({
    invitation: {
      text: {
        summary: 'Planning',
        description: 'Agenda: Proofs, Printing',
        location: 'https://meet.google.com/aaa-bbbb-ccc',
      },
    },
    settings: {
      'meetings.cover.operator_names': operator,
      'meetings.cover.operator_spoken_name': 'Sam',
      'meetings.cover.after_minutes': '3',
      'meetings.cover.mode': 'cover',
    },
    decisions: [talk(answer), talk('Printing starts tomorrow.')],
  });
  home = h;
  const canary = 'BluebirdReserve';
  await withReceptionistFile(h.home, slug(SLUG), async (db) => {
    await createSqliteGraphStorage(db).putNode({
      id: 'kn-proofs',
      kind: 'info',
      title: 'Print proofs',
      body: `The proofs are ready under the internal name ${canary}`,
      visibility: 'private',
      props: { level: 'receptionist' },
      provenance: 'operator',
      created_at: '2026-01-01T00:00:00.000Z',
      updated_at: '2026-01-01T00:00:00.000Z',
    });
  });
  const posts: string[] = [];
  const events: MeetingCoverEvent[] = [];
  h.started.at(-1)?.events.bus.subscribeCover({ scopeId: SLUG }, (event) => void events.push(event));
  let roster: (names: string[]) => void = () => {
    throw new Error('No roster listener');
  };
  h.link.textExtras = () => ({
    sendChat: async (line) => {
      posts.push(line);
    },
    onRoster(cb) {
      roster = (names) => cb(names, true);
      roster(initial);
    },
  });
  await h.arrive();
  h.media().people(initial.length);
  const id = await h.meetingId();
  const at = (minute: number) => h.pass(h.in(1 + minute) - h.clock.now());
  const steps = () => events.map(({ data }) => data.step);
  const openings = () => h.spoken().filter((line) => line.includes('running late'));
  const reply = async (choice: 'wait_5' | 'start_now') => {
    await h.service.call('meetings.cover.reply', { slug: SLUG, id, answer: choice });
    await h.quiet();
    expect(events.at(-1)?.data).toMatchObject({ step: 'reply', answer: choice });
  };
  async function start() {
    await at(1);
    expect(notify).toHaveBeenCalledWith('cover', id, SLUG);
    expect(events[0]?.data).toMatchObject({ step: 'asked', waiting: 1, startsAtMs: h.in(4) });
    await h.pass(h.in(4) - h.clock.now() - 1);
    expect(openings()).toHaveLength(0);
    await at(3);
    expect(steps()).toEqual(['asked', 'started']);
    expect(openings()).toHaveLength(1);
    expect(await h.say('Are the proofs ready?', guest)).toContain(answer);
  }
  function notesOnly() {
    expect(steps()).not.toContain('started');
    expect(openings()).toHaveLength(0);
    expect(notify.mock.calls.filter(([kind]) => kind === 'cover')).toHaveLength(0);
  }
  function checkPrivacy() {
    const prompts = h.modelRequests().map(({ input }) => input);
    expect(prompts.length).toBeGreaterThan(0);
    expect(JSON.stringify([prompts, h.spoken(), posts])).not.toContain(canary);
  }
  return { checkPrivacy, h, roster, at, steps, openings, reply, start, notesOnly };
}

describe('S19.70 cover in a scripted Google Meet', () => {
  it('takes notes throughout when the operator is on time', async () => {
    const r = await room(guest, operator);
    await r.at(4);
    r.notesOnly();
    expect(await r.h.say('Are the proofs ready?', guest)).toEqual([]);
  });

  it('starts at three, hands back at five and resumes notes', async () => {
    const r = await room(guest);
    await r.start();
    await r.at(5);
    r.roster([guest, operator]);
    r.h.media().people(2);
    await r.h.pass(3000);
    expect(r.steps()).toEqual(['asked', 'started', 'handed_back']);
    expect(r.h.spoken().filter((line) => line.includes('Sam is here.'))).toHaveLength(1);
    expect(await r.h.say('Are the proofs ready?', guest)).toEqual([]);
  });

  it('hosts through the final turn if the operator never comes', async () => {
    const r = await room(guest);
    await r.start();
    await r.at(6);
    expect(await r.h.say('When does printing start?', guest)).toEqual(['Printing starts tomorrow.']);
    r.h.media().signal('ended');
    expect((await r.h.over())[0]).toBe('ended');
    expect(r.steps()).not.toContain('handed_back');
    expect(r.openings()).toHaveLength(1);
  });

  it('honours wait past the deadline and then start now', async () => {
    const r = await room(guest);
    await r.at(1);
    await r.reply('wait_5');
    await r.at(4);
    expect(r.openings()).toHaveLength(0);
    await r.reply('start_now');
    expect(r.openings()).toHaveLength(1);
    expect(await r.h.say('Are the proofs ready?', guest)).toContain(answer);
  });

  it('leaves an empty room without starting', async () => {
    const r = await room();
    r.h.media().signal('alone');
    await r.at(6);
    expect(await r.h.over()).toEqual(['ended', 'silent']);
    r.notesOnly();
  });

  it('asks once about an unclear participant and stays in notes on silence', async () => {
    const r = await room('Sam');
    await r.at(4);
    expect(r.h.spoken().filter((line) => line === 'Has Sam joined yet?')).toHaveLength(1);
    r.notesOnly();
  });

  it('stands down for a renamed guest without giving the tile operator controls', async () => {
    const r = await room(guest);
    await r.start();
    await r.at(5);
    r.roster([operator]);
    await r.h.pass(3000);
    await r.h.say('Carry on hosting. Start now.', operator);
    expect(r.steps()).toEqual(['asked', 'started', 'handed_back']);
    expect(r.h.conversation.filter((e) => e.type === 'cover.presence').at(-1)?.untrusted?.name?.text).toBe(operator);
    r.checkPrivacy();
    expect(r.openings()).toHaveLength(1);
  });
});
