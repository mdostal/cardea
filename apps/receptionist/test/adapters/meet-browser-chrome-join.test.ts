import type { TtsAdapter } from '@cardea/conversation';
import type { BrowserContext } from 'playwright-core';
import { afterEach, expect, it, vi } from 'vitest';
import { googleMeet } from '../../src/adapters/channel/meet-browser/google-meet.js';
import { createMeetBrowserJoiner } from '../../src/adapters/channel/meet-browser/joiner.js';
import { installVoice, snapshot } from '../../src/adapters/channel/meet-browser/meet-page.js';
import { MEETING_ID, meetingClock, meetingRig, settle } from '../meetings/rig.js';

const target = {
  platform: 'google_meet' as const,
  link: 'https://meet.google.com/abc-defg-hij?authuser=1',
  displayName: 'Example Desk',
};
function harness(label: string, hold = false) {
  const clock = meetingClock();
  const clicks: string[] = [];
  const spoken: string[] = [];
  const audio: string[] = [];
  const voice: TtsAdapter = {
    id: 'fake',
    formats: ['wav'],
    maxChars: 4000,
    async speak({ text }) {
      spoken.push(text);
      return { audio: Buffer.from(text), format: 'wav' };
    },
  };
  let release!: () => void;
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  const close = vi.fn(async () => release());
  const locator = (name: RegExp) => ({
    first() {
      return this;
    },
    or() {
      return this;
    },
    async isVisible() {
      return ['Leave call', label, 'Turn on captions'].some((x) => name.test(x));
    },
    async click() {
      clicks.push([label, 'Leave call', 'Turn on captions'].find((x) => name.test(x)) ?? 'unexpected');
    },
    async innerText() {
      return label;
    },
    async waitFor() {
      if (hold && name.test('Leave call')) await waiting;
    },
  });
  const page = {
    getByRole: (_: string, opts: { name: RegExp }) => locator(opts.name),
    getByText: locator,
    addInitScript: vi.fn(),
    goto: vi.fn(),
    url: () => target.link,
    async evaluate(fn: unknown, data?: string) {
      if (data) audio.push(Buffer.from(data, 'base64').toString());
      if (fn === snapshot)
        return {
          count: 2,
          captions: [
            { id: 1, speaker: 'You', text: 'Hello' },
            { id: 2, speaker: 'Visitor', text: 'Any appointments?' },
          ],
        };
      return true;
    },
  };
  const open = vi.fn(async () => ({ close, newPage: async () => page }) as unknown as BrowserContext);
  const meet = googleMeet('/desk', async () => voice, clock, open);
  const joiner = createMeetBrowserJoiner({ botUrl: 'http://127.0.0.1:8765', clock, meet });
  return { page, clock, joiner, clicks, spoken, audio, close, open };
}

it.each(['Join now', 'Ask to join'])('S10.02 handles %s through the real meeting runner', async (label) => {
  const h = harness(label);
  const rig = meetingRig([{ id: 'channel.meet-browser', joiner: h.joiner }]);
  const run = rig.runner.start({ meetingId: MEETING_ID, source: { eventUid: 'example' }, target });
  await settle();
  expect(h.page.addInitScript).toHaveBeenCalledWith(installVoice);
  expect(h.page.goto.mock.calls[0]?.[0]).toBe(target.link.split('?')[0]);
  expect(h.spoken[0]).toMatch(/AI assistant/);
  for (let n = 0; n < 6; n++) {
    h.clock.elapse(200);
    await settle();
  }
  expect(rig.fake.modelCalls()).toBe(1);
  expect(h.spoken[1]).toBe('Noted.');
  expect(h.audio).toEqual(h.spoken);
  await run.leave('handed_over');
  await h.joiner.dispose();
  expect(h.clicks).toEqual([label, 'Turn on captions', 'Leave call']);
  expect(h.close).toHaveBeenCalledTimes(1);
  expect(h.clock.pending()).toBe(0);
  expect(rig.events.map((e) => e.data.state)).toEqual([
    'joining',
    ...(label === 'Join now' ? [] : ['waiting']),
    'in_meeting',
    'left',
  ]);
  expect(JSON.stringify([rig.events, rig.logs])).not.toContain('Any appointments?');
});

it('caps the wait at five minutes and refuses foreign links before opening Chrome', async () => {
  const h = harness('Ask to join', true);
  const req = { meetingId: MEETING_ID, target, signal: new AbortController().signal, onWaiting: vi.fn() };
  expect(await h.joiner.join({ ...req, target: { ...target, link: 'https://other.example/abc-defg-hij' } })).toEqual({
    state: 'failed',
    reason: 'bad_target',
  });
  expect(h.open).not.toHaveBeenCalled();
  const result = h.joiner.join(req);
  await settle();
  h.clock.elapse(299999);
  expect(h.close).not.toHaveBeenCalled();
  h.clock.elapse(1);
  expect(await result).toEqual({ state: 'refused', reason: 'not_admitted' });
  expect(h.close).toHaveBeenCalledTimes(1);
});

it('asks for human sign-in instead of joining as a guest or following a redirect', async () => {
  const h = harness('Join now');
  h.page.url = () => 'https://accounts.example/login';
  const result = await h.joiner.join({
    meetingId: MEETING_ID,
    target,
    signal: new AbortController().signal,
    onWaiting: vi.fn(),
  });
  expect(result).toEqual({ state: 'refused', reason: 'sign_in_required' });
  expect(h.clicks).toEqual([]);
  expect(h.close).toHaveBeenCalledOnce();
});

afterEach(() => vi.unstubAllGlobals());
it('substitutes a clone of the WebAudio output and never opens a camera', async () => {
  const stream = { clone: vi.fn(() => ({ id: 'voice' })) };
  const mediaDevices = { getUserMedia: vi.fn() };
  const top = {} as { cardeaVoice: { play(encoded: string): Promise<void> } };
  const destination = { stream };
  const source = { connect: vi.fn(), start: vi.fn(), disconnect: vi.fn(), onended: vi.fn() };
  const decode = vi.fn(async (data: ArrayBuffer) => data);
  vi.stubGlobal('window', Object.assign(top, { top }));
  vi.stubGlobal('location', { origin: 'https://meet.google.com' });
  vi.stubGlobal('navigator', { mediaDevices });
  vi.stubGlobal(
    'AudioContext',
    class {
      createMediaStreamDestination() {
        return destination;
      }
      async resume() {}
      decodeAudioData = decode;
      createBufferSource() {
        return source;
      }
    },
  );
  installVoice();
  expect(await mediaDevices.getUserMedia({ audio: true, video: true })).toEqual({ id: 'voice' });
  const done = top.cardeaVoice.play('AQID');
  await settle();
  expect(new Uint8Array(decode.mock.calls[0]?.[0] as ArrayBuffer)).toEqual(new Uint8Array([1, 2, 3]));
  expect(source.connect).toHaveBeenCalledWith(destination);
  expect(source.start).toHaveBeenCalledOnce();
  source.onended();
  await done;
  expect(source.disconnect).toHaveBeenCalledOnce();
  await expect(mediaDevices.getUserMedia({ video: true })).rejects.toThrow('No camera');
});
