// S20.12, S20.13 (s20-voice-listen): a runtime that keeps its audio to itself says `voice:false` and the
// panel says "Not available for this call"; where the voice is offered, no audio element exists or plays
// until "Listen" is pressed, and "Stop" or leaving the screen ends it.
import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StreamEvent } from '../../src/api/events';
import { withPendingNotices } from '../../src/app/approvals';
import { VOICE_UNAVAILABLE } from '../../src/live/MediaColumn';
import { createFakeClient, defaultHandlers } from '../support/fake-client';
import { push, renderPanel } from '../support/live';
import { NO_FIT_MESSAGE } from '../support/recorded';
import { fakeServices } from '../support/render';

const CALL = NO_FIT_MESSAGE.filter((event) => event.seq <= 9 && event.type !== 'session.ended');

function media(voice: boolean): StreamEvent {
  const last = CALL.at(-1);
  if (!last) throw new Error('fixture changed');
  return { ...last, seq: 60, type: 'media.available', data: { camera: false, room: false, voice }, untrusted: {} };
}

// jsdom has no MediaSource: a small one that opens at once and takes every append.
class FakeSourceBuffer extends EventTarget {
  mode = 'segments';
  appended = 0;
  buffered = { length: 0, start: () => 0, end: () => 0 };
  appendBuffer() {
    this.appended += 1;
    queueMicrotask(() => this.dispatchEvent(new Event('updateend')));
  }
  remove() {
    queueMicrotask(() => this.dispatchEvent(new Event('updateend')));
  }
}
class FakeMediaSource extends EventTarget {
  static isTypeSupported = () => true;
  static last: FakeMediaSource | null = null;
  buffer = new FakeSourceBuffer();
  constructor() {
    super();
    FakeMediaSource.last = this;
    queueMicrotask(() => this.dispatchEvent(new Event('sourceopen')));
  }
  addSourceBuffer() {
    return this.buffer;
  }
}

const play = vi.fn(async () => undefined);
const pause = vi.fn();

beforeEach(() => {
  play.mockClear();
  pause.mockClear();
  FakeMediaSource.last = null;
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(play);
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(pause);
  vi.stubGlobal('MediaSource', FakeMediaSource);
  URL.createObjectURL = vi.fn(() => 'blob:voice');
  URL.revokeObjectURL = vi.fn();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** A live voice that sends one chunk and stays open until the reader cancels. */
function voiceStream() {
  const asked: string[] = [];
  const cancelled: string[] = [];
  const liveVoice = (sessionId: string) => {
    asked.push(sessionId);
    return {
      type: 'audio/webm;codecs=opus',
      body: new ReadableStream<Uint8Array<ArrayBuffer>>({
        start(controller) {
          controller.enqueue(new Uint8Array([0x1a, 0x45, 0xdf, 0xa3]));
        },
        cancel() {
          cancelled.push(sessionId);
        },
      }),
    };
  };
  const services = fakeServices({ client: createFakeClient(defaultHandlers(), { liveVoice }).client });
  return { services, asked, cancelled };
}

describe('S20 voice listen', () => {
  it('S20.12: voice:false says "Not available for this call" and offers no Listen', () => {
    const { services } = renderPanel();
    push(services, CALL);
    expect(screen.queryByRole('region', { name: 'Voice' })).toBeNull();

    push(services, [media(false)]);
    expect(screen.getByRole('region', { name: 'Voice' }).textContent).toBe(VOICE_UNAVAILABLE);
    expect(screen.queryByRole('button', { name: 'Listen' })).toBeNull();
    expect(document.querySelector('audio')).toBeNull();
  });

  it('S20.13: no audio element plays until Listen is pressed; Stop ends it', async () => {
    const { services, asked, cancelled } = voiceStream();
    renderPanel({ services });
    push(services, [...CALL, media(true)]);

    expect(screen.getByRole('button', { name: 'Listen' })).toBeTruthy();
    expect(document.querySelector('audio')).toBeNull();
    expect(play).not.toHaveBeenCalled();
    expect(asked).toEqual([]);

    await userEvent.click(screen.getByRole('button', { name: 'Listen' }));
    expect(document.querySelector('audio')).not.toBeNull();
    expect(play).toHaveBeenCalledTimes(1);
    const session = CALL[0]?.sessionId;
    await waitFor(() => expect(asked).toEqual([session]));
    await waitFor(() => expect(FakeMediaSource.last?.buffer.appended).toBe(1));
    expect(FakeMediaSource.last?.buffer.mode).toBe('sequence');

    await userEvent.click(screen.getByRole('button', { name: 'Stop' }));
    expect(document.querySelector('audio')).toBeNull();
    expect(pause).toHaveBeenCalled();
    await waitFor(() => expect(cancelled).toEqual([session]));
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:voice');
    expect(screen.getByRole('button', { name: 'Listen' })).toBeTruthy();
  });

  it('leaving the screen ends playback', async () => {
    const { services, cancelled } = voiceStream();
    const { unmount } = renderPanel({ services });
    push(services, [...CALL, media(true)]);
    await userEvent.click(screen.getByRole('button', { name: 'Listen' }));
    await waitFor(() => expect(FakeMediaSource.last?.buffer.appended).toBe(1));

    act(() => unmount());
    expect(pause).toHaveBeenCalled();
    await waitFor(() => expect(cancelled).toHaveLength(1));
  });

  it('the client the app uses, with approval notices, keeps the live media routes', () => {
    const { client } = createFakeClient();
    const wrapped = withPendingNotices(client, () => {});
    expect(wrapped.liveVoice).toBe(client.liveVoice);
    expect(wrapped.liveRoom).toBe(client.liveRoom);
    expect(wrapped.liveCamera).toBe(client.liveCamera);
  });
});
