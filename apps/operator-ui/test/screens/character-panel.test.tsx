// S20.04 (s20-camera-mirror): the character panel says where its picture comes from. A phone call has
// no camera (`media.available` camera:false), so the panel draws the character from its state; a
// meeting with a camera shows the latest copy, "On camera now", until the conversation ends.
import { screen, waitFor } from '@testing-library/react';
import { expect, it } from 'vitest';
import type { StreamEvent } from '../../src/api/events';
import { createFakeClient } from '../support/fake-client';
import { push, renderPanel } from '../support/live';
import { asSession, FIT_FORWARD } from '../support/recorded';
import { fakeServices } from '../support/render';

const names = ['idle', 'listening', 'thinking', 'speaking'];
const preview = (id: string) => `data:image/png;base64,${btoa(id)}`;
const copy = (n: number) => `data:image/jpeg;base64,${btoa(`camera copy ${n}`)}`;

function setup(liveCamera?: (sessionId: string) => string | null) {
  const asked: string[] = [];
  const { client } = createFakeClient(
    {
      'character.gallery': ({ image }) => ({
        images: names,
        states: names.map((state) => ({ state, image: state, fallback: false })),
        backgrounds: ['#123'],
        background: '#123',
        preview: image ? preview(image) : null,
      }),
    },
    {
      liveCamera: (sessionId) => {
        asked.push(sessionId);
        return liveCamera ? liveCamera(sessionId) : null;
      },
    },
  );
  return { services: fakeServices({ client }), asked };
}

function started(id: string, seq: number, channel = { id: 'channel.phone-twilio', kind: 'live' }): StreamEvent {
  const event = asSession(FIT_FORWARD, id, seq)[0];
  if (!event) throw new Error('missing fixture');
  return { ...event, channel };
}
const media = (base: StreamEvent, step: number, camera: boolean): StreamEvent => ({
  ...base,
  seq: base.seq + step,
  type: 'media.available',
  data: { camera, room: false, voice: false },
  untrusted: {},
});
const ended = (base: StreamEvent, step: number): StreamEvent => ({
  ...base,
  seq: base.seq + step,
  type: 'session.ended',
  data: { outcome: 'ended', endedBy: 'engine', durationMs: 1000, turns: 1 },
  untrusted: {},
});

it('S20.04 a phone call has no camera, and the panel shows the drawing "Drawn from its state"', async () => {
  const { services, asked } = setup(() => copy(1));
  renderPanel({ services });
  const call = started('phone-call', 0);
  push(services, [call, media(call, 1, false)]);

  expect((await screen.findByAltText('Character idle')).getAttribute('src')).toBe(preview('idle'));
  expect(screen.getByText('Drawn from its state')).toBeTruthy();
  expect(screen.queryByText('On camera now')).toBeNull();
  // Without a camera the live route is never asked.
  expect(asked).toEqual([]);
});

it('a meeting with a camera shows the latest copy "On camera now", and the drawing again once it ends', async () => {
  let n = 0;
  const { services, asked } = setup(() => copy(++n));
  renderPanel({ services });
  const meeting = started('meeting-one', 0, { id: 'channel.meet-browser', kind: 'live' });
  push(services, [meeting, media(meeting, 1, true)]);

  const live = await screen.findByAltText('Character on camera now');
  expect(live.getAttribute('src')).toMatch(/^data:image\/jpeg;base64,/);
  expect(screen.getByText('On camera now')).toBeTruthy();
  expect(screen.queryByText('Drawn from its state')).toBeNull();
  expect(asked[0]).toBe('meeting-one');
  // The copy is fetched again, and the newer one replaces the old.
  await waitFor(() => expect(live.getAttribute('src')).toBe(copy(2)), { timeout: 2_000 });

  push(services, [ended(meeting, 2)]);
  await screen.findByText('Drawn from its state');
  expect(screen.queryByAltText('Character on camera now')).toBeNull();
});

it('a camera without a copy yet still shows the drawing', async () => {
  const { services, asked } = setup(() => null);
  renderPanel({ services });
  const meeting = started('meeting-two', 0, { id: 'channel.meet-browser', kind: 'live' });
  push(services, [meeting, media(meeting, 1, true)]);
  await waitFor(() => expect(asked).toContain('meeting-two'));
  expect(await screen.findByText('Drawn from its state')).toBeTruthy();
  expect(screen.queryByText('On camera now')).toBeNull();
});
