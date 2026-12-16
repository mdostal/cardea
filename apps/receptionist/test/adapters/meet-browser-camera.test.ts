import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TtsAdapter } from '@cardea/conversation';
import type { BrowserContext } from 'playwright-core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  loadMeetCameraConfig,
  MEET_CAMERA_FPS,
  MEET_CAMERA_HEIGHT,
  MEET_CAMERA_WIDTH,
  type MeetCameraConfig,
} from '../../src/adapters/channel/meet-browser/camera.js';
import { googleMeet } from '../../src/adapters/channel/meet-browser/google-meet.js';
import { createMeetBrowserJoiner } from '../../src/adapters/channel/meet-browser/joiner.js';
import { installVoice, snapshot } from '../../src/adapters/channel/meet-browser/meet-page.js';
import { defaultCharacterDir } from '../../src/character/default.js';
import type { CharacterState } from '../../src/character/format.js';
import { importCharacterFromFolder } from '../../src/character/store.js';
import { resolveHome } from '../../src/home/resolve.js';
import { MEETING_ID, meetingClock, meetingRig, settle } from '../meetings/rig.js';

const tempDirs: string[] = [];

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('Google Meet 2D canvas character camera (S9.40, S9.41)', () => {
  it('S9.40 loads validated character assets as data URIs and serves a 1280x720 15fps 2D canvas track from getUserMedia', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cardea-meet-cam-'));
    tempDirs.push(dir);
    mkdirSync(join(dir, 'receptionists'), { recursive: true });
    const home = resolveHome({ env: { CARDEA_HOME: dir } });
    const imported = importCharacterFromFolder(home, 'studio', defaultCharacterDir(), {
      adapter: 'character.local',
      source: 'default',
    });
    expect(imported.ok).toBe(true);

    const config = loadMeetCameraConfig(home, 'studio');
    expect(config).toBeDefined();
    expect(config?.states.idle).toMatch(/^data:image\/(?:png|jpeg|webp);base64,/);

    vi.useFakeTimers();
    const audioTrack = { kind: 'audio', id: 'voice-track' };
    const videoTrack = { kind: 'video', id: 'canvas-track' };
    const audioStream = {
      clone: vi.fn(() => ({ getTracks: () => [audioTrack], id: 'audio-clone' })),
      getTracks: () => [audioTrack],
    };
    const videoStream = {
      clone: vi.fn(() => ({ getTracks: () => [videoTrack], id: 'video-clone' })),
      getTracks: () => [videoTrack],
    };
    const fillRect = vi.fn();
    const drawImage = vi.fn();
    const ellipse = vi.fn();
    const ctx2d = {
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 0,
      fillRect,
      drawImage,
      fillText: vi.fn(),
      beginPath: vi.fn(),
      arc: vi.fn(),
      ellipse,
      fill: vi.fn(),
      stroke: vi.fn(),
    };
    const canvas = {
      width: 0,
      height: 0,
      getContext: vi.fn(() => ctx2d),
      captureStream: vi.fn(() => videoStream),
    };
    const analyser = {
      fftSize: 0,
      getByteTimeDomainData: vi.fn((arr: Uint8Array) => {
        arr.fill(200);
      }),
    };
    const source = { connect: vi.fn(), start: vi.fn(), disconnect: vi.fn(), onended: vi.fn() };
    const mediaDevices = { getUserMedia: vi.fn() };
    const top = {} as {
      cardeaVoice: { play(encoded: string): Promise<void>; stop(): void };
      cardeaCamera: { setState(state: string): void; state(): string; stop(): void };
    };

    vi.stubGlobal('window', Object.assign(top, { top }));
    vi.stubGlobal('location', { origin: 'https://meet.google.com' });
    vi.stubGlobal('navigator', { mediaDevices });
    vi.stubGlobal('document', { createElement: vi.fn(() => canvas) });
    vi.stubGlobal(
      'MediaStream',
      class {
        tracks: unknown[];
        constructor(tracks: unknown[] = []) {
          this.tracks = tracks;
        }
        getTracks() {
          return this.tracks;
        }
      },
    );
    vi.stubGlobal(
      'AudioContext',
      class {
        createMediaStreamDestination() {
          return { stream: audioStream };
        }
        createAnalyser() {
          return analyser;
        }
        async resume() {}
        async decodeAudioData(data: ArrayBuffer) {
          return data;
        }
        createBufferSource() {
          return source;
        }
      },
    );

    vi.stubGlobal(
      'Image',
      class {
        complete = true;
        naturalWidth = 512;
        naturalHeight = 512;
      },
    );
    if (!config) throw new Error('Missing camera fixture');
    installVoice({ ...config, displayName: 'Iris · Example Concierge' });
    expect(canvas.width).toBe(MEET_CAMERA_WIDTH);
    expect(canvas.height).toBe(MEET_CAMERA_HEIGHT);
    expect(canvas.getContext).toHaveBeenCalledWith('2d', { alpha: false });
    expect(canvas.captureStream).toHaveBeenCalledWith(MEET_CAMERA_FPS);

    const combined = (await mediaDevices.getUserMedia({ audio: true, video: true })) as { getTracks(): unknown[] };
    expect(combined.getTracks()).toEqual([audioTrack, videoTrack]);

    const videoOnly = (await mediaDevices.getUserMedia({ video: true })) as { id: string };
    expect(videoOnly.id).toBe('video-clone');

    // Playing TTS connects the analyser and drives the mouth ellipse on the 15fps tick.
    const playing = top.cardeaVoice.play('AQID');
    await vi.advanceTimersByTimeAsync(100);
    expect(source.connect).toHaveBeenCalledWith(analyser);
    expect(ellipse).toHaveBeenCalled();
    expect(drawImage).toHaveBeenCalled();
    expect(ctx2d.fillText.mock.calls.map(([text]) => text)).toEqual([
      'Iris',
      'Example Concierge',
      'Iris',
      'Example Concierge',
    ]);

    top.cardeaCamera.setState('speaking');
    expect(top.cardeaCamera.state()).toBe('speaking');
    source.onended();
    await playing;
    top.cardeaCamera.stop();
  });

  it('S9.41 forwards character.state transitions (listening, thinking, speaking) to the Meet page camera in order', async () => {
    const clock = meetingClock();
    const cameraStates: CharacterState[] = [];
    const subscribers = new Set<(state: CharacterState) => void>();
    const unsubscribe = vi.fn(() => subscribers.clear());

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
    const cameraConfig: MeetCameraConfig = {
      background: '#111827',
      states: { idle: 'data:image/png;base64,iVBORw0KGgo=' },
    };
    const page = {
      getByRole: (_: string, opts: { name: RegExp }) => locator(opts.name),
      getByText: locator,
      addInitScript: vi.fn(),
      goto: vi.fn(),
      url: () => 'https://meet.google.com/abc-defg-hij',
      async evaluate(fn: unknown, arg?: unknown) {
        if (fn === snapshot) return { count: 2, captions: [] };
        if (typeof arg === 'string' && ['listening', 'thinking', 'speaking', 'idle', 'goodbye'].includes(arg)) {
          cameraStates.push(arg as CharacterState);
        }
        return true;
      },
    };
    const close = vi.fn(async () => {});
    const open = vi.fn(async () => ({ close, newPage: async () => page }) as unknown as BrowserContext);
    const meet = googleMeet('/desk', async () => voice, clock, open, {
      resolveCamera: () => cameraConfig,
      subscribeState: (fn) => {
        subscribers.add(fn);
        return unsubscribe;
      },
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
    expect(page.addInitScript).toHaveBeenCalledWith(installVoice, {
      ...cameraConfig,
      displayName: 'Example Desk (AI assistant)',
    });

    for (const next of ['listening', 'thinking', 'speaking'] as const) {
      for (const fn of subscribers) fn(next);
    }
    await settle();
    expect(cameraStates).toEqual(['listening', 'thinking', 'speaking']);

    await run.leave('operator');
    await joiner.dispose();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });
});
