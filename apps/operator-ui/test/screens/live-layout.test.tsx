// S20.40-S20.43 (s20-live-layout): the live panel's media column. Beside the transcript on a wide
// screen, above it and collapsed on a narrow one; each seat without a feed says it is not available for
// this kind of call; names from the meeting are text; the meeting picture keeps at most two blob URLs.
import { act, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { StreamEvent } from '../../src/api/events';
import { NOT_AVAILABLE } from '../../src/live/MediaColumn';
import { createFakeClient } from '../support/fake-client';
import { push, renderPanel } from '../support/live';
import { asSession, FIT_FORWARD } from '../support/recorded';
import { fakeServices } from '../support/render';
import { mockViewport } from '../support/viewport';

const MEET = { id: 'channel.meet-browser', kind: 'live' };
const PHONE = { id: 'channel.phone-twilio', kind: 'live' };

function started(id: string, channel: { id: string; kind: string }): StreamEvent {
  const event = asSession(FIT_FORWARD, id, 0)[0];
  if (!event) throw new Error('missing fixture');
  return { ...event, channel };
}
const next = (base: StreamEvent, step: number, type: string, data: Record<string, unknown>, untrusted = {}) =>
  ({ ...base, seq: base.seq + step, type, data, untrusted }) as StreamEvent;
const media = (base: StreamEvent, step: number, all: boolean) =>
  next(base, step, 'media.available', { camera: all, room: all, voice: all });

const copy = (n: number) => `data:image/jpeg;base64,${btoa(`camera copy ${n}`)}`;

function setup() {
  let frames = 0;
  const { client } = createFakeClient(
    {},
    {
      liveCamera: () => copy(1),
      liveRoom: () => new Blob([`frame ${++frames}`], { type: 'image/jpeg' }),
      liveVoice: () => null,
    },
  );
  return { services: fakeServices({ client }), frames: () => frames };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it('S20.40 with camera, room and voice available, all three sit beside the transcript on a wide screen', async () => {
  mockViewport(1200);
  const { services } = setup();
  renderPanel({ services });
  const meeting = started('meeting-wide', MEET);
  push(services, [meeting, media(meeting, 1, true)]);

  const column = screen.getByRole('complementary', { name: 'Picture and voice' });
  expect(column.parentElement?.className).toBe('conversation-body');
  expect(column.nextElementSibling?.querySelector('[aria-label="Transcript"]')).not.toBeNull();
  expect(await within(column).findByAltText('The meeting now')).toBeTruthy();
  expect(await within(column).findByAltText('Character on camera now')).toBeTruthy();
  expect(within(column).getByRole('button', { name: 'Listen' })).toBeTruthy();
  expect(within(column).getByRole('meter', { name: 'Voice level' })).toBeTruthy();
  expect(within(column).queryByText(NOT_AVAILABLE)).toBeNull();
});

it('S20.41 a phone call says the room picture and voice are not available for this kind of call', async () => {
  const { services, frames } = setup();
  renderPanel({ services });
  const call = started('phone-call', PHONE);
  push(services, [call, next(call, 1, 'media.available', { camera: false, room: false, voice: false })]);

  // Narrow by default: stacked above the transcript and collapsed until opened.
  const column = document.querySelector('details.media-column') as HTMLDetailsElement;
  expect(column.open).toBe(false);
  expect(column.parentElement?.className).toBe('conversation-body stacked');
  const room = within(column).getByRole('region', { name: 'Meeting picture' });
  expect(room.textContent).toBe(NOT_AVAILABLE);
  expect(within(column).getByRole('region', { name: 'Voice' }).textContent).toBe('Not available for this call');
  expect(frames()).toBe(0);
});

it('S20.42 a name from the meeting is rendered as text, never as HTML', async () => {
  mockViewport(1200);
  const { services } = setup();
  renderPanel({ services });
  const meeting = started('meeting-names', MEET);
  const name = '<img src=x onerror=alert(1)>';
  push(services, [
    meeting,
    media(meeting, 1, true),
    next(
      meeting,
      2,
      'room.allowed',
      { via: 'chat', notAllowed: 2 },
      { name: { text: name, source: 'party', truncated: false } },
    ),
  ]);

  const room = screen.getByRole('region', { name: 'Meeting picture' });
  expect(within(room).getByText(name)).toBeTruthy();
  expect(room.querySelector('img[src="x"]')).toBeNull();
  expect(within(room).getByText('2 people have not allowed their video')).toBeTruthy();
});

it('S20.43 twenty meeting pictures keep at most two blob URLs alive at once', async () => {
  mockViewport(1200);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const alive = new Set<string>();
  let most = 0;
  let made = 0;
  vi.spyOn(URL, 'createObjectURL').mockImplementation(() => {
    const url = `blob:frame-${++made}`;
    alive.add(url);
    most = Math.max(most, alive.size);
    return url;
  });
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation((url) => {
    alive.delete(url);
  });
  const { services, frames } = setup();
  const { unmount } = renderPanel({ services });
  const meeting = started('meeting-frames', MEET);
  push(services, [meeting, media(meeting, 1, true)]);

  for (let tick = 0; frames() < 20 && tick < 40; tick++) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
  }
  expect(made).toBeGreaterThanOrEqual(20);
  expect(most).toBeLessThanOrEqual(2);
  unmount();
  expect(alive.size).toBe(0);
});

it('opening the collapsed column on a narrow screen starts the meeting picture', async () => {
  const { services, frames } = setup();
  renderPanel({ services });
  const meeting = started('meeting-narrow', MEET);
  push(services, [meeting, media(meeting, 1, true)]);

  const column = document.querySelector('details.media-column') as HTMLDetailsElement;
  expect(frames()).toBe(0);
  column.open = true;
  fireEvent(column, new Event('toggle'));
  expect(await within(column).findByAltText('The meeting now')).toBeTruthy();
});
