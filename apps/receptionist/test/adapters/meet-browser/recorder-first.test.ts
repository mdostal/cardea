// PANT-4774: a recorder that comes in first is nobody to greet. Greeting it left the first guest without the
// opening line and the recording notice. Invented names only.
import { expect, it, vi } from 'vitest';
import { mediaFor } from '../../../src/adapters/channel/meet-browser/google-meet.js';
import { meetingClock, settle } from '../../meetings/rig.js';

type Person = { key: string; name: string; recorder: boolean; named?: boolean };
const RECORDER = { key: 'k-rec', name: 'Example Notetaker', recorder: true };
const GUEST = { key: 'k-guest', name: 'Sam Lee', recorder: false };

function room() {
  const clock = meetingClock(0);
  const left = new AbortController();
  let there: Person[] = [];
  const page = {
    admitted: () => true,
    others: vi.fn(async () =>
      there.filter(({ named }) => named !== false).map(({ name, recorder }) => ({ name, recorder })),
    ),
    ensureCaptions: vi.fn(async () => {}),
    rooms: vi.fn(async () => undefined),
    read: vi.fn(async () => ({
      count: there.length + 1,
      roster: ['k-self', ...there.map(({ key }) => key)],
      captions: [],
      tiles: [],
      captionsOn: true,
      othersSpeaking: false,
    })),
    capture: vi.fn(async () => true),
    leave: vi.fn(),
    stop: vi.fn(),
  };
  const media = mediaFor(
    page as unknown as Parameters<typeof mediaFor>[0],
    undefined as unknown as Parameters<typeof mediaFor>[1],
    clock,
    async () => left.abort(),
    left.signal,
    1 as unknown as Parameters<typeof mediaFor>[5],
  );
  const signals: string[] = [];
  media.onState((signal) => signals.push(signal));
  const run = async (reads: number) => {
    for (let i = 0; i < reads; i += 1) {
      clock.elapse(200);
      await settle();
    }
  };
  return {
    signals,
    run,
    now: (...people: Person[]) => {
      there = people;
    },
    end: () => left.abort(),
  };
}

it('says nothing about a recorder that comes in first, and tells of the guest after it', async () => {
  const r = room();
  await r.run(3);
  r.now(RECORDER);
  await r.run(10);
  expect(r.signals).not.toContain('participant_joined');
  r.now(RECORDER, GUEST);
  await r.run(10);
  expect(r.signals.filter((signal) => signal === 'participant_joined')).toHaveLength(1);
  r.now(RECORDER);
  await r.run(10);
  expect(r.signals.at(-1)).toBe('alone');
  r.end();
});

it('waits for the name of a recorder that is counted before it is named', async () => {
  const r = room();
  await r.run(3);
  r.now({ ...RECORDER, named: false });
  await r.run(2);
  r.now(RECORDER);
  await r.run(10);
  expect(r.signals).not.toContain('participant_joined');
  r.end();
});

it('does not wait long for a person whose name cannot be read', async () => {
  const r = room();
  await r.run(3);
  r.now({ ...GUEST, named: false });
  await r.run(10);
  expect(r.signals).toContain('participant_joined');
  r.end();
});

it('tells of a guest who comes in together with a recorder', async () => {
  const r = room();
  await r.run(3);
  r.now(RECORDER, GUEST);
  await r.run(10);
  expect(r.signals.filter((signal) => signal === 'participant_joined')).toHaveLength(1);
  r.end();
});
