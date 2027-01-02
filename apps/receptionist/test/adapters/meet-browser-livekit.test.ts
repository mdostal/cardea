// s1-livekit-meetings: a Google Meet heard and spoken through LiveKit (`speech: voice_runtime`).
// LK-M1 the page publishes what the other people say, never its own output; LK-M2 the room loop stays
// under full-scale agent speech and the voice is never turned down; LK-M3 takeover quiets one meeting.
// LK-M4 (`speech: captions` unchanged) is meet-browser-chrome-join.test.ts.
import type { TtsAdapter } from '@cardea/conversation';
import type { BrowserContext } from 'playwright-core';
import { afterEach, expect, it, vi } from 'vitest';
import { type GoogleMeetLiveKitRoom, googleMeet } from '../../src/adapters/channel/meet-browser/google-meet.js';
import { createMeetBrowserJoiner } from '../../src/adapters/channel/meet-browser/joiner.js';
import {
  installVoice,
  snapshot,
  VOICE_LEAD_SECONDS,
  VOICE_METER_MS,
} from '../../src/adapters/channel/meet-browser/meet-page.js';
import type { MeetingStateSignal } from '../../src/contracts/meeting.js';
import { MEETING_ID, meetingClock, meetingRig, SCOPE, settle } from '../meetings/rig.js';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const target = { platform: 'google_meet' as const, link: 'https://meet.google.com/abc-defg-hij' };

type Node = { name: string; connect: ReturnType<typeof vi.fn>; disconnect: ReturnType<typeof vi.fn> };

/** A Meet tab with LiveKit: every audio node it makes, by name, and what was published. */
function liveKitPage() {
  const nodes: (Node & Record<string, unknown>)[] = [];
  const node = <T extends object>(name: string, extra: T) => {
    const made = { name, connect: vi.fn(), disconnect: vi.fn(), ...extra };
    nodes.push(made);
    return made;
  };
  const tracks = { output: { id: 'output' }, heard: { id: 'heard' }, tap: { id: 'tap' } };
  let destinations = 0;
  let level = 0;
  const handlers = new Map<string, (...args: unknown[]) => void>();
  const published: unknown[] = [];
  const room = {
    on: (event: string, cb: (...args: unknown[]) => void) => void handlers.set(event, cb),
    connect: vi.fn(async () => {}),
    disconnect: vi.fn(async () => {}),
    localParticipant: { publishTrack: vi.fn(async (track: unknown) => void published.push(track)) },
  };
  const client = {
    Room: vi.fn(function Room() {
      return room;
    }),
    RoomEvent: { TrackSubscribed: 'subscribed', TrackUnsubscribed: 'unsubscribed' },
    Track: { Kind: { Audio: 'audio' }, Source: { Microphone: 'microphone' } },
  };
  const peerListeners: ((event: { track: { kind: string } }) => void)[] = [];
  class Peer {
    addEventListener(_: string, cb: (event: { track: { kind: string } }) => void) {
      peerListeners.push(cb);
    }
  }
  const meetContext = { createMediaStreamDestination: () => ({ stream: { id: 'meet-decoder' } }) };
  class Worklet {
    connect = vi.fn();
    numberOfOutputs = 3;
    constructor(
      public context: unknown,
      public name: string,
    ) {}
  }
  const top = {
    LivekitClient: client,
    RTCPeerConnection: Peer,
    AudioWorkletNode: Worklet,
  } as unknown as {
    LivekitClient: typeof client;
    RTCPeerConnection: typeof Peer;
    AudioWorkletNode: typeof Worklet;
    cardeaVoice: {
      startVoiceCopy(): void;
      stopVoiceCopy(): void;
      liveKit(join: { serverUrl: string; accessToken: string }): Promise<void>;
      leaveLiveKit(): Promise<void>;
      roomSound(encoded: string): Promise<void>;
    };
  };
  vi.stubGlobal('window', Object.assign(top, { top }));
  vi.stubGlobal('location', { origin: 'https://meet.google.com' });
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: vi.fn() } });
  vi.stubGlobal('document', {});
  vi.stubGlobal(
    'MediaStream',
    class {
      constructor(public tracks: unknown[]) {}
    },
  );
  vi.stubGlobal(
    'Audio',
    class {
      muted = false;
      srcObject: unknown;
      play = async () => {};
      pause = vi.fn();
    },
  );
  vi.stubGlobal(
    'AudioContext',
    class {
      createMediaStreamDestination = () => {
        const track = [tracks.output, tracks.heard, tracks.tap][destinations++];
        if (!track) throw new Error('Unexpected audio destination');
        return node(track.id, { stream: { clone: vi.fn(), getTracks: () => [track] } });
      };
      createAnalyser = () =>
        node('analyser', {
          fftSize: 0,
          getByteTimeDomainData: vi.fn(),
          getFloatTimeDomainData: (into: Float32Array) => into.fill(level),
        });
      createGain = () => node('gain', { gain: { value: 1 } });
      createDelay = () => node('delay', { delayTime: { value: 0 } });
      createMediaStreamSource = (stream: unknown) => node('source', { stream });
      async resume() {}
      // The home loop at its level: a quarter of full scale.
      decodeAudioData = async () => ({ numberOfChannels: 1, getChannelData: () => Float32Array.of(0, -0.25) });
      createBufferSource = () => node('loop', { start: vi.fn(), stop: vi.fn(), loop: false });
    },
  );
  installVoice({ frames: [], liveKit: true } as never);
  const named = (name: string) => nodes.filter((one) => one.name === name);
  const into = (target: unknown) => nodes.filter((one) => one.connect.mock.calls.some(([to]) => to === target));
  return {
    top,
    room,
    handlers,
    published,
    tracks,
    named,
    into,
    peerListeners,
    meetContext,
    setLevel: (next: number) => {
      level = next;
    },
  };
}

it('starts one operator encoder only with a bridge and stops it without polling', () => {
  vi.useFakeTimers();
  const start = vi.fn();
  const stop = vi.fn();
  vi.stubGlobal(
    'MediaRecorder',
    class {
      static isTypeSupported = () => true;
      start = start;
      stop = stop;
    },
  );
  const page = liveKitPage();
  const voice = page.top.cardeaVoice;
  voice.startVoiceCopy();
  expect(page.named('tap')).toHaveLength(0);
  expect(vi.getTimerCount()).toBe(0);
  Object.assign(page.top, { cardeaVoiceCopy: vi.fn() });
  voice.startVoiceCopy();
  voice.startVoiceCopy();
  expect(page.named('tap')).toHaveLength(1);
  expect(start).toHaveBeenCalledExactlyOnceWith(500);
  voice.stopVoiceCopy();
  expect(stop).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

it('LK-M1 publishes the other participants’ audio to the room, never the bot’s own output', async () => {
  const page = liveKitPage();
  const [output, heard] = [page.named('output')[0], page.named('heard')[0]];
  // Meet's peer connection, opened before the room: its audio is heard.
  const meetPeer = new page.top.RTCPeerConnection();
  void meetPeer;
  page.peerListeners[0]?.({ track: { kind: 'audio' } });
  // Meet's decoder: its output is heard too.
  new page.top.AudioWorkletNode(page.meetContext, 'neteq-processor');
  await page.top.cardeaVoice.liveKit({ serverUrl: 'ws://127.0.0.1:7880', accessToken: 'token' });
  expect(page.room.connect).toHaveBeenCalledWith('ws://127.0.0.1:7880', 'token');
  expect(page.published).toEqual([page.tracks.heard]);
  expect(page.room.localParticipant.publishTrack).toHaveBeenCalledWith(page.tracks.heard, {
    name: 'caller',
    source: 'microphone',
  });
  // LiveKit's own peer connections, opened after the join, are never tapped.
  new page.top.RTCPeerConnection();
  expect(page.peerListeners).toHaveLength(1);
  // The agent plays into the bot's microphone and never into what is published.
  page.handlers.get('subscribed')?.({ kind: 'audio', mediaStreamTrack: { id: 'agent' } }, {}, { isAgent: true });
  // Anybody else's track in the room is not played.
  page.handlers.get('subscribed')?.({ kind: 'audio', mediaStreamTrack: { id: 'other' } }, {}, { isAgent: false });
  const playing = (id: string) =>
    page.named('source').filter((one) => (one.stream as { tracks?: { id?: string }[] }).tracks?.[0]?.id === id);
  expect(playing('agent')).toHaveLength(1);
  expect(playing('other')).toHaveLength(0);
  expect(page.into(output).map((one) => one.name)).toEqual(['gain']);
  const fed = page.into(heard);
  // Into what is published: Meet's peer tracks (through their gain) and Meet's decoder.
  expect(fed.map((one) => one.name).sort()).toEqual(['gain', 'source', 'source', 'source']);
  expect(fed.find((one) => one.name === 'source')?.stream).toEqual({ id: 'meet-decoder' });
  for (const one of fed) expect(page.into(one).every((from) => from.name === 'source')).toBe(true);
  expect(page.into(page.into(output)[0]).map((one) => one.name)).toEqual(['delay']);
  await page.top.cardeaVoice.leaveLiveKit();
  expect(page.room.disconnect).toHaveBeenCalledOnce();
});

it('LK-M2 keeps the room loop under full-scale agent speech with the voice at gain 1', async () => {
  vi.useFakeTimers();
  const page = liveKitPage();
  await page.top.cardeaVoice.roomSound(btoa('loop'));
  const [loopGain] = page.named('gain').filter((gain) => page.into(gain).some((from) => from.name === 'loop'));
  expect(loopGain?.gain).toEqual({ value: 1 });
  await page.top.cardeaVoice.liveKit({ serverUrl: 'ws://127.0.0.1:7880', accessToken: 'token' });
  page.setLevel(1);
  const agentTrack = { id: 'agent' };
  page.handlers.get('subscribed')?.({ kind: 'audio', mediaStreamTrack: agentTrack }, {}, { isAgent: true });
  const [delay] = page.named('delay');
  const voiceGain = page.named('gain').find((gain) => page.into(gain).includes(delay as never));
  // Metered before it plays: the loop is down before the word reaches the meeting.
  expect((delay?.delayTime as { value: number } | undefined)?.value).toBe(VOICE_LEAD_SECONDS);
  expect(VOICE_LEAD_SECONDS * 1000).toBeGreaterThanOrEqual(VOICE_METER_MS);
  const loop = loopGain?.gain as { value: number };
  const voice = voiceGain?.gain as { value: number };
  expect(voice.value).toBe(1);
  expect(loop.value).toBe(0);
  expect(1 * voice.value + 0.25 * loop.value).toBeLessThanOrEqual(1);
  // Half-scale speech leaves the loop at full level; the held peak lets it come back only after the hold.
  page.setLevel(0.5);
  vi.advanceTimersByTime(VOICE_METER_MS);
  expect(loop.value).toBe(0);
  vi.advanceTimersByTime(200);
  expect(loop.value).toBe(1);
  expect(0.5 * voice.value + 0.25 * loop.value).toBeLessThanOrEqual(1);
  page.setLevel(0.9);
  vi.advanceTimersByTime(VOICE_METER_MS);
  expect(loop.value).toBeCloseTo(0.4);
  // The meter reads float samples: the voice that plays is the one it measured.
  expect(Math.fround(0.9) * voice.value + 0.25 * loop.value).toBeLessThanOrEqual(1);
  // The agent's track goes: the loop is back at its level.
  page.handlers.get('unsubscribed')?.({ kind: 'audio', mediaStreamTrack: agentTrack });
  expect(loop.value).toBe(1);
  expect(voice.value).toBe(1);
});

/** One receptionist's Meet on LiveKit, with the page's voice object stood in for. */
function liveKitBrowser(count = 2) {
  const spoken: string[] = [];
  const clock = meetingClock();
  const calls: string[] = [];
  const voice: TtsAdapter = {
    id: 'fake',
    formats: ['wav'],
    maxChars: 4000,
    speak: async ({ text }) => {
      spoken.push(text);
      return { audio: Buffer.from(text), format: 'wav' };
    },
  };
  const none = { first: () => none, or: () => none, isVisible: async () => false, waitFor: async () => {} };
  const some = {
    ...none,
    isVisible: async () => true,
    click: async () => {},
    innerText: async () => 'Join now',
    first: () => some,
    or: () => some,
  };
  const page = {
    getByRole: (_: string, o: { name: RegExp }) =>
      ['Leave call', 'Join now', 'Turn on captions'].some((x) => o.name.test(x)) ? some : none,
    getByText: () => none,
    addInitScript: vi.fn(),
    goto: vi.fn(),
    url: () => target.link,
    async evaluate(fn: (data?: unknown) => unknown, data?: unknown) {
      const cardeaVoice = {
        roomSound: async (encoded: string) => void calls.push(`on:${Buffer.from(encoded, 'base64').toString()}`),
        stopRoomSound: () => void calls.push('off'),
        liveKit: async (join: { accessToken: string }) => void calls.push(`join:${join.accessToken}`),
        leaveLiveKit: async () => void calls.push('leave'),
        stop: () => {},
        play: async () => {},
      };
      vi.stubGlobal('window', { cardeaVoice });
      try {
        return fn === snapshot ? { count, captions: [] } : await fn(data);
      } finally {
        vi.unstubAllGlobals();
      }
    },
  };
  const attached: string[] = [];
  const room = {
    join: { serverUrl: 'ws://127.0.0.1:7880', accessToken: `token-${Math.random()}` },
    attach: vi.fn(async (conversation: { sessionId: string }) => void attached.push(conversation.sessionId)),
    speak: vi.fn(async () => {}),
    onState: (_: (signal: MeetingStateSignal) => void) => {},
    close: vi.fn(async () => {}),
  } satisfies GoogleMeetLiveKitRoom;
  const open = vi.fn(async () => ({ close: async () => {}, newPage: async () => page }) as unknown as BrowserContext);
  const meet = googleMeet(
    '/desk',
    async () => voice,
    clock,
    open,
    undefined,
    { resolve: () => Buffer.from('loop') },
    undefined,
    undefined,
    undefined,
    { client: '/livekit-client.umd.js', open: async () => room },
  );
  const joiner = createMeetBrowserJoiner({ botUrl: 'http://127.0.0.1:8765', clock, meet });
  return {
    calls,
    joiner,
    room,
    attached,
    page,
    spoken,
    clock,
    arrive() {
      count += 1;
    },
  };
}

it('LK-M3 taking over meeting A on LiveKit pauses only A’s loop, and release brings it back', async () => {
  const a = liveKitBrowser();
  const b = liveKitBrowser();
  const id = 'channel.meet-browser';
  const first = meetingRig([{ id, joiner: a.joiner }]);
  const second = meetingRig([{ id, joiner: b.joiner }], { events: first.bus, host: first.fake.host });
  const runA = first.runner.start({ meetingId: MEETING_ID, source: { eventUid: 'a' }, target });
  await settle();
  const runB = second.runner.start({ meetingId: 'meeting-0000-0002', source: { eventUid: 'b' }, target });
  await settle();
  expect(first.fake.conversations).toHaveLength(2);
  // Each meeting joined its own room and runs its conversation there.
  expect(a.page.addInitScript).toHaveBeenCalledWith({ path: '/livekit-client.umd.js' });
  expect(a.calls).toEqual([`join:${a.room.join.accessToken}`, 'on:loop']);
  expect(b.calls).toEqual([`join:${b.room.join.accessToken}`, 'on:loop']);
  expect(a.attached).toEqual([first.fake.conversations[0]?.sessionId]);
  expect(b.attached).toEqual([first.fake.conversations[1]?.sessionId]);
  const takeover = (index: number, action: 'take' | 'release') =>
    first.bus.publish({
      scopeId: SCOPE,
      sessionId: first.fake.conversations[index]?.sessionId ?? '',
      channel: { id, kind: 'live' },
      type: 'takeover.state',
      data: { action, mode: action === 'take' ? 'operator' : 'model', operatorSessionId: 'operator' },
    });
  takeover(0, 'take');
  await settle();
  expect(a.calls.slice(2)).toEqual(['off']);
  expect(b.calls.slice(2)).toEqual([]);
  takeover(0, 'release');
  await settle();
  expect(a.calls.slice(2)).toEqual(['off', 'on:loop']);
  expect(b.calls.slice(2)).toEqual([]);
  await runA.leave('handed_over');
  await runB.leave('handed_over');
  expect(a.room.close).toHaveBeenCalled();
  expect(b.room.close).toHaveBeenCalled();
  await a.joiner.dispose();
  await b.joiner.dispose();
});

it('waits for a guest and discloses notes before attaching the LiveKit worker', async () => {
  const browser = liveKitBrowser(1);
  const rig = meetingRig([{ id: 'channel.meet-browser', joiner: browser.joiner }], { clock: browser.clock });
  const run = rig.runner.start({ meetingId: MEETING_ID, source: { eventUid: 'welcome' }, target });
  try {
    await settle();
    expect(browser.spoken).toEqual([]);
    expect(browser.attached).toEqual([]);
    browser.arrive();
    // This room counts the guest without naming them, so the runner first waits a moment for a name, and the first
    // guest into an empty room is given a moment to arrive (PANT-4924).
    for (let i = 0; i < 30 && browser.spoken.length === 0; i++) {
      browser.clock.elapse(200);
      await settle();
    }
    expect(browser.spoken[0]).toContain('take notes');
    expect(browser.room.attach).toHaveBeenCalledWith(expect.objectContaining({ openingLine: '' }), expect.anything());
  } finally {
    await run.leave('operator');
    await browser.joiner.dispose();
  }
});
