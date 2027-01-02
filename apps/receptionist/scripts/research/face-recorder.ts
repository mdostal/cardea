// Sees a face as the other guest in a meeting does (PANT-4482). The joiner's own page scripts draw a character on
// a fake Meet page served here; its camera and voice go over a local WebRTC connection to a second page, and what
// arrives there is recorded. No Google page is loaded, nothing opens on the desktop and nothing is heard. By hand:
//
//   npx tsx apps/receptionist/scripts/research/face-recorder.ts --character <folder> --script <plan.json> --out <folder>
//       [--face 3d|2d|picture] [--graphics hidden|chip|software] [--clean] [--as-written] [--name 'Robin · Front desk'] [--only <seconds>]
//
// The plan is a list of steps in order: {"state": "listening"}, {"wait": 1.5}, {"say": "line.wav"} (the assistant's
// recorded voice, relative to the plan; the next step waits until it ends), {"guest": "question.wav"} (the other
// person, mixed into the recording but never sent to the assistant's page) and {"busy": 1.2} (the assistant's page is
// kept from drawing in time for so long, to see the still picture come and go). --graphics hidden runs an ordinary
// Chromium on the joiner's own separate display, as a meeting does; chip runs a headless one on the graphics chip;
// software draws without a chip. --as-written shows the name as the operator's own label, --clean no label at all.
//
// Written: face.webm, face.mp4 and stills/*.png (with ffmpeg), sheet.png (a picture every few seconds, labelled with
// the state) and numbers.json: the frames that arrived, their size, the cores Chrome used, the graphics it named,
// and how much of the picture moved each second, by part of the tile.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { type BrowserContext, chromium } from 'playwright-core';
import { loadMeetCamera } from '../../src/adapters/channel/meet-browser/camera.js';
import { createDisplay } from '../../src/adapters/channel/meet-browser/display.js';
import { installVoice } from '../../src/adapters/channel/meet-browser/meet-page.js';
import {
  LIVE_FACE_BUDGET_MS,
  LIVE_FACE_COOLDOWN_MS,
  LIVE_FACE_MAX_FALLBACKS,
  liveFaceKitScript,
} from '../../src/character/live-face/index.js';
import { importCharacterFromFolder } from '../../src/character/store.js';
import type { HomePath } from '../../src/home/resolve.js';

type Step = { state: string } | { wait: number } | { busy: number } | { say: string } | { guest: string };

const { values } = parseArgs({
  options: {
    character: { type: 'string' },
    script: { type: 'string' },
    out: { type: 'string' },
    face: { type: 'string', default: '3d' },
    graphics: { type: 'string', default: 'hidden' },
    name: { type: 'string', default: 'Robin · Front desk' },
    'as-written': { type: 'boolean', default: false },
    clean: { type: 'boolean', default: false },
    only: { type: 'string' },
  },
});
if (!values.character || !values.script || !values.out) {
  console.error('usage: face-recorder.ts --character <folder> --script <plan.json> --out <folder>');
  process.exit(2);
}
const plan = JSON.parse(readFileSync(values.script, 'utf8')) as Step[];
const planDir = dirname(resolve(values.script));
const out = resolve(values.out);
mkdirSync(join(out, 'stills'), { recursive: true });
const work = mkdtempSync(join(out, 'work-'));
process.on('exit', () => rmSync(work, { recursive: true, force: true }));
const SLUG = 'recorded';
const LINK = 'https://meet.google.com/abc-defg-hij';
const wav = (file: string) => readFileSync(resolve(planDir, file)).toString('base64');
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

const home = join(work, 'home') as HomePath;
mkdirSync(join(home, 'receptionists', SLUG), { recursive: true, mode: 0o700 });
const installed = importCharacterFromFolder(home, SLUG, resolve(values.character), {
  adapter: 'character.local',
  source: 'recorder',
});
if (!installed.ok) throw new Error(`the character cannot be read: ${JSON.stringify(installed).slice(0, 400)}`);
const camera = loadMeetCamera(home, SLUG, values.face as '3d', (why) => console.error(`stills only: ${why}`), {});
if (!camera) throw new Error('the character has no picture for the camera');
const { liveFace, ...rest } = camera;
if (values.clean) delete rest.cues;

/** Processor seconds used so far by the process `pid` and all under it. */
function cpuSeconds(pid: number): number {
  const kids = new Map<number, number[]>();
  const used = new Map<number, number>();
  for (const dir of readdirSync('/proc')) {
    if (!/^\d+$/.test(dir)) continue;
    try {
      const stat = readFileSync(`/proc/${dir}/stat`, 'utf8');
      const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
      kids.set(Number(fields[1]), [...(kids.get(Number(fields[1])) ?? []), Number(dir)]);
      used.set(Number(dir), Number(fields[11]) + Number(fields[12]));
    } catch {
      // It ended meanwhile.
    }
  }
  const sum = (at: number): number => (used.get(at) ?? 0) + (kids.get(at) ?? []).reduce((n, kid) => n + sum(kid), 0);
  return sum(pid) / 100;
}
function browserPid(profile: string): number | undefined {
  for (const dir of readdirSync('/proc')) {
    if (!/^\d+$/.test(dir)) continue;
    try {
      const line = readFileSync(`/proc/${dir}/cmdline`, 'utf8');
      if (line.includes(profile) && !line.includes('--type=') && /chrom/.test(line)) return Number(dir);
    } catch {
      // It ended meanwhile.
    }
  }
}

const SENDER = '<!doctype html><video id="v" autoplay muted playsinline></video>';
const GUEST = '<!doctype html><body style="margin:0;background:#000"><video id="v" autoplay muted playsinline></video>';

const profile = join(work, 'profile');
const software = values.graphics === 'software';
const hidden = values.graphics === 'hidden';
const display = hidden ? createDisplay({ choice: 'auto', existingOk: false }) : undefined;
let context: BrowserContext | undefined;
try {
  const shown = await display?.acquire();
  context = await chromium.launchPersistentContext(profile, {
    headless: !hidden,
    ...(process.env.CARDEA_MEET_TEST_CHROMIUM ? { executablePath: process.env.CARDEA_MEET_TEST_CHROMIUM } : {}),
    ...(shown ? { env: shown.env as Record<string, string>, ignoreDefaultArgs: ['--disable-gpu'] } : {}),
    args: [
      '--mute-audio',
      '--autoplay-policy=no-user-gesture-required',
      '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding',
      '--disable-backgrounding-occluded-windows',
      ...(hidden ? ['--ozone-platform=x11'] : []),
      ...(software ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : []),
      ...(values.graphics === 'chip'
        ? ['--use-angle=vulkan', '--enable-features=Vulkan', '--ignore-gpu-blocklist']
        : []),
    ],
  });
  await context.route('**/*', (route) => {
    const url = route.request().url();
    if (url === LINK) return route.fulfill({ contentType: 'text/html', body: SENDER });
    if (url === 'https://guest.test/') return route.fulfill({ contentType: 'text/html', body: GUEST });
    return route.abort();
  });
  const sender = context.pages()[0] ?? (await context.newPage());
  // tsx compiles with esbuild's keepNames: functions sent to the page as source call its `__name` helper.
  await sender.addInitScript({ content: 'globalThis.__name = (fn) => fn;' });
  await sender.addInitScript({ content: liveFaceKitScript() });
  await sender.addInitScript(installVoice, {
    ...rest,
    ...(values.clean ? {} : { displayName: values.name }),
    ...(values['as-written'] ? { asWritten: true } : {}),
    faceBudget: {
      budgetMs: LIVE_FACE_BUDGET_MS,
      cooldownMs: LIVE_FACE_COOLDOWN_MS,
      maxFallbacks: LIVE_FACE_MAX_FALLBACKS,
    },
  } as Parameters<typeof installVoice>[0]);
  await sender.goto(LINK);
  const guest = await context.newPage();
  await guest.goto('https://guest.test/');
  // The pages run plain script text: this project has no DOM types.
  const run = <T>(page: typeof sender, script: string, arg?: unknown): Promise<T> =>
    page.evaluate(`(${script})(${JSON.stringify(arg) ?? ''})`) as Promise<T>;

  const loaded = await run<boolean>(
    sender,
    `async (model) => {
      const stream = window.sent = await navigator.mediaDevices.getUserMedia({ audio: true, video: true });
      return model ? window.cardeaCamera.loadFace(model) : true;
    }`,
    liveFace ?? null,
  );
  if (!loaded) throw new Error('the page could not draw the model (no WebGL?)');

  // One connection each way of the page, offers and answers carried by this script.
  const WAIT = `(pc) => new Promise((done) => {
    const check = () => pc.iceGatheringState === 'complete' && done();
    pc.addEventListener('icegatheringstatechange', check); check();
  })`;
  const offer = await run<string>(
    sender,
    `async () => {
      const pc = window.pc = new RTCPeerConnection();
      for (const track of window.sent.getTracks()) {
        const sender = pc.addTrack(track, window.sent);
        if (track.kind === 'video') {
          const p = sender.getParameters(); p.degradationPreference = 'maintain-resolution';
          if (p.encodings[0]) p.encodings[0].maxBitrate = 4000000;
          await sender.setParameters(p).catch(() => {});
        }
      }
      await pc.setLocalDescription(await pc.createOffer());
      await (${WAIT})(pc);
      return pc.localDescription.sdp;
    }`,
  );
  const answer = await run<string>(
    guest,
    `async (sdp) => {
      const pc = window.pc = new RTCPeerConnection();
      const video = document.getElementById('v');
      const context = window.audio = new AudioContext();
      const mix = window.mix = context.createMediaStreamDestination();
      window.got = new Promise((done) => {
        const tracks = [];
        pc.ontrack = (e) => { tracks.push(e.track); if (tracks.length === 2) done(tracks); };
      });
      await pc.setRemoteDescription({ type: 'offer', sdp });
      await pc.setLocalDescription(await pc.createAnswer());
      await (${WAIT})(pc);
      void window.got.then((tracks) => {
        const voice = new MediaStream(tracks.filter((t) => t.kind === 'audio'));
        // Chrome only lets a received voice into an audio graph while an element plays it.
        const sink = new Audio(); sink.srcObject = voice; sink.muted = true; void sink.play();
        context.createMediaStreamSource(voice).connect(mix);
        video.srcObject = new MediaStream(tracks.filter((t) => t.kind === 'video'));
        void video.play();
      });
      return pc.localDescription.sdp;
    }`,
    offer,
  );
  await run(sender, `(sdp) => window.pc.setRemoteDescription({ type: 'answer', sdp })`, answer);
  // The connection finds its rate in the first seconds; the recording starts after that.
  await pause(5000);

  const received = () =>
    run<{ frames: number; width: number; height: number }>(
      guest,
      `async () => { let r = {}; (await window.pc.getStats()).forEach((s) => {
        if (s.type === 'inbound-rtp' && s.kind === 'video') r = { frames: s.framesDecoded, width: s.frameWidth, height: s.frameHeight };
      }); return r; }`,
    );
  const graphics = await run<string>(
    sender,
    `() => { const gl = document.createElement('canvas').getContext('webgl2'); if (!gl) return 'no WebGL';
      const named = gl.getExtension('WEBGL_debug_renderer_info');
      return gl.getParameter(named ? named.UNMASKED_RENDERER_WEBGL : gl.RENDERER); }`,
  );
  await run(
    guest,
    `() => {
      const video = document.getElementById('v');
      const stream = new MediaStream([...video.srcObject.getVideoTracks(), ...window.mix.stream.getAudioTracks()]);
      const recorder = window.recorder = new MediaRecorder(stream, { mimeType: 'video/webm;codecs=vp9,opus', videoBitsPerSecond: 9000000 });
      window.chunks = [];
      recorder.ondataavailable = (e) => window.chunks.push(e.data);
      recorder.start(1000);
      // What moved, by part of the tile: read at 320x180 from every frame that arrives.
      const small = document.createElement('canvas'); small.width = 320; small.height = 180;
      const ctx = small.getContext('2d', { willReadFrequently: true });
      let before; window.moved = []; const t0 = performance.now();
      const look = () => {
        ctx.drawImage(video, 0, 0, 320, 180);
        const now = ctx.getImageData(0, 0, 320, 180).data;
        if (before) {
          const cells = new Array(12).fill(0);
          for (let y = 0; y < 180; y += 1) for (let x = 0; x < 320; x += 1) {
            const i = (y * 320 + x) * 4;
            if (Math.abs(now[i] - before[i]) + Math.abs(now[i + 1] - before[i + 1]) + Math.abs(now[i + 2] - before[i + 2]) > 36)
              cells[Math.floor(y / 60) * 4 + Math.floor(x / 80)] += 1;
          }
          window.moved.push([performance.now() - t0, ...cells]);
        }
        before = now;
        video.requestVideoFrameCallback(look);
      };
      video.requestVideoFrameCallback(look);
    }`,
  );
  const began = Date.now();
  const pid = browserPid(profile);
  const cpuBefore = pid ? cpuSeconds(pid) : 0;
  const before = await received();
  const states: { at: number; state: string }[] = [];
  const limit = values.only ? Number(values.only) * 1000 : Infinity;
  for (const step of plan) {
    if (Date.now() - began > limit) break;
    if ('state' in step) {
      states.push({ at: (Date.now() - began) / 1000, state: step.state });
      await run(sender, '(state) => window.cardeaCamera.setState(state)', step.state);
    } else if ('wait' in step) await pause(step.wait * 1000);
    else if ('busy' in step)
      await run(
        sender,
        `async (ms) => { for (const end = performance.now() + ms; performance.now() < end;) {
          for (const t = performance.now(); performance.now() - t < 180;); await new Promise((next) => setTimeout(next, 5)); } }`,
        step.busy * 1000,
      );
    else if ('say' in step) await run(sender, '(sound) => window.cardeaVoice.play(sound)', wav(step.say));
    else
      await run(
        guest,
        `async (sound) => {
          const buffer = await window.audio.decodeAudioData(Uint8Array.from(atob(sound), (c) => c.charCodeAt(0)).buffer);
          const node = window.audio.createBufferSource(); node.buffer = buffer; node.connect(window.mix);
          await new Promise((done) => { node.onended = done; node.start(); });
        }`,
        wav(step.guest),
      );
  }
  const after = await received();
  const seconds = (Date.now() - began) / 1000;
  const cores = pid ? (cpuSeconds(pid) - cpuBefore) / seconds : undefined;
  const budget = await run<unknown>(sender, '() => window.cardeaCamera.liveFace()');
  const encoded = await run<string>(
    guest,
    `() => new Promise((done) => {
      window.recorder.onstop = () => { const r = new FileReader(); r.onload = () => done(r.result.split(',')[1]);
        r.readAsDataURL(new Blob(window.chunks)); };
      window.recorder.stop();
    })`,
  );
  writeFileSync(join(out, 'face.webm'), Buffer.from(encoded, 'base64'));
  const moved = await run<number[][]>(guest, '() => window.moved');
  // The share of the tile's twelfth that changed clearly from one frame to the next, averaged over each second.
  const perSecond: Record<string, number[]> = {};
  for (const [at = 0, ...cells] of moved) {
    const second = String(Math.floor(at / 1000));
    const list = perSecond[second] ?? new Array<number>(13).fill(0);
    perSecond[second] = list;
    list[0] = (list[0] ?? 0) + 1;
    cells.forEach((n, i) => {
      list[i + 1] = (list[i + 1] ?? 0) + n;
    });
  }
  const movement = Object.entries(perSecond).map(([second, [frames = 1, ...cells]]) => ({
    second: Number(second),
    cells: cells.map((n) => Math.round((n / frames / 4800) * 1000) / 10),
  }));
  const numbers = {
    face: values.face,
    graphics,
    display: shown?.adapter ?? 'headless',
    seconds: Math.round(seconds * 10) / 10,
    framesPerSecond: Math.round(((after.frames - before.frames) / seconds) * 10) / 10,
    size: `${after.width}x${after.height}`,
    cores: cores === undefined ? undefined : Math.round(cores * 100) / 100,
    camera: budget,
    states,
    movement,
  };
  writeFileSync(join(out, 'numbers.json'), `${JSON.stringify(numbers, null, 1)}\n`);
  const { movement: _m, states: _s, camera: _c, ...short } = numbers;
  console.log(JSON.stringify(short));

  const ffmpeg = (...args: string[]) => {
    const done = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], { encoding: 'utf8' });
    if (done.status !== 0) console.error(`ffmpeg: ${done.error?.message ?? done.stderr.slice(0, 400)}`);
  };
  const webm = join(out, 'face.webm');
  ffmpeg(
    '-i',
    webm,
    '-r',
    '30',
    '-c:v',
    'libx264',
    '-threads',
    '4',
    '-preset',
    'fast',
    '-crf',
    '18',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    '-b:a',
    '160k',
    '-movflags',
    '+faststart',
    join(out, 'face.mp4'),
  );
  const every = Math.max(1, seconds / 20);
  for (const file of readdirSync(join(out, 'stills'))) if (/^\d+\.png$/.test(file)) rmSync(join(out, 'stills', file));
  ffmpeg('-i', webm, '-vf', `fps=1/${every.toFixed(3)}`, join(out, 'stills', '%02d.png'));
  ffmpeg(
    '-i',
    webm,
    '-vf',
    `fps=1/${every.toFixed(3)},scale=480:-1,tile=4x5:padding=6:color=white`,
    '-frames:v',
    '1',
    join(out, 'sheet.png'),
  );
} finally {
  await context?.close().catch(() => {});
  await display?.stop();
}
process.exit(0);
