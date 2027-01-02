import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TtsAdapter } from '@cardea/conversation';
import type { BrowserContext } from 'playwright-core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  loadMeetCamera,
  loadMeetCameraConfig,
  MEET_CAMERA_FPS,
  MEET_CAMERA_HEIGHT,
  MEET_CAMERA_WIDTH,
  type MeetCameraConfig,
} from '../../src/adapters/channel/meet-browser/camera.js';
import { googleMeet } from '../../src/adapters/channel/meet-browser/google-meet.js';
import { createMeetBrowserJoiner } from '../../src/adapters/channel/meet-browser/joiner.js';
import { installVoice, snapshot } from '../../src/adapters/channel/meet-browser/meet-page.js';
import { MeetBrowserSettingsSchema } from '../../src/adapters/channel/meet-browser/settings.js';
import { defaultCharacterDir } from '../../src/character/default.js';
import { CHARACTER_DEFAULT_BACKGROUND, type CharacterState } from '../../src/character/format.js';
import {
  LIVE_FACE_BUDGET_MS,
  LIVE_FACE_COOLDOWN_MS,
  LIVE_FACE_MAX_FALLBACKS,
  LIVE_FACE_TEST_MODEL_ENV,
  liveFaceKitScript,
} from '../../src/character/live-face/index.js';
import { importCharacterFromFolder } from '../../src/character/store.js';
import { resolveHome } from '../../src/home/resolve.js';
import { MEETING_ID, meetingClock, meetingRig, settle } from '../meetings/rig.js';
import { faceModelBytes } from '../support/face-model.js';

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
    // The quarter-size copy for the operator's live view (S20) is a canvas of its own.
    const copyCanvas = { width: 0, height: 0, getContext: vi.fn(() => ctx2d), toDataURL: vi.fn(() => 'data:') };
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
    vi.stubGlobal('document', { createElement: vi.fn().mockReturnValueOnce(canvas).mockReturnValueOnce(copyCanvas) });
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
    expect([copyCanvas.width, copyCanvas.height]).toEqual([320, 180]);

    const combined = (await mediaDevices.getUserMedia({ audio: true, video: true })) as { getTracks(): unknown[] };
    expect(combined.getTracks()).toEqual([audioTrack, videoTrack]);

    const videoOnly = (await mediaDevices.getUserMedia({ video: true })) as { id: string };
    expect(videoOnly.id).toBe('video-clone');

    // Playing TTS connects the analyser; a still portrait is drawn as it is (PANT-4924): full frame, with no
    // painted mouth, blink bar, rings or status badge, only the quiet sign with the name.
    const playing = top.cardeaVoice.play('AQID');
    await vi.advanceTimersByTimeAsync(100);
    expect(source.connect).toHaveBeenCalledWith(analyser);
    expect(ellipse).not.toHaveBeenCalled();
    expect(ctx2d.stroke).not.toHaveBeenCalled();
    expect(fillRect).not.toHaveBeenCalledWith(32, 32, 440, 104);
    expect(fillRect).not.toHaveBeenCalledWith(MEET_CAMERA_WIDTH / 2 - 70, MEET_CAMERA_HEIGHT / 2 - 40, 140, 8);
    // The 512x512 portrait covers the 1280x720 frame, the same place on every frame however loud the voice.
    const portraits = drawImage.mock.calls.filter((call) => call.length === 5 && call[3] === 1280);
    expect(portraits.length).toBeGreaterThan(1);
    for (const call of portraits) expect(call.slice(1)).toEqual([0, -112, 1280, 1280]);
    const texts = ctx2d.fillText.mock.calls.map(([text]) => text);
    expect(texts).toContain('Iris');
    expect(texts).toContain('Example Concierge');
    expect(texts).not.toContain('Speaking');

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
    const pictures: unknown[] = [];
    const page = {
      getByRole: (_: string, opts: { name: RegExp }) => locator(opts.name),
      getByText: locator,
      addInitScript: vi.fn(),
      // The first load times out, as on a busy machine: the join tries once more (PANT-3314).
      goto: vi.fn().mockRejectedValueOnce(new Error('Timeout 30000ms exceeded.')),
      url: () => 'https://meet.google.com/abc-defg-hij',
      async evaluate(fn: unknown, arg?: unknown) {
        if (fn === snapshot) return { count: 2, captions: [] };
        if (typeof arg === 'object' && arg !== null && 'states' in arg) pictures.push(arg);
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
      background: '#111827',
      states: {},
      displayName: 'Example Desk (AI assistant)',
    });
    // The pictures are megabytes: in every frame's script they kept Meet from opening (PANT-3314).
    expect(pictures).toEqual([{ background: '#111827', states: cameraConfig.states, layers: undefined }]);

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

describe('Google Meet live face camera (PANT-3170)', () => {
  function home(model?: Uint8Array) {
    const dir = mkdtempSync(join(tmpdir(), 'cardea-meet-face-'));
    tempDirs.push(dir);
    mkdirSync(join(dir, 'receptionists'), { recursive: true });
    const source = join(dir, 'source');
    cpSync(defaultCharacterDir(), source, { recursive: true });
    if (model) {
      writeFileSync(join(source, 'head.glb'), model);
      const yaml = readFileSync(join(source, 'character.yaml'), 'utf8');
      writeFileSync(join(source, 'character.yaml'), `${yaml}models:\n  - format: glb\n    path: head.glb\n`);
    }
    const resolved = resolveHome({ env: { CARDEA_HOME: dir } });
    expect(
      importCharacterFromFolder(resolved, 'studio', source, { adapter: 'character.local', source: 'test' }).ok,
    ).toBe(true);
    return { home: resolved, dir };
  }

  it('is off unless the joiner asks for it: meet_camera is stills by default', () => {
    expect(MeetBrowserSettingsSchema.parse({}).meet_camera).toBe('stills');
    expect(MeetBrowserSettingsSchema.parse({ meet_camera: 'character.live-face' }).meet_camera).toBe(
      'character.live-face',
    );
    expect(MeetBrowserSettingsSchema.safeParse({ meet_camera: 'video' }).success).toBe(false);
  });

  it("adds the character's model to the stills for character.live-face, and only then", () => {
    const { home: h } = home(faceModelBytes());
    expect(loadMeetCamera(h, 'studio', '2d')?.liveFace).toBeUndefined();
    const camera = loadMeetCamera(h, 'studio', '3d', () => {}, {});
    expect(camera?.states.idle).toMatch(/^data:image\//);
    expect(camera?.liveFace).toMatchObject({ controls: { aa: expect.anything() } });
    expect(camera?.liveFace).not.toHaveProperty('notice');
  });

  it('stays on the stills, saying why, when there is no model to draw', () => {
    const { home: h, dir } = home();
    const reasons: string[] = [];
    const camera = loadMeetCamera(h, 'studio', '3d', (r) => reasons.push(r), {});
    expect(camera?.liveFace).toBeUndefined();
    expect(camera?.states.idle).toBeDefined();
    expect(reasons).toEqual(['the face has no 3D model']);
    // The test model stands in, and says so on the camera.
    writeFileSync(join(dir, 'test.glb'), faceModelBytes());
    const test = loadMeetCamera(h, 'studio', '3d', () => {}, {
      [LIVE_FACE_TEST_MODEL_ENV]: join(dir, 'test.glb'),
    });
    expect(test?.liveFace).toMatchObject({ notice: 'Test model, not the character' });
  });

  it('gives the Meet page the face kit, the 15 fps budget and then the model', async () => {
    const { home: h } = home(faceModelBytes());
    const camera = loadMeetCamera(h, 'studio', '3d', () => {}, {});
    expect(camera?.liveFace).toBeDefined();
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
    const calls: string[] = [];
    const loaded: unknown[] = [];
    const page = {
      getByRole: (_: string, opts: { name: RegExp }) => locator(opts.name),
      getByText: locator,
      addInitScript: vi.fn(async (script: unknown) => {
        calls.push(script === installVoice ? 'installVoice' : 'kit');
      }),
      goto: vi.fn(async () => {
        calls.push('goto');
      }),
      url: () => 'https://meet.google.com/abc-defg-hij',
      async evaluate(fn: unknown, arg?: unknown) {
        if (fn === snapshot) return { count: 2, captions: [] };
        if (arg === camera?.liveFace) {
          calls.push('loadFace');
          loaded.push(arg);
        }
        return true;
      },
    };
    const close = vi.fn(async () => {});
    const open = vi.fn(async () => ({ close, newPage: async () => page }) as unknown as BrowserContext);
    const meet = googleMeet('/desk', async () => voice, clock, open, { resolveCamera: () => camera });
    const joiner = createMeetBrowserJoiner({ botUrl: 'http://127.0.0.1:8765', clock, meet });
    const rig = meetingRig([{ id: 'channel.meet-browser', joiner }]);
    const run = rig.runner.start({
      meetingId: MEETING_ID,
      source: { eventUid: 'example' },
      target: { platform: 'google_meet', link: 'https://meet.google.com/abc-defg-hij', displayName: 'Example Desk' },
    });
    await settle();

    expect(page.addInitScript).toHaveBeenNthCalledWith(1, { content: liveFaceKitScript() });
    const { liveFace: _, layers: _layers, ...stills } = camera ?? { background: '', states: {} };
    expect(page.addInitScript).toHaveBeenNthCalledWith(2, installVoice, {
      ...stills,
      background: stills.background.startsWith('data:') ? CHARACTER_DEFAULT_BACKGROUND : stills.background,
      states: {},
      displayName: 'Example Desk (AI assistant)',
      faceBudget: {
        budgetMs: LIVE_FACE_BUDGET_MS,
        cooldownMs: LIVE_FACE_COOLDOWN_MS,
        maxFallbacks: LIVE_FACE_MAX_FALLBACKS,
      },
    });
    // The model is too large for every frame's init script: it goes to the open tab once, after it loads.
    expect(calls.slice(0, 4)).toEqual(['kit', 'installVoice', 'goto', 'loadFace']);
    expect(loaded).toHaveLength(1);

    await run.leave('operator');
    await joiner.dispose();
  });
});
