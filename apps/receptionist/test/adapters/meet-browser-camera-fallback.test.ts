import type { TtsAdapter } from '@cardea/conversation';
import type { BrowserContext } from 'playwright-core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { googleMeet } from '../../src/adapters/channel/meet-browser/google-meet.js';
import { createMeetBrowserJoiner } from '../../src/adapters/channel/meet-browser/joiner.js';
import { installVoice, snapshot } from '../../src/adapters/channel/meet-browser/meet-page.js';
import { MEETING_ID, meetingClock, meetingRig, settle } from '../meetings/rig.js';

afterEach(() => vi.unstubAllGlobals());

describe('Google Meet camera-off fallback (S9.42)', () => {
  it('S9.42 falls back to camera off when 2D canvas or captureStream is unavailable and never opens a physical camera', async () => {
    const audioStream = { clone: vi.fn(() => ({ id: 'voice-only' })) };
    const mediaDevices = { getUserMedia: vi.fn() };
    const top = {} as { cardeaVoice?: unknown; cardeaCamera?: unknown };

    vi.stubGlobal('window', Object.assign(top, { top }));
    vi.stubGlobal('location', { origin: 'https://meet.google.com' });
    vi.stubGlobal('navigator', { mediaDevices });
    vi.stubGlobal('document', {
      createElement: vi.fn(() => ({
        width: 0,
        height: 0,
        getContext: () => null,
      })),
    });
    vi.stubGlobal(
      'AudioContext',
      class {
        createMediaStreamDestination() {
          return { stream: audioStream };
        }
        async resume() {}
        async decodeAudioData(data: ArrayBuffer) {
          return data;
        }
        createBufferSource() {
          return { connect: vi.fn(), start: vi.fn(), disconnect: vi.fn(), onended: vi.fn() };
        }
      },
    );

    installVoice({
      background: '#111827',
      states: { idle: 'data:image/png;base64,iVBORw0KGgo=' },
    });

    expect(top.cardeaCamera).toBeUndefined();
    expect(await mediaDevices.getUserMedia({ audio: true, video: true })).toEqual({ id: 'voice-only' });
    await expect(mediaDevices.getUserMedia({ video: true })).rejects.toThrow('No camera');
  });

  it('S9.42 completes a Google Meet session normally when no character is installed', async () => {
    const clock = meetingClock();
    const voice: TtsAdapter = {
      id: 'fake',
      formats: ['wav'],
      maxChars: 4000,
      async speak({ text }) {
        return { audio: Buffer.from(text), format: 'wav' };
      },
    };
    const locator = (name: RegExp) => ({
      first() {
        return this;
      },
      or() {
        return this;
      },
      async isVisible() {
        return ['Leave call', 'Join now', 'Turn on captions'].some((x) => name.test(x));
      },
      async click() {},
      async innerText() {
        return 'Join now';
      },
      async waitFor() {},
    });
    const page = {
      getByRole: (_: string, opts: { name: RegExp }) => locator(opts.name),
      getByText: locator,
      addInitScript: vi.fn(),
      goto: vi.fn(),
      url: () => 'https://meet.google.com/abc-defg-hij',
      async evaluate(fn: unknown) {
        if (fn === snapshot) return { count: 2, captions: [] };
        return true;
      },
    };
    const close = vi.fn(async () => {});
    const open = vi.fn(async () => ({ close, newPage: async () => page }) as unknown as BrowserContext);
    const meet = googleMeet('/desk', async () => voice, clock, open, {
      resolveCamera: () => undefined,
    });
    const joiner = createMeetBrowserJoiner({ botUrl: 'http://127.0.0.1:8765', clock, meet });
    const rig = meetingRig([{ id: 'channel.meet-browser', joiner }]);

    const run = rig.runner.start({
      meetingId: MEETING_ID,
      source: { eventUid: 'example' },
      target: {
        platform: 'google_meet',
        link: 'https://meet.google.com/abc-defg-hij',
        displayName: 'Example Desk',
      },
    });
    await settle();
    expect(page.addInitScript).toHaveBeenCalledWith(
      installVoice,
      expect.objectContaining({ displayName: 'Example Desk (AI assistant)', states: {} }),
    );

    await run.leave('operator');
    await joiner.dispose();
    expect(close).toHaveBeenCalledTimes(1);
    expect(rig.events.map((e) => e.data.state)).toEqual(['joining', 'in_meeting', 'left']);
  });
});
