// PANT-2851: the Google Meet joiner in attach mode, end to end in a real Chrome, against a fake meeting page
// served by the test. No Google page is ever opened: every request of the tab is answered by the test or
// refused, and the browser resolves no host name.
//
// The browser is the installed Google Chrome Stable or, where there is none, the installed Chromium: never
// a test build. PANT-3218: it draws on the separate display Cardea starts (gamescope headless or Xvfb), never on
// the operator's desktop, so it needs no CARDEA_DESKTOP_TESTS: nothing shows on any screen. It runs in its own
// scripts/verify step (display-chrome: scripts/test-display-chrome.mjs), one worker, after the desktop boundary
// test passed; that step sets CARDEA_DISPLAY_CHROME=1. Without it, or without a browser or a display program,
// the test is skipped with the reason printed.

import { spawnSync } from 'node:child_process';
import { accessSync, constants, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { delimiter, join } from 'node:path';
import type { TtsAdapter } from '@cardea/conversation';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  type AttachedChrome,
  attachChrome,
  OWNER_FILE,
  PORT_FILE,
  ProfileInUseError,
  proveDisplay,
} from '../../src/adapters/channel/meet-browser/attach.js';
import { profileOf } from '../../src/adapters/channel/meet-browser/chrome.js';
import {
  checkDisplay,
  createDisplay,
  DESKTOP_ENV,
  DESKTOP_ENV_PREFIX,
  DISPLAY_ENV_ALLOWLIST,
  type Display,
  hasVulkanDevice,
  type RunningDisplay,
} from '../../src/adapters/channel/meet-browser/display.js';
import { googleMeet } from '../../src/adapters/channel/meet-browser/google-meet.js';
import { createMeetBrowserJoiner, type JoinerClock } from '../../src/adapters/channel/meet-browser/joiner.js';
import { meetingDuplex } from '../../src/adapters/voice-runtime/gemini-live/meeting.js';
import type { MeetingUtterance, TextMeetingMedia } from '../../src/contracts/meeting.js';
import { startTextSession } from '../../src/meetings/text-session.js';
import { meetingClock } from '../meetings/rig.js';
import { toneWav } from '../support/fake-tts.js';
import { LIVE_CONTACT, liveRig } from '../support/gemini-live-rig.js';
import { testHomeRoot } from '../support/test-home.js';

function installed(): string | undefined {
  for (const name of ['google-chrome-stable', 'chromium', 'chromium-browser']) {
    for (const directory of process.env.PATH?.split(delimiter) ?? []) {
      if (!directory.startsWith('/') || directory.includes('ms-playwright')) continue;
      try {
        accessSync(join(directory, name), constants.X_OK);
        return join(directory, name);
      } catch {
        // Next.
      }
    }
  }
}
const browser = installed();
const AUTO = { choice: 'auto', existingOk: false } as const;
const displayHere = checkDisplay(AUTO, { env: process.env, vulkan: hasVulkanDevice(), existingOk: false });
const inStep = process.env.CARDEA_DISPLAY_CHROME === '1';
const skipped = !inStep
  ? 'it runs in the display-chrome step of scripts/verify (CARDEA_DISPLAY_CHROME=1)'
  : !browser
    ? 'no google-chrome-stable or chromium on PATH'
    : !displayHere.ok
      ? `no separate display: ${displayHere.reason} ${displayHere.fix}`
      : undefined;
if (skipped !== undefined) console.info(`meet-browser-attach-chrome: skipped, ${skipped}`);

// The display-chrome step found a browser and a display program; a test that then skips would pass unseen.
it.runIf(inStep && skipped !== undefined)('runs in the display-chrome step', () => {
  throw new Error(`the display-chrome step started this test, but it would skip: ${skipped}`);
});

/** The environment the kernel holds for process `pid`. */
function environOf(pid: number): Record<string, string> {
  return Object.fromEntries(
    readFileSync(`/proc/${pid}/environ`, 'utf8')
      .split('\0')
      .filter((entry) => entry.includes('='))
      .map((entry) => [entry.slice(0, entry.indexOf('=')), entry.slice(entry.indexOf('=') + 1)]),
  );
}

/** Whether a frame the model received is sound below the level Cardea counts as a voice. */
function silent(frame: Record<string, unknown>): boolean {
  const data = (frame.realtimeInput as { audio?: { data?: string } } | undefined)?.audio?.data;
  if (data === undefined) return false;
  const pcm = Buffer.from(data, 'base64');
  let sum = 0;
  for (let i = 0; i + 1 < pcm.length; i += 2) sum += pcm.readInt16LE(i) ** 2;
  return sum / (pcm.length / 2) < 520 ** 2;
}

const LINK = 'https://meet.google.com/abc-defg-hij';
const SAID = 'Could we meet on Friday morning?';

// Just enough of a meeting page for meet-page.ts: the same roles, names and caption classes.
const FIXTURE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Fixture meeting</title></head>
<body>
<main id="lobby">
  <button aria-label="Turn on microphone" id="lobby-mic">mic</button>
  <button id="knock">Ask to join</button>
</main>
<main id="room" hidden>
  <div class="uGOf1d">2</div>
  <button aria-label="Turn on microphone" id="mic">mic</button>
  <button aria-label="Turn on captions" id="cc">cc</button>
  <button id="hangup">Leave call</button>
  <div id="captions"></div>
</main>
<script>
  window.fixture = { tracks: [], left: false };
  // A second, local WebRTC participant. Its peer lives outside the top-level capture hook so
  // Cardea can never hear its own replies through the test participant's receiver.
  async function connectVisitor(mic) {
    const frame = document.body.appendChild(document.createElement('iframe'));
    const visitor = new frame.contentWindow.RTCPeerConnection();
    const desk = new RTCPeerConnection();
    const context = new AudioContext();
    await context.resume();
    const destination = context.createMediaStreamDestination();
    const source = context.createOscillator();
    const gain = context.createGain();
    gain.gain.value = 0;
    source.connect(gain).connect(destination);
    source.start();
    visitor.addTrack(destination.stream.getAudioTracks()[0], destination.stream);
    desk.addTrack(mic.getAudioTracks()[0], mic);
    const analyser = context.createAnalyser();
    analyser.smoothingTimeConstant = 0;
    const render = ({track}) => {
      const audio = document.body.appendChild(new Audio());
      audio.muted = true;
      audio.srcObject = new MediaStream([track]);
      audio.play();
    };
    visitor.addEventListener('track', render);
    visitor.ontrack = ({ track }) => {
      context.createMediaStreamSource(new MediaStream([track])).connect(analyser);
    };
    // No external ICE servers. Include the local candidates in each description.
    async function description(peer) {
      await peer.setLocalDescription();
      if (peer.iceGatheringState !== 'complete') await new Promise(resolve => {
        peer.onicegatheringstatechange = () => {
          if (peer.iceGatheringState === 'complete') resolve();
        };
      });
      return peer.localDescription;
    }
    await desk.setRemoteDescription(await description(visitor));
    await visitor.setRemoteDescription(await description(desk));
    window.fixture.sentAudio = async () => {
      const stats = await visitor.getStats();
      return [...stats.values()].some(s => s.type === 'media-source' && s.totalAudioEnergy > 0.01);
    };
    window.fixture.question = async (base64) => {
      const sound=context.createBufferSource();
      sound.buffer=await context.decodeAudioData(Uint8Array.from(atob(base64),c=>c.charCodeAt(0)).buffer);
      sound.connect(destination);
      await new Promise(resolve=>{ sound.onended=resolve; sound.start(); });
      return performance.now();
    };
    window.fixture.ask = (hz) => {
      source.frequency.value = hz;
      gain.gain.value = hz ? 0.3 : 0;
    };
    window.fixture.reply = () => {
      const bins = new Float32Array(analyser.frequencyBinCount);
      analyser.getFloatFrequencyData(bins);
      const peak = Math.max(...bins);
      return peak > -45 ? bins.indexOf(peak) * context.sampleRate / analyser.fftSize : 0;
    };
    window.fixture.close = () => {
      visitor.close();
      desk.close();
      context.close();
    };
  }
  const toggle = (button, on, off) => button.addEventListener('click', () => button.setAttribute('aria-label', off));
  toggle(document.getElementById('lobby-mic'), 'Turn on microphone', 'Turn off microphone');
  toggle(document.getElementById('mic'), 'Turn on microphone', 'Turn off microphone');
  document.getElementById('knock').addEventListener('click', async () => {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: true });
    await connectVisitor(stream);
    window.fixture.tracks = stream.getTracks().map((track) => track.kind).sort();
    setTimeout(() => {
      document.getElementById('lobby').hidden = true;
      document.getElementById('room').hidden = false;
    }, 500);
  });
  document.getElementById('cc').addEventListener('click', (event) => {
    event.target.setAttribute('aria-label', 'Turn off captions');
    setTimeout(() => {
      const row = document.createElement('div');
      row.className = 'nMcdL';
      const who = document.createElement('div');
      who.className = 'NWpY1d';
      who.textContent = 'Visitor';
      const what = document.createElement('div');
      what.className = 'ygicle';
      what.textContent = ${JSON.stringify(SAID)};
      row.append(who, what);
      document.getElementById('captions').append(row);
    }, 300);
  });
  document.getElementById('hangup').addEventListener('click', () => {
    window.fixture.close();
    window.fixture.left = true;
    document.getElementById('room').hidden = true;
  });
</script>
</body></html>`;

interface Fixture {
  tracks: string[];
  question(base64: string): Promise<number>;
  ask(hz: number): void;
  reply(): number;
  sentAudio(): Promise<boolean>;
}

const clock: JoinerClock = {
  now: Date.now,
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
};

/** The listening sockets on `port`, as the kernel lists them: [address in hex, ipv6]. */
function listeners(port: number): { address: string; v6: boolean }[] {
  const hex = port.toString(16).toUpperCase().padStart(4, '0');
  return ['/proc/net/tcp', '/proc/net/tcp6'].flatMap((file) =>
    (existsSync(file) ? readFileSync(file, 'utf8').split('\n').slice(1) : [])
      .map((line) => line.trim().split(/\s+/))
      .filter((cols) => cols[1]?.endsWith(`:${hex}`) && cols[3] === '0A')
      .map((cols) => ({ address: (cols[1] as string).split(':')[0] as string, v6: file.endsWith('6') })),
  );
}
const LOOPBACK_V4 = /^[0-9A-F]{6}7F$/; // 127.x.x.x, little-endian
const LOOPBACK_V6 = '00000000000000000000000001000000'; // ::1

const refused = (port: number) =>
  new Promise<boolean>((resolve) => {
    const socket = connect(port, '127.0.0.1');
    socket.once('connect', () => {
      socket.destroy();
      resolve(false);
    });
    socket.once('error', () => resolve(true));
  });

describe.skipIf(skipped !== undefined)(
  `on the separate display (PANT-3218)${skipped ? `, skipped: ${skipped}` : ''}`,
  () => {
    let display: Display;
    let running: RunningDisplay;
    beforeAll(async () => {
      display = createDisplay({ ...AUTO, env: process.env });
      running = await display.acquire();
    });
    afterAll(async () => display?.stop());

    it('proves the display by starting Chrome on it, as the joiner check does', async () => {
      expect(running.adapter === 'gamescope-headless' || running.adapter === 'xvfb').toBe(true);
      expect(await proveDisplay(browser as string, running.env)).toBe(true);
    });

    it('closes the Chrome a killed service left in the meeting, and no other (PANT-4247)', async ({
      onTestFinished,
    }) => {
      const dir = join(testHomeRoot(), 'left-behind');
      const opts = {
        binary: browser as string,
        env: running.env,
        ownedOnly: true,
        extraArgs: ['--disable-gpu', '--host-resolver-rules=MAP * ~NOTFOUND'],
      };
      const first = await attachChrome(dir, opts);
      onTestFinished(async () => first.close());
      // This service has it open: nobody takes it away.
      await expect(attachChrome(dir, opts)).rejects.toThrow(ProfileInUseError);

      const file = join(profileOf(dir), OWNER_FILE);
      const owner = JSON.parse(readFileSync(file, 'utf8')) as { path: string; pid: number };
      expect(owner.pid).toBe(process.pid);
      // A process that has ended: its number is nobody's now.
      const { pid } = spawnSync('true');
      writeFileSync(file, JSON.stringify({ path: '/devtools/browser/another-one', pid }));
      await expect(attachChrome(dir, opts)).rejects.toThrow(ProfileInUseError);
      writeFileSync(file, JSON.stringify({ path: owner.path, pid }));
      const second = await attachChrome(dir, opts);
      onTestFinished(async () => second.close());
      expect(second.started).toBe(true);
      expect(await refused(first.port)).toBe(second.port !== first.port);
      await second.close();
      expect(existsSync(file)).toBe(false);
    });

    it('hears a recorded question through WebRTC and returns checked Gemini PCM to the visitor', async ({
      onTestFinished,
    }) => {
      const dir = join(testHomeRoot(), 'gemini-meet');
      const chrome = await attachChrome(dir, {
        binary: browser as string,
        env: running.env,
        extraArgs: ['--disable-gpu', '--host-resolver-rules=MAP * ~NOTFOUND'],
      });
      onTestFinished(async () => chrome.close());
      await chrome.context.route('**/*', (route) =>
        route.request().url() === LINK ? route.fulfill({ contentType: 'text/html', body: FIXTURE }) : route.abort(),
      );
      const tone = (toneHz: number) => toneWav({ rate: 24000, channels: 1, float: false, toneHz }, 0.6);
      const joiner = createMeetBrowserJoiner({
        botUrl: 'http://127.0.0.1:8765',
        clock,
        meet: googleMeet(
          dir,
          async () => ({
            id: 'fixture',
            formats: ['wav'],
            maxChars: 4000,
            async speak() {
              return { audio: tone(400), format: 'wav' };
            },
          }),
          clock,
          async () => chrome,
          undefined,
          undefined,
          async () => 'realtime',
        ),
      });
      const result = await joiner.join({
        meetingId: 'fixture-gemini',
        target: { platform: 'google_meet', link: LINK, displayName: 'Desk' },
        signal: new AbortController().signal,
        onWaiting: vi.fn(),
      });
      if (result.state !== 'joined' || result.media.kind !== 'text') throw new Error('fixture join failed');
      const page = chrome.context.pages().find((tab) => tab.url() === LINK);
      if (!page) throw new Error('missing meeting tab');
      const fixture = await page.evaluateHandle(() => (globalThis as unknown as { fixture: Fixture }).fixture);
      const rig = await liveRig({ meeting: true, openingLine: 'AI desk here.' });
      const session = startTextSession({
        media: result.media,
        conversation: rig.conversation,
        contact: LIVE_CONTACT,
        timers: meetingClock(),
        duplex: meetingDuplex(rig.runtime, Date.now),
      });
      await session.announced;
      await rig.advance(60);
      const live = rig.fake.latest();
      expect(live.audioFrames()).toBe(0);
      // Synthetic meSpeak en-us recording of "Can you take a message?"
      const question = readFileSync(new URL('./gemini-live/question.wav', import.meta.url)).toString('base64');
      const end = await fixture.evaluate((f, data) => f.question(data), question);
      // The model answers once it has heard the question and the silence after it, as the real one does. On a
      // busy machine the last words arrive after the page has played them, and a reply made before that is
      // rightly dropped: the visitor is still talking.
      await expect
        .poll(() => live.audioFrames() > 10 && live.received.slice(-12).every(silent), {
          interval: 20,
          timeout: 10_000,
        })
        .toBe(true);
      live.hear('Can you take a message?');
      const data = Buffer.from(tone(900)).subarray(44).toString('base64');
      live.send({
        serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data } }] } },
      });
      await rig.advance(20);
      const start = Date.now();
      // The page itself notes when the reply is first heard: it lasts 0.6 s, which polling from here can miss.
      await fixture.evaluate((f) => {
        const page = globalThis as unknown as { firstHeard: number };
        page.firstHeard = 0;
        setInterval(() => {
          if (!page.firstHeard && Math.abs(f.reply() - 900) < 35) page.firstHeard = performance.now();
        }, 10);
      });
      const audible = () => page.evaluate(() => (globalThis as unknown as { firstHeard: number }).firstHeard);
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(await audible()).toBe(0);
      live.send({
        serverContent: {
          outputTranscription: { text: 'Yes, I can take a message.' },
          turnComplete: true,
          generationComplete: true,
        },
      });
      let received = 0;
      await expect
        .poll(
          async () => {
            await rig.advance(20);
            received = await audible();
            return received;
          },
          { interval: 20, timeout: 5000 },
        )
        .toBeGreaterThan(end);
      console.info(
        'Gemini fixture question end to first allowed audio at visitor (ms)',
        Math.round(received - end),
        'including 200 ms transcript delay. Model audio to visitor (ms)',
        Date.now() - start,
      );
      await session.end({ by: 'caller_hung_up' });
      await result.media.close();
      await joiner.dispose();
    });

    it('joins a fixture meeting through an attached real Chrome, hears, speaks and closes the port on leaving', async ({
      onTestFinished,
    }) => {
      const dir = join(testHomeRoot(), 'meet');
      let attached: AttachedChrome | undefined;
      onTestFinished(async () => attached?.close());
      const open = async (profile: string) => {
        attached = await attachChrome(profile, {
          binary: browser as string,
          env: running.env,
          // Test only: no host name resolves.
          extraArgs: ['--disable-gpu', '--host-resolver-rules=MAP * ~NOTFOUND'],
        });
        await attached.context.route('**/*', (route) => {
          const url = new URL(route.request().url());
          if (url.origin === 'https://meet.google.com' && url.pathname === '/abc-defg-hij') {
            return route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: FIXTURE });
          }
          return route.abort();
        });
        return attached;
      };
      const spoken: string[] = [];
      const voice: TtsAdapter = {
        id: 'fixture',
        formats: ['wav'],
        maxChars: 4000,
        async speak({ text }) {
          spoken.push(text);
          return { audio: toneWav({ rate: 24000, channels: 1, float: false, toneHz: 900 }, 0.7), format: 'wav' };
        },
      };
      // A deterministic recognizer at the provider boundary. Only the correct incoming PCM
      // can produce each turn. A caption, silence or our own 900 Hz reply cannot satisfy it.
      const frequencies = [400, 600, 750];
      let recognized = 0;
      let matched = 0;
      const joiner = createMeetBrowserJoiner({
        botUrl: 'http://127.0.0.1:8765',
        clock,
        meet: googleMeet(
          dir,
          async () => voice,
          clock,
          open,
          undefined,
          undefined,
          async () => (final) => ({
            push(samples) {
              const expected = frequencies[recognized];
              if (!expected) return;
              let crossings = 0;
              for (let i = 1; i < samples.length; i++) {
                if ((samples[i - 1] ?? 0) <= 0 && (samples[i] ?? 0) > 0) crossings++;
              }
              if (Math.max(...samples) > 2000 && Math.abs((crossings * 24000) / samples.length - expected) < 50) {
                if (++matched < 3) return;
                matched = 0;
                recognized++;
                final(`Question ${recognized}`);
              } else matched = 0;
            },
            close() {},
          }),
        ),
      });
      const onWaiting = vi.fn();

      const result = await joiner.join({
        meetingId: 'fixture-meeting',
        target: { platform: 'google_meet', link: LINK, displayName: 'Example Desk (AI assistant)' },
        signal: new AbortController().signal,
        onWaiting,
      });
      expect(result.state).toBe('joined');
      expect(onWaiting).toHaveBeenCalledOnce();
      const chrome = attached as AttachedChrome;
      expect(chrome.started).toBe(true);

      // Chrome runs on the separate display with the allowlisted environment, and nothing of the desktop.
      const environ = environOf(chrome.pid as number);
      expect(environ.DISPLAY).toBe(running.display);
      // Beyond the allowlist, only what Chrome's own launcher script (and its shell) sets for itself.
      // Arch's Chromium launcher sets the desktop entry name itself. It is not a display address.
      expect(running.env.CHROME_DESKTOP).toBeUndefined();
      if (environ.CHROME_DESKTOP)
        expect(environ.CHROME_DESKTOP).toMatch(/^(chromium|google-chrome)(-stable)?\.desktop$/);
      const launcher = [
        'CHROME_DESKTOP',
        'CHROME_WRAPPER',
        'CHROME_VERSION_EXTRA',
        'GNOME_DISABLE_CRASH_DIALOG',
        'PWD',
        'OLDPWD',
        'SHLVL',
        '_',
      ];
      expect(
        Object.keys(environ).filter((name) => ![...DISPLAY_ENV_ALLOWLIST, 'DISPLAY', ...launcher].includes(name)),
      ).toEqual([]);
      expect(
        Object.keys(environ).filter(
          (name) =>
            name !== 'DISPLAY' &&
            ((DESKTOP_ENV as readonly string[]).includes(name) || name.startsWith(DESKTOP_ENV_PREFIX)),
        ),
      ).toEqual([]);

      // The debugging port listens on loopback only.
      const sockets = listeners(chrome.port);
      expect(sockets.length).toBeGreaterThan(0);
      for (const { address, v6 } of sockets) {
        if (v6) expect(address).toBe(LOOPBACK_V6);
        else expect(address).toMatch(LOOPBACK_V4);
      }

      const page = chrome.context.pages().find((tab) => tab.url() === LINK);
      if (!page) throw new Error('the meeting tab is missing');
      // The page's own microphone and camera are the ones the meeting got. (navigator.webdriver is not
      // asserted: Chrome sets it on every page while a debugging port is open, with or without a client.)
      const fixture = await page.evaluateHandle(() => (globalThis as unknown as { fixture: Fixture }).fixture);
      expect(await fixture.evaluate((f) => f.tracks)).toEqual(['audio', 'video']);

      const media = (result as { media: TextMeetingMedia }).media;
      const heard = await new Promise<MeetingUtterance>((resolve) => media.onUtterance(resolve));
      expect(heard).toMatchObject({ speaker: 'Visitor', text: SAID });

      const turns: string[] = [];
      media.onUtterance((line) => turns.push(line.text));
      const fallback = vi.fn();
      const reply = () => fixture.evaluate((f) => f.reply());
      await fixture.evaluate((f) => f.ask(400));
      await expect.poll(() => fixture.evaluate((f) => f.sentAudio()), { timeout: 5000 }).toBe(true);
      expect(recognized).toBe(0);
      media.listen?.(() => false, fallback);
      for (const [i, hz] of frequencies.entries()) {
        await fixture.evaluate((f, frequency) => f.ask(frequency), hz);
        await expect.poll(() => turns[i], { timeout: 5000 }).toBe(`Question ${i + 1}`);
        await fixture.evaluate((f) => f.ask(0));
        await expect.poll(reply).toBe(0);
        const playing = media.speak(`Answer ${i + 1}`);
        await expect
          .poll(async () => Math.abs((await reply()) - 900), { interval: 25, timeout: 3000 })
          .toBeLessThan(35);
        await playing;
      }
      expect(turns).toEqual(['Question 1', 'Question 2', 'Question 3']);
      expect(spoken).toEqual(['Answer 1', 'Answer 2', 'Answer 3']);
      expect(fallback).not.toHaveBeenCalled();

      await media.close();
      await joiner.dispose();
      // Leaving closed that Chrome, and its port with it.
      expect(await refused(chrome.port)).toBe(true);
      expect(listeners(chrome.port)).toEqual([]);
      expect(existsSync(join(profileOf(dir), PORT_FILE))).toBe(false);
    });
  },
);
