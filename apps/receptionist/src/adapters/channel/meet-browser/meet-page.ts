import type { Page } from 'playwright-core';
import { CHARACTER_DEFAULT_BACKGROUND, type CharacterState } from '../../../character/format.js';
import type { FaceDriver, FacePose, FrameBudget, FrameBudgetStats } from '../../../character/live-face/driver.js';
import {
  LIVE_FACE_BUDGET_MS,
  LIVE_FACE_COOLDOWN_MS,
  LIVE_FACE_MAX_FALLBACKS,
  type LiveFaceKit,
  type LiveFacePayload,
  liveFaceKitScript,
  type PictureFacePayload,
} from '../../../character/live-face/index.js';
import type { LayeredFrame } from '../../../character/live-face/layered.js';
import type { PictureCanvas, PictureDocument } from '../../../character/live-face/picture.js';
import type { FaceDocument } from '../../../character/live-face/renderer.js';
import type { JoinRefusal, MeetingUtterance } from '../../../contracts/meeting.js';
import { closeRoom } from '../../../meetings/call-tools.js';
import type { MeetCameraConfig } from './camera.js';
import { words } from './ears.js';
import { installPageSound } from './page-sound.js';
import { installReceivers, toggleCapture } from './remote-audio.js';
import { installRoomPicture, roomPictureBytes } from './room-picture.js';
import { readRooms } from './rooms.js';

// These globals exist only inside the serialized page callbacks. Keep the server's Node types intact.
interface PageAudioBuffer {
  numberOfChannels: number;
  getChannelData(channel: number): Float32Array;
}
interface RoomGain {
  gain: { value: number };
  connect(destination: unknown): void;
  disconnect(): void;
}
interface AudioSource {
  buffer: PageAudioBuffer;
  loop?: boolean;
  connect(destination: unknown): void;
  start(when?: number): void;
  stop(): void;
  disconnect(): void;
  onended: () => void;
}
interface PageAnalyser {
  fftSize: number;
  getByteTimeDomainData(array: Uint8Array): void;
  getFloatTimeDomainData?(array: Float32Array): void;
  connect?(destination: unknown): void;
  disconnect?(): void;
}
interface PageStream {
  clone(): PageStream;
  getTracks?(): unknown[];
}
interface PageNode {
  connect(target: unknown, output?: number): void;
  readonly numberOfOutputs?: number;
  disconnect(): void;
}
interface PageDelay extends PageNode {
  delayTime: { value: number };
}
interface PageSink {
  muted: boolean;
  srcObject: PageStream | null;
  play(): Promise<void>;
  pause(): void;
}
/** The slice of livekit-client's UMD bundle (`window.LivekitClient`) the bot page uses. */
interface LiveKitTrack {
  kind: string;
  mediaStreamTrack: unknown;
}
interface LiveKitRoom {
  on(event: string, cb: (track: LiveKitTrack, publication: unknown, participant: { isAgent?: boolean }) => void): void;
  connect(url: string, token: string): Promise<void>;
  disconnect(): Promise<void>;
  localParticipant: { publishTrack(track: unknown, opts: { name: string; source: string }): Promise<unknown> };
}
interface LiveKitClient {
  Room: new () => LiveKitRoom;
  RoomEvent: { TrackSubscribed: string; TrackUnsubscribed: string };
  Track: { Kind: { Audio: string }; Source: { Microphone: string } };
}
interface PageGradient {
  addColorStop(at: number, colour: string): void;
}
interface PageCanvasContext {
  fillStyle: string | PageGradient;
  strokeStyle: string;
  lineWidth: number;
  fillRect(x: number, y: number, w: number, h: number): void;
  font: string;
  textAlign: string;
  globalAlpha: number;
  fillText(text: string, x: number, y: number, maxWidth: number): void;
  drawImage(img: unknown, x: number, y: number, w: number, h: number): void;
  beginPath(): void;
  arc(x: number, y: number, r: number, start: number, end: number): void;
  measureText?(text: string): { width: number };
  roundRect?(x: number, y: number, w: number, h: number, radius: number): void;
  createRadialGradient?(x0: number, y0: number, r0: number, x1: number, y1: number, r1: number): PageGradient;
  ellipse?(x: number, y: number, rx: number, ry: number, rot: number, start: number, end: number): void;
  fill(): void;
  stroke(): void;
  save?(): void;
  restore?(): void;
  translate?(x: number, y: number): void;
  rotate?(angle: number): void;
}
interface PageCanvas {
  width: number;
  height: number;
  getContext(type: '2d', opts?: { alpha?: boolean }): PageCanvasContext | null;
  captureStream?(fps?: number): PageStream;
  toDataURL(type: string, quality?: number): string;
}
/** What draws the live face, whichever kind it is. */
interface PageFace {
  readonly canvas: PictureCanvas;
  ready?(): boolean;
  refused?(): boolean;
  behind?(): boolean;
  /** Begins again from the still picture's own pose. */
  settle?(): void;
  draw(pose: FacePose, nowMs: number): boolean;
}
interface PageImage {
  src: string;
  complete: boolean;
  naturalWidth: number;
  naturalHeight: number;
}
declare const AudioContext: new () => {
  createMediaStreamDestination(): { stream: PageStream };
  currentTime: number;
  sampleRate?: number;
  createBuffer(channels: number, length: number, rate: number): PageAudioBuffer;
  createBufferSource(): AudioSource;
  createGain(): RoomGain;
  createAnalyser?(): PageAnalyser;
  createDelay?(maxSeconds: number): PageDelay;
  createMediaStreamSource?(stream: PageStream): PageNode;
  createConstantSource?(): PageNode & { offset: { value: number }; start(): void };
  resume(): Promise<void>;
  decodeAudioData(data: ArrayBuffer): Promise<PageAudioBuffer>;
};
declare const MediaStream: (new (tracks?: unknown[]) => PageStream) | undefined;
declare const Image: (new () => PageImage) | undefined;
declare const Audio: (new () => PageSink) | undefined;
interface PageRecorder {
  state: string;
  ondataavailable: ((event: { data: Blob }) => void) | null;
  start(timesliceMs: number): void;
  stop(): void;
}
declare const MediaRecorder:
  | ((new (
      stream: PageStream,
      options: { mimeType: string; audioBitsPerSecond: number },
    ) => PageRecorder) & { isTypeSupported(type: string): boolean })
  | undefined;
declare const navigator: {
  mediaDevices: {
    getUserMedia(request?: { audio?: unknown; video?: unknown }): Promise<unknown>;
    enumerateDevices?(): Promise<{ kind: string }[]>;
  };
};
declare const location: { origin: string };
declare const window: MeetWindow;
interface CaptionElement {
  textContent: string | null;
  getAttribute(name: string): string | null;
  querySelector(selector: string): CaptionElement | null;
}
declare const document: CaptionElement & {
  querySelectorAll(selector: string): ArrayLike<CaptionElement>;
  createElement?(tag: string): PageCanvas;
  getElementById(id: string): CaptionElement | null;
};

/** What the page script receives: the camera without the live-face model, which follows once Meet is open. */
export type MeetCameraBoot = Omit<MeetCameraConfig, 'liveFace'> & {
  displayName?: string;
  faceBudget?: { budgetMs: number; cooldownMs: number; maxFallbacks: number };
  /** The meeting is heard and spoken through LiveKit (`speech: voice_runtime`, s1-livekit-meetings). */
  liveKit?: boolean;
};

/** Why the camera shows the still picture in place of the live face, in words for the log. */
const FACE_REASONS = {
  slow: 'this computer could not draw it in time; it is tried again after a rest',
  failed: 'the graphics were lost or drawing failed; the still picture stays for this meeting',
  pictures: 'the page could not read one of its pictures',
  no_graphics: 'the page has no graphics to draw it with',
  not_taken: 'the page did not take it',
} as const;
export type MeetFaceNews = { shown: 'live'; reason?: undefined } | { shown: 'still'; reason: string };

/** What the page says about its face, or undefined when it is none of the words it may say. */
export function faceNews(said: unknown): MeetFaceNews | undefined {
  if (said === 'live') return { shown: 'live' };
  if (typeof said !== 'string' || !Object.hasOwn(FACE_REASONS, said)) return undefined;
  return { shown: 'still', reason: FACE_REASONS[said as keyof typeof FACE_REASONS] };
}

/** The character's pictures. They are megabytes, so they follow once Meet is open (PANT-3314). */
export type MeetCameraPictures = Pick<MeetCameraConfig, 'background' | 'states' | 'layers'>;

/** The agent's voice reaches the microphone this long after the meter has read it (s1-livekit-meetings). */
export const VOICE_LEAD_SECONDS = 0.05;
/** How often the meter reads the agent's voice; below the lead, so the room sound is lowered in time. */
export const VOICE_METER_MS = 20;
/** How long a voice peak counts for the room sound's limit: longer than the lead and one reading. */
export const VOICE_HOLD_MS = 150;

const JPEG_DATA_URL = 'data:image/jpeg;base64,';
/** A 320x180 copy is a few kilobytes; a longer data URL is not decoded at all. */
const MAX_COPY_URL_LENGTH = JPEG_DATA_URL.length + Math.ceil((64 * 1024 * 4) / 3) + 4;

/** A 500 ms Opus chunk at 32 kbit/s is about 2 KB; the header chunk is a little more. */
const MAX_VOICE_CHUNK_LENGTH = Math.ceil((128 * 1024 * 4) / 3) + 4;

/** The bytes of one chunk of the page's voice recording, or undefined when it is not small base64. */
export function voiceCopyBytes(chunk: unknown): Uint8Array | undefined {
  if (typeof chunk !== 'string' || chunk.length === 0 || chunk.length > MAX_VOICE_CHUNK_LENGTH) return undefined;
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(chunk)) return undefined;
  const bytes = Buffer.from(chunk, 'base64');
  return bytes.byteLength > 0 ? new Uint8Array(bytes) : undefined;
}

/** The bytes of the page's camera copy, or undefined when it is not a small JPEG data URL. */
export function cameraCopyBytes(jpeg: unknown): Uint8Array | undefined {
  if (typeof jpeg !== 'string' || jpeg.length > MAX_COPY_URL_LENGTH || !jpeg.startsWith(JPEG_DATA_URL))
    return undefined;
  const bytes = Buffer.from(jpeg.slice(JPEG_DATA_URL.length), 'base64');
  return bytes.byteLength > 0 ? new Uint8Array(bytes) : undefined;
}

// Serialized by Playwright before Meet's first script. Never fall back to a physical device.
export function installVoice(camera?: MeetCameraBoot) {
  if (location.origin !== 'https://meet.google.com' || window !== window.top) return;
  // Constants live inside: Playwright sends this function's source alone.
  // The voice envelope above which the camera counts the receptionist as talking.
  const VOICE_FLOOR = 0.04;
  // How often the mouth shapes are read from the voice: about 30 times a second.
  const VOICE_SHAPE_MS = 33;
  // The radius of the state ring round the character on the 1280x720 camera.
  const RING_RADIUS = 262;
  const context = new AudioContext();
  const output = context.createMediaStreamDestination();
  const analyser = typeof context.createAnalyser === 'function' ? context.createAnalyser() : undefined;
  // 2048 samples (about 43 ms at 48 kHz) for the mouth shapes; the loudness reads only the newest 256.
  if (analyser) analyser.fftSize = 2048;
  const samples = analyser ? new Uint8Array(analyser.fftSize) : undefined;
  const LEVEL_SAMPLES = 256;

  let current: AudioSource | undefined;
  /** The agent's LiveKit track while one plays (s1-livekit-meetings). */
  let agentVoice:
    | { track: unknown; nodes: PageNode[]; sink?: PageSink; meter: ReturnType<typeof setInterval> }
    | undefined;
  const queued = new Set<AudioSource>();
  let generation = 0;
  let cameraStream: PageStream | undefined;
  /** The camera's canvas: the room picture (s20-room-picture) draws the character's own cell from it. */
  let cameraCanvas: unknown;
  /** The ids of the camera tracks handed to Meet, so the room picture knows the receptionist's own tile. */
  const ownTracks = new Set<string>();
  let cameraTimer: ReturnType<typeof setInterval> | undefined;
  /** Reads the mouth shapes from the voice 30 times a second while the live face is drawn (PANT-3422). */
  let voiceTimer: ReturnType<typeof setInterval> | undefined;
  /** The operator's copy of the camera (s20-camera-mirror): 320x180 JPEG, twice a second. */
  let copyTimer: ReturnType<typeof setInterval> | undefined;
  const copyStats = { count: 0, maxMs: 0, totalMs: 0 };
  let currentState = 'idle';
  let loadFace: ((payload: LiveFacePayload | PictureFacePayload) => boolean) | undefined;
  let loadPictures: ((pictures: MeetCameraPictures) => void) | undefined;
  let faceStats: (() => FrameBudgetStats | undefined) | undefined;

  if (camera && typeof document?.createElement === 'function') {
    try {
      const canvas = document.createElement('canvas');
      canvas.width = 1280;
      canvas.height = 720;
      const ctx = canvas.getContext('2d', { alpha: false });
      const stream = ctx && typeof canvas.captureStream === 'function' ? canvas.captureStream(15) : undefined;
      if (ctx && stream) {
        cameraStream = stream;
        cameraCanvas = canvas;
        const images = new Map<string, PageImage>();
        const load = (key: string, uri: string | undefined) => {
          if (!uri || typeof Image !== 'function') return;
          const img = new Image();
          img.src = uri;
          images.set(key, img);
        };
        // The 2D face's variants the character has (PANT-3430), for the shared driver to pick from.
        const layerParts: { eyes: string[]; brows: string[]; mouth: string[] } = { eyes: [], brows: [], mouth: [] };
        loadPictures = ({ background, states, layers }) => {
          if (background.startsWith('data:')) load('__bg__', background);
          for (const [state, uri] of Object.entries(states)) load(state, uri);
          load('__layer_body__', layers?.body);
          layerParts.eyes = Object.keys(layers?.eyes ?? {});
          layerParts.brows = Object.keys(layers?.brows ?? {});
          layerParts.mouth = Object.keys(layers?.mouth ?? {});
          for (const [k, uri] of Object.entries(layers?.eyes ?? {})) load(`__layer_eyes_${k}__`, uri);
          for (const [k, uri] of Object.entries(layers?.brows ?? {})) load(`__layer_brows_${k}__`, uri);
          for (const [k, uri] of Object.entries(layers?.mouth ?? {})) load(`__layer_mouth_${k}__`, uri);
        };
        loadPictures(camera);

        const drawCentered = (img: PageImage, bounceY: number, dx = 0) => {
          const maxH = 540;
          const scale = Math.min(maxH / img.naturalHeight, 720 / img.naturalWidth);
          const w = Math.round(img.naturalWidth * scale);
          const h = Math.round(img.naturalHeight * scale);
          ctx.drawImage(
            img,
            Math.round((canvas.width - w) / 2 + dx),
            Math.round((canvas.height - h) / 2) - bounceY,
            w,
            h,
          );
        };
        /** A still made for the live face's own frame; an older one, cut square, is shown as any other picture. */
        const framed = (img: PageImage | undefined): img is PageImage =>
          Boolean(
            camera.framed && drawn(img) && Math.abs((img.naturalWidth * 9) / (img.naturalHeight * 16) - 1) < 0.02,
          );
        const drawn = (img: PageImage | undefined): img is PageImage => Boolean(img?.complete && img.naturalWidth > 0);

        const [name, ...parts] = camera.asWritten ? [camera.displayName] : (camera.displayName ?? '').split('·');
        const persona = name?.trim();
        const title = parts.join('·').trim();
        // The live face (PANT-3170): the model drawn while frames keep to the budget, the stills otherwise.
        let face: { renderer: PageFace; driver: FaceDriver; budget: FrameBudget; notice?: string } | undefined;
        let budget: FrameBudget | undefined;
        /** The live face's last picture, faded out over the still, and how much of it is left. */
        let leaving: PictureCanvas | undefined;
        let left = 0;
        let said = 'live';
        const say = (news: string) => {
          if (news === said) return;
          said = news;
          try {
            void Promise.resolve(window.cardeaFaceNews?.(news)).catch(() => {});
          } catch {
            /* Only a line in the log is lost. */
          }
        };
        // One driver moves the face, the 3D model or the 2D layers (PANT-3430), so a fall back to the
        // layers keeps the same blink, gaze and mouth. It is made once, with the voice read into it.
        let driver: FaceDriver | undefined;
        const faceDriver = () => {
          const kit = window.cardeaLiveFaceKit;
          if (driver || !kit) return driver;
          const made = kit.createFaceDriver();
          driver = made;
          // The mouth shapes come from the voice being played, read faster than the camera draws so a
          // closing mouth or a new vowel is never a whole frame late. Silence is read as silence.
          if (analyser && samples && typeof kit.createVoiceAnalyser === 'function') {
            const voiceAnalyser = kit.createVoiceAnalyser();
            const wave = new Float32Array(analyser.fftSize);
            const rate = context.sampleRate ?? 48000;
            voiceTimer = setInterval(() => {
              if (current || agentVoice || queued.size > 0) {
                if (typeof analyser.getFloatTimeDomainData === 'function') analyser.getFloatTimeDomainData(wave);
                else {
                  analyser.getByteTimeDomainData(samples);
                  for (let i = 0; i < wave.length; i++) wave[i] = ((samples[i] ?? 128) - 128) / 128;
                }
              } else wave.fill(0);
              made.setVoice(voiceAnalyser.analyse(wave, rate), performance.now());
            }, VOICE_SHAPE_MS);
          }
          return made;
        };
        loadFace = (payload) => {
          const kit = window.cardeaLiveFaceKit;
          const faceBudget = camera.faceBudget;
          if (!kit || !faceBudget) return false;
          const page = document as unknown as FaceDocument & PictureDocument;
          let renderer: PageFace | undefined;
          if ('kind' in payload) {
            // A picture face (PANT-4773): the same driver, brought down to what a portrait can do.
            const picture = kit.createPictureRenderer(page, payload, canvas.width, canvas.height);
            const start = () => kit.createPictureMoves(payload.moves, payload.picture.view[2]);
            let moves = start();
            if (picture)
              renderer = {
                canvas: picture.canvas,
                ready: () => picture.ready(),
                refused: () => picture.refused(),
                behind: () => picture.behind(),
                settle: () => {
                  moves = start();
                },
                draw: (pose, at) => picture.draw(moves(pose, at)),
              };
          } else renderer = kit.createFaceRenderer(page, payload, canvas.width, canvas.height);
          const shared = renderer ? faceDriver() : undefined;
          if (!renderer || !shared) return false;
          budget = kit.createFrameBudget(faceBudget);
          face = {
            renderer,
            driver: shared,
            budget,
            ...('notice' in payload && payload.notice ? { notice: payload.notice } : {}),
          };
          return true;
        };
        faceStats = () => {
          const stats = budget?.stats();
          // A face that could not be drawn is gone for the rest of the meeting, whatever its times were.
          return stats && !face ? { ...stats, onStills: true, permanent: true } : stats;
        };

        const textWidth = (text: string, fallback: number) => ctx.measureText?.(text).width ?? text.length * fallback;
        /**
         * The largest font that keeps `text` within `room`. One still too long in the smallest font may grow to
         * `most`; what is longer ends in an ellipsis, never in squeezed letters. "(AI assistant)" is not cut off.
         */
        const fitText = (text: string, weight: string, from: number, to: number, room: number, most = room) => {
          let size = from + 1;
          do {
            size -= 1;
            ctx.font = `${weight}${size}px sans-serif`;
          } while (size > to && textWidth(text, size * 0.55) > room);
          const wide = (shown: string) => Math.ceil(textWidth(shown, size * 0.55));
          if (!text || wide(text) <= most) return { text, size, wide: text ? wide(text) : 0 };
          const tail = /\s*\(AI assistant\)$/.exec(text)?.[0] ?? '';
          const letters = Array.from(text.slice(0, text.length - tail.length));
          const cut = (count: number) => `${letters.slice(0, count).join('').trimEnd()}…${tail}`;
          let keep = 0;
          let over = letters.length;
          while (over - keep > 1) {
            const middle = (keep + over) >> 1;
            if (wide(cut(middle)) <= most) keep = middle;
            else over = middle;
          }
          const shown = cut(keep);
          return { text: shown, size, wide: Math.min(wide(shown), most) };
        };

        // Behind a 3D face a plain colour is lit like a wall: lighter behind the head, darker to the edges.
        let wall: PageGradient | undefined;
        const backdrop = (colour: string) => {
          if (wall || typeof ctx.createRadialGradient !== 'function') return wall;
          const parts = (colour.match(/^#([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i) ?? []).slice(1);
          if (parts.length < 3) return undefined;
          const shade = (by: number, to: number) =>
            `rgb(${parts.map((part) => Math.round(Number.parseInt(part, 16) * (1 - by) + to * by)).join(', ')})`;
          wall = ctx.createRadialGradient(
            canvas.width * 0.46,
            canvas.height * 0.36,
            40,
            canvas.width / 2,
            canvas.height * 0.5,
            820,
          );
          wall.addColorStop(0, shade(0.45, 255));
          wall.addColorStop(0.5, shade(0.02, 0));
          wall.addColorStop(1, shade(0.2, 0));
          return wall;
        };
        // One quiet sign in the lower left corner for a 3D face (PANT-4485): the state's colour and word, the
        // name and the title. The face itself shows the state, so nothing is drawn round it or over it.
        const quietSign = (cue: { label: string; colour: string } | undefined) => {
          const pill = (x: number, y: number, w: number, h: number, round: number) => {
            if (typeof ctx.roundRect !== 'function') return ctx.fillRect(x, y, w, h);
            ctx.beginPath();
            ctx.roundRect(x, y, w, h, round);
            ctx.fill();
          };
          ctx.textAlign = 'left';
          const dot = (x: number, y: number) => {
            ctx.beginPath();
            ctx.fillStyle = cue ? '#7dd3a8' : '#94a3b8';
            if (cue && currentState === 'thinking') ctx.fillStyle = '#fbbf24';
            if (cue && currentState === 'speaking') ctx.fillStyle = '#fb923c';
            ctx.arc(x, y, 7 + Math.round(Math.min(1, voice) * 4), 0, Math.PI * 2);
            ctx.fill();
          };
          if (camera.asWritten) {
            // The operator's own words, on one line and nothing beside them but the dot.
            const own = (camera.displayName ?? '').trim();
            const { text, size, wide } = fitText(own, 'bold ', 29, 20, 410, canvas.width - 92);
            ctx.fillStyle = 'rgba(15, 23, 42, 0.82)';
            pill(18, canvas.height - 62, wide + 56, 46, 18);
            dot(38, canvas.height - 39);
            ctx.fillStyle = '#ffffff';
            ctx.fillText(text, 56, canvas.height - 39 + Math.round(size * 0.35), wide);
            return;
          }
          // Two short lines: name and state, then what it is. Kept narrow, so it stands beside the chin (PANT-4485).
          // The usual name ends in "(AI assistant)", which goes to the second line and leaves the first to the name.
          const usual = /^(.*\S)\s*\((AI assistant)\)$/.exec(persona ?? '');
          const who = usual?.[1] ?? persona ?? '';
          const what = [usual?.[2], title].filter(Boolean).join(' · ');
          const smallFont = '25px sans-serif';
          const label = cue?.label ?? '';
          ctx.font = smallFont;
          // Room for the longest word at all times, so the sign does not jump with the state.
          const words = Object.values(camera.cues ?? {}).map((c) => (c ? Math.ceil(textWidth(c.label, 13)) : 0));
          const labelWide = Math.max(0, ...words);
          const beside = labelWide > 0 ? 34 + (who ? 14 : 0) + labelWide : 0;
          const LIMIT = 400;
          // The longest it may get, so that it stays left of the middle, where the chin is.
          const most = 478;
          const name = fitText(who, 'bold ', 34, 22, LIMIT - beside, most - beside);
          const second = fitText(what, '', 25, 20, LIMIT, most);
          const first = name.wide + beside;
          if (first <= 0 && second.wide <= 0) return;
          const high = second.wide > 0 && first > 0 ? 88 : 54;
          const top = canvas.height - high - 22;
          ctx.fillStyle = 'rgba(15, 23, 42, 0.82)';
          pill(22, top, Math.max(first, second.wide) + 40, high, 20);
          if (who) {
            ctx.fillStyle = '#ffffff';
            ctx.font = `bold ${name.size}px sans-serif`;
            ctx.fillText(name.text, 42, top + 29 + Math.round(name.size * 0.3), name.wide);
          }
          if (labelWide > 0) {
            const x = 42 + name.wide + (who ? 14 : 0);
            dot(x + 11, top + 29);
            ctx.fillStyle = '#e2e8f0';
            ctx.font = smallFont;
            if (label) ctx.fillText(label, x + 34, top + 38, labelWide);
          }
          if (what) {
            ctx.fillStyle = '#cbd5e1';
            ctx.font = `${second.size}px sans-serif`;
            ctx.fillText(second.text, 42, top + (first > 0 ? 73 : 36), second.wide);
          }
        };

        let tick = 0;
        let voice = 0;
        /** Set when the 2D layers could not be moved: the still picture for the rest of the meeting. */
        let layersFailed = false;
        const ripples: { r: number; alpha: number; out: boolean }[] = [];
        const draw = () => {
          tick++;
          const now = performance.now();
          face?.budget.tick(now);
          // Until the pictures of its face have arrived the camera keeps the still, and what is behind it.
          const drawsFace = face?.budget.live(now) && face.renderer.ready?.() !== false;
          const trying = face?.budget.trying() === true;
          if (face?.renderer.refused?.()) say('pictures');
          // The analyser hears the voice only (clips and streamed speech, never room sound).
          let level = 0;
          if ((current || agentVoice || queued.size > 0) && analyser && samples) {
            analyser.getByteTimeDomainData(samples);
            let sum = 0;
            for (let i = samples.length - LEVEL_SAMPLES; i < samples.length; i++) {
              const v = ((samples[i] ?? 128) - 128) / 128;
              sum += v * v;
            }
            level = Math.min(1, Math.sqrt(sum / LEVEL_SAMPLES) * 3.5);
          }
          // The voice envelope: up at once with each syllable, down over a few frames, so the speaking
          // cue follows the words without flickering between them.
          voice = level > voice ? voice + (level - voice) * 0.7 : voice * 0.72;
          const talking = voice > VOICE_FLOOR;

          const sprite = images.get(currentState) ?? images.get('idle');
          const inFrame = framed(sprite);
          const paintBack = () => {
            const bgImg = images.get('__bg__');
            if (bgImg?.complete && bgImg.naturalWidth > 0) {
              ctx.drawImage(bgImg, 0, 0, canvas.width, canvas.height);
            } else {
              const colour = camera.background.startsWith('#') ? camera.background : '#111827';
              ctx.fillStyle = ((drawsFace && !trying) || inFrame ? backdrop(colour) : undefined) ?? colour;
              ctx.fillRect(0, 0, canvas.width, canvas.height);
            }
          };
          paintBack();

          let drewFace = false;
          if (face && drawsFace) {
            try {
              const start = performance.now();
              face.driver.setState(currentState);
              face.driver.setLoudness(level);
              if (face.renderer.draw(face.driver.update(now), now)) {
                ctx.drawImage(face.renderer.canvas, 0, 0, canvas.width, canvas.height);
                // A chip that cannot keep up counts as a missed frame, however quickly it took the work.
                const late = face.renderer.behind?.() === true;
                face.budget.record(now, Math.max(performance.now() - start, late ? 400 : 0));
                drewFace = !trying;
                if (!trying) {
                  leaving = face.renderer.canvas;
                  left = 1;
                  say('live');
                } else {
                  // Out of sight: the still picture is painted over it.
                  paintBack();
                  if (!face.budget.trying()) face.renderer.settle?.();
                }
                if (face.budget.trying()) say('slow');
              } else face = undefined;
            } catch {
              face = undefined;
            }
            // The GL context is gone or drawing failed: stills for the rest of the meeting.
            if (!face) {
              paintBack();
              drewFace = false;
              leaving = undefined;
              say('failed');
            }
          }

          const bounce = drewFace ? 0 : Math.round(level * 12);
          const bodyLayer = images.get('__layer_body__');
          // A still in the live face's own frame stands where the face stood, and wears its quiet sign.
          const standsIn = !drewFace && (!drawn(bodyLayer) || layersFailed) && inFrame;
          if (level > 0.04 && !drewFace && !standsIn) {
            ctx.beginPath();
            ctx.strokeStyle = `rgba(255, 255, 255, ${(0.25 + level * 0.55).toFixed(2)})`;
            ctx.lineWidth = 6 + Math.round(level * 10);
            ctx.arc(canvas.width / 2, canvas.height / 2 - bounce, 240 + Math.round(level * 18), 0, Math.PI * 2);
            ctx.stroke();
          }

          const kit = window.cardeaLiveFaceKit;
          let frame: LayeredFrame | undefined;
          if (!drewFace && !layersFailed && drawn(bodyLayer) && kit && typeof kit.layeredFace === 'function') {
            // The shared driver picks the layers (PANT-3430): blinks, gaze, brows and smile by state, the
            // mouth from the voice's shapes, and the head turning, nodding and tilting a little.
            try {
              const layered = faceDriver();
              layered?.setState(currentState);
              layered?.setLoudness(level);
              if (layered) frame = kit.layeredFace(layered.update(now), layerParts);
            } catch {
              // It may be what stopped the 3D face too: the still picture, with the name.
              layersFailed = true;
            }
          }
          if (drewFace) {
            // Say on the camera when the face is a stand-in test model, not the character's own.
            if (face?.notice) {
              ctx.fillStyle = 'rgba(15, 23, 42, 0.8)';
              ctx.fillRect(640, 32, 608, 48);
              ctx.fillStyle = '#fde68a';
              ctx.font = 'bold 24px sans-serif';
              ctx.textAlign = 'right';
              ctx.fillText(face.notice, 1232, 64, 584);
            }
          } else if (standsIn && sprite) {
            ctx.drawImage(sprite, 0, 0, canvas.width, canvas.height);
            left = Math.max(0, left - 0.34);
            if (leaving && left > 0) {
              // The live face stood a little to one side of the still: it goes over in a few frames.
              ctx.globalAlpha = left;
              ctx.drawImage(leaving, 0, 0, canvas.width, canvas.height);
              ctx.globalAlpha = 1;
            }
          } else if (drawn(bodyLayer) && !layersFailed) {
            // Layered 2D compositing (D70): body -> brows -> eyes -> mouth (A-F, G, H, X).
            if (frame) {
              const tilt =
                frame.head.roll !== 0 &&
                typeof ctx.save === 'function' &&
                typeof ctx.translate === 'function' &&
                typeof ctx.rotate === 'function' &&
                typeof ctx.restore === 'function';
              if (tilt) {
                ctx.save?.();
                ctx.translate?.(canvas.width / 2, canvas.height / 2);
                ctx.rotate?.((frame.head.roll * Math.PI) / 180);
                ctx.translate?.(-canvas.width / 2, -canvas.height / 2);
              }
              const hx = frame.head.x * canvas.height;
              const hy = -frame.head.y * canvas.height;
              drawCentered(bodyLayer, hy, hx);
              const brow = images.get(`__layer_brows_${frame.brows}__`);
              if (drawn(brow)) drawCentered(brow, hy, hx);
              const eye = images.get(`__layer_eyes_${frame.eyes}__`);
              if (drawn(eye)) drawCentered(eye, hy - frame.gaze.y * canvas.height, hx + frame.gaze.x * canvas.height);
              const mouth = images.get(`__layer_mouth_${frame.mouth}__`);
              if (drawn(mouth)) drawCentered(mouth, hy, hx);
              if (tilt) ctx.restore?.();
            } else {
              // Without the kit: brows by state, a blink now and then, the mouth opened by loudness.
              drawCentered(bodyLayer, bounce);

              const browKey =
                currentState === 'pleased' || currentState === 'confused'
                  ? 'raised'
                  : currentState === 'sorry' || currentState === 'thinking'
                    ? 'furrowed'
                    : 'neutral';
              const browImg = images.get(`__layer_brows_${browKey}__`) ?? images.get('__layer_brows_neutral__');
              if (browImg?.complete && browImg.naturalWidth > 0) drawCentered(browImg, bounce);

              const blinking = !talking && tick % 60 >= 58;
              const eyeKey = blinking
                ? 'closed'
                : currentState === 'confused' || currentState === 'pleased'
                  ? 'wide'
                  : 'open';
              const eyeImg = images.get(`__layer_eyes_${eyeKey}__`) ?? images.get('__layer_eyes_open__');
              if (eyeImg?.complete && eyeImg.naturalWidth > 0) drawCentered(eyeImg, bounce);

              const speakingShapes = ['B', 'C', 'D', 'E', 'F', 'G', 'H', 'A'];
              const mouthShape =
                level > 0.04
                  ? (speakingShapes[Math.min(speakingShapes.length - 1, Math.floor(level * speakingShapes.length))] ??
                    'D')
                  : 'X';
              const mouthImg =
                images.get(`__layer_mouth_${mouthShape}__`) ??
                images.get('__layer_mouth_X__') ??
                images.get('__layer_mouth_A__');
              if (mouthImg?.complete && mouthImg.naturalWidth > 0) drawCentered(mouthImg, bounce);
            }
          } else {
            if (sprite?.complete && sprite.naturalWidth > 0) {
              drawCentered(sprite, bounce);
            } else {
              // 2D fallback silhouette when images have not decoded yet.
              ctx.fillStyle = '#334155';
              ctx.beginPath();
              ctx.arc(canvas.width / 2, canvas.height / 2 - bounce, 180, 0, Math.PI * 2);
              ctx.fill();
            }

            // Mouth openness driven by TTS audio loudness while speaking.
            if (level > 0.04 && typeof ctx.ellipse === 'function') {
              ctx.fillStyle = 'rgba(15, 23, 42, 0.72)';
              ctx.beginPath();
              ctx.ellipse(
                canvas.width / 2,
                canvas.height / 2 + 120 - bounce,
                28 + Math.round(level * 14),
                6 + Math.round(level * 22),
                0,
                0,
                Math.PI * 2,
              );
              ctx.fill();
            }

            // Periodic blink every ~4s (60 ticks at 15 fps) when not speaking.
            if (!talking && tick % 60 >= 58) {
              ctx.fillStyle = 'rgba(15, 23, 42, 0.25)';
              ctx.fillRect(canvas.width / 2 - 70, canvas.height / 2 - 40, 140, 8);
            }
          }

          // The state, the same one the operator's live panel shows: a ring and a labelled badge, so a
          // character with one picture still shows listening, thinking and speaking apart (PANT-2801).
          // Each state also moves its own way, big enough to read on a small meeting tile (PANT-3309):
          // speaking swells and sends waves out with the voice itself, listening draws waves in, and
          // thinking turns a bright arc round the ring. A 3D face shows it itself and gets the quiet sign.
          if (drewFace || standsIn) {
            quietSign(camera.cues?.[currentState as keyof NonNullable<MeetCameraConfig['cues']>]);
            return;
          }
          const cx = canvas.width / 2;
          const cy = canvas.height / 2 - bounce;
          const cue = camera.cues?.[currentState as keyof NonNullable<MeetCameraConfig['cues']>];
          const voiceCue = talking ? (camera.cues?.speaking ?? cue) : undefined;
          if (voiceCue && tick % 3 === 0 && voice > VOICE_FLOOR * 2) {
            ripples.push({ r: RING_RADIUS + 12, alpha: Math.min(1, 0.35 + voice), out: true });
          } else if (!talking && currentState === 'listening' && tick % 10 === 0) {
            ripples.push({ r: RING_RADIUS + 96, alpha: 0.3, out: false });
          }
          for (let i = ripples.length - 1; i >= 0; i--) {
            const ripple = ripples[i];
            if (!ripple) continue;
            const colour = ripple.out ? (camera.cues?.speaking ?? cue)?.colour : camera.cues?.listening?.colour;
            const done = ripple.out ? ripple.alpha < 0.05 : ripple.r <= RING_RADIUS + 14;
            if (!colour || done || (!ripple.out && currentState !== 'listening')) {
              ripples.splice(i, 1);
              continue;
            }
            ctx.globalAlpha = ripple.out ? ripple.alpha : Math.min(0.9, ripple.alpha);
            ctx.strokeStyle = colour;
            ctx.lineWidth = ripple.out ? 10 : 16;
            ctx.beginPath();
            ctx.arc(cx, cy, ripple.r, 0, Math.PI * 2);
            ctx.stroke();
            if (ripple.out) {
              ripple.r += 9;
              ripple.alpha *= 0.75;
            } else {
              ripple.r -= 8;
              ripple.alpha += 0.07;
            }
          }
          ctx.globalAlpha = 1;
          const ring = voiceCue ?? cue;
          if (ring) {
            const swell = voiceCue ? voice : 0;
            ctx.beginPath();
            ctx.strokeStyle = ring.colour;
            const breath = currentState === 'listening' ? 4 + Math.round(4 * Math.sin(tick / 4)) : 0;
            ctx.lineWidth = voiceCue ? 14 + Math.round(swell * 26) : currentState === 'speaking' ? 14 : 10 + breath;
            ctx.arc(cx, cy, RING_RADIUS + Math.round(swell * 20), 0, Math.PI * 2);
            ctx.stroke();
          }
          if (currentState === 'thinking' && cue) {
            const turn = (tick / 15) * Math.PI * 1.4;
            ctx.beginPath();
            ctx.strokeStyle = '#f8fafc';
            ctx.lineWidth = 18;
            ctx.arc(cx, cy, RING_RADIUS, turn, turn + Math.PI * 0.55);
            ctx.stroke();
            ctx.beginPath();
            ctx.arc(cx, cy, RING_RADIUS, turn + Math.PI, turn + Math.PI * 1.55);
            ctx.stroke();
          }
          if (cue && !camera.asWritten) {
            ctx.fillStyle = cue.colour;
            ctx.fillRect(32, 32, 440, 104);
            // Dark words on a light badge, light ones on a dark badge.
            const [r = 255, g = 255, b = 255] = (cue.colour.match(/^#([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i) ?? [])
              .slice(1)
              .map((part) => Number.parseInt(part, 16));
            ctx.fillStyle = r * 0.299 + g * 0.587 + b * 0.114 < 128 ? '#f8fafc' : '#0f172a';
            ctx.font = 'bold 60px sans-serif';
            ctx.textAlign = 'left';
            ctx.fillText(cue.label, 56, 106, 300);
            if (currentState === 'thinking') {
              for (let dot = 0; dot < 3; dot++) {
                ctx.beginPath();
                ctx.arc(388 + dot * 28, 84, dot === Math.floor(tick / 5) % 3 ? 12 : 7, 0, Math.PI * 2);
                ctx.fill();
              }
            } else if (talking || currentState === 'speaking') {
              // Three bars that move with the voice, still when it is quiet.
              for (let bar = 0; bar < 3; bar++) {
                const lift = talking ? voice * (bar === 1 ? 1 : 0.7) * (0.7 + 0.3 * Math.sin(tick + bar * 2)) : 0;
                const h = 12 + Math.round(Math.min(1, lift) * 56);
                ctx.fillRect(376 + bar * 28, 84 - h / 2, 16, h);
              }
            }
          }

          // Redraw after the sprite and speech effects so every frame carries the label.
          if (persona) {
            ctx.fillStyle = 'rgba(15, 23, 42, 0.9)';
            ctx.fillRect(0, 590, canvas.width, 130);
            ctx.textAlign = 'center';
            ctx.fillStyle = '#ffffff';
            // `fitText` leaves its font set.
            const name = fitText(persona, 'bold ', 50, 28, canvas.width - 80);
            ctx.fillText(name.text, canvas.width / 2, title ? 646 : 672, canvas.width - 80);
            if (title) {
              const second = fitText(title, '', 36, 24, canvas.width - 80);
              ctx.fillText(second.text, canvas.width / 2, 694, canvas.width - 80);
            }
          }
        };

        draw();
        cameraTimer = setInterval(draw, Math.round(1000 / 15));
        // The operator's live view sees what the meeting sees: a quarter-size JPEG of the same canvas, at
        // most twice a second, handed to the receptionist through the page bridge and kept in its memory.
        // Nothing is sent when the bridge is not there.
        const copy = document.createElement('canvas');
        copy.width = 320;
        copy.height = 180;
        const copyCtx = copy.getContext('2d', { alpha: false });
        if (copyCtx) {
          copyTimer = setInterval(() => {
            const send = window.cardeaCameraCopy;
            if (typeof send !== 'function') return;
            const started = performance.now();
            try {
              copyCtx.drawImage(canvas, 0, 0, copy.width, copy.height);
              const jpeg = copy.toDataURL('image/jpeg', 0.7);
              const spent = performance.now() - started;
              copyStats.count += 1;
              copyStats.totalMs += spent;
              copyStats.maxMs = Math.max(copyStats.maxMs, spent);
              void Promise.resolve(send(jpeg)).catch(() => {});
            } catch {
              /* A copy that fails is skipped; the meeting's camera goes on. */
            }
          }, 500);
        }
      }
    } catch {
      cameraStream = undefined;
    }
  }

  /** The camera tracks Meet was given: while one runs, the others in the meeting can see the picture. */
  const handedOut: { readyState?: unknown; enabled?: unknown }[] = [];
  const own = (stream: PageStream) => {
    for (const track of stream.getTracks?.() ?? []) {
      // Ended ones make room: a long meeting turns its camera on again more often than any fixed number.
      for (let i = handedOut.length - 1; i >= 0; i -= 1)
        if (handedOut[i]?.readyState === 'ended') handedOut.splice(i, 1);
      handedOut.push(track as { readyState?: unknown; enabled?: unknown });
      const id = (track as { id?: unknown }).id;
      if (typeof id !== 'string') continue;
      // The newest are the ones shown: the oldest make room.
      if (ownTracks.size >= 64) ownTracks.delete([...ownTracks][0] ?? '');
      ownTracks.add(id);
    }
    return stream;
  };
  navigator.mediaDevices.getUserMedia = async (request) => {
    const wantAudio = Boolean(request?.audio);
    const wantVideo = Boolean(request?.video) && Boolean(cameraStream);
    if (wantAudio && wantVideo && cameraStream) {
      const audioClone = output.stream.clone();
      const videoClone = own(cameraStream.clone());
      if (typeof MediaStream === 'function' && audioClone.getTracks && videoClone.getTracks) {
        return new MediaStream([...audioClone.getTracks(), ...videoClone.getTracks()]);
      }
      return audioClone;
    }
    if (wantVideo && cameraStream) return own(cameraStream.clone());
    if (wantAudio) return output.stream.clone();
    throw new DOMException('No camera', 'NotFoundError');
  };
  // Meet looks at the list of devices first and asks for a picture only when a camera is on it. A server has none
  // (or has video parts that are no camera, such as a decoder), so the list names Cardea's own and no other
  // (PANT-4774). The voice has its own entry for the same reason, and no real device's name goes to the page.
  const listed = navigator.mediaDevices.enumerateDevices?.bind(navigator.mediaDevices);
  const entry = (kind: string, deviceId: string, label: string) => ({
    kind,
    deviceId,
    groupId: 'cardea',
    label,
    getCapabilities: () => ({}),
    toJSON: () => ({ kind, deviceId, groupId: 'cardea', label }),
  });
  navigator.mediaDevices.enumerateDevices = async () => {
    const real = (await listed?.().catch(() => [])) ?? [];
    const devices = [entry('audioinput', 'cardea-voice', 'Cardea voice')];
    if (real.some(({ kind }) => kind === 'audiooutput')) devices.push(entry('audiooutput', 'default', 'Default'));
    if (cameraStream) devices.push(entry('videoinput', 'cardea-camera', 'Cardea camera'));
    return devices;
  };

  // Start once after navigation, when Playwright has installed the bridge. This Opus encoder
  // receives only character sources. It has no access to the carrier recorder or its policy.
  let voiceTap: { stream: PageStream } | undefined;
  let stopVoiceCopy = () => {};
  const startVoiceCopy = () => {
    const send = window.cardeaVoiceCopy;
    if (voiceTap || typeof send !== 'function') return;
    const type = 'audio/webm;codecs=opus';
    if (typeof MediaRecorder !== 'function' || !MediaRecorder.isTypeSupported(type)) return;
    let sent = Promise.resolve();
    try {
      const tap = context.createMediaStreamDestination();
      const encoder = new MediaRecorder(tap.stream, { mimeType: type, audioBitsPerSecond: 32000 });
      // A recorder with nothing connected makes no chunks: silence keeps it going between lines, so a
      // listener is in step at once (Chrome starts a new cluster with each chunk).
      const hush = context.createConstantSource?.();
      if (hush) {
        hush.offset.value = 0;
        hush.connect(tap);
        hush.start();
      }
      encoder.ondataavailable = (event) => {
        if (event.data.size === 0) return;
        const data = event.data;
        sent = sent
          .then(async () => {
            const bytes = new Uint8Array(await data.arrayBuffer());
            let text = '';
            for (let at = 0; at < bytes.length; at += 0x8000) {
              text += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
            }
            if (voiceTap === tap) await send(btoa(text));
          })
          .catch(() => {});
      };
      stopVoiceCopy = () => {
        voiceTap = undefined;
        encoder.ondataavailable = null;
        hush?.disconnect();
        if (encoder.state !== 'inactive') encoder.stop();
      };
      encoder.start(500);
      voiceTap = tap;
    } catch {
      stopVoiceCopy();
    }
  };

  // Bound the sum for every loop position, even for an imported clip with isolated loud peaks.
  // Measure after decoding/resampling. Only the room gain changes, never the voice or mouth signal.
  const peak = (buffer: PageAudioBuffer) => {
    let max = 0;
    for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
      const samples = buffer.getChannelData(channel);
      for (const sample of samples) max = Math.max(max, Math.abs(sample));
    }
    return max;
  };
  let room: { source: AudioSource; volume: RoomGain; peak: number } | undefined;
  // The agent's live voice has no buffer to measure: its loudest reading in the hold time stands in.
  let voicePeaks: { at: number; peak: number }[] = [];
  const livePeak = () => {
    const since = performance.now() - VOICE_HOLD_MS;
    voicePeaks = voicePeaks.filter((reading) => reading.at >= since);
    return voicePeaks.reduce((max, reading) => Math.max(max, reading.peak), 0);
  };
  const limitRoom = () => {
    if (!room?.peak) return;
    let voice = Math.max(current ? peak(current.buffer) : 0, livePeak());
    for (const source of queued) voice = Math.max(voice, peak(source.buffer));
    const headroom = Math.max(0, 1 - voice);
    room.volume.gain.value = Math.min(1, headroom / room.peak);
  };
  let next = 0;
  let began: number | undefined;
  const emptied: (() => void)[] = [];
  const empty = () => {
    for (const done of emptied.splice(0)) done();
    limitRoom();
  };
  const stop = () => {
    const playing = !!current || queued.size > 0;
    for (const source of queued) source.stop();
    queued.clear();
    next = 0;
    began = undefined;
    generation++;
    empty();
    current?.stop();
    current = undefined;
    limitRoom();
    return playing ? performance.now() : undefined;
  };
  // Room sound (D79): one looping source into the same output as the voice, never into the analyser
  // (the character's mouth moves with the voice only). The clip arrives at its set, low level.
  let roomGeneration = 0;
  const stopRoomSound = () => {
    roomGeneration++;
    try {
      room?.source.stop();
      room?.source.disconnect();
      room?.volume.disconnect();
    } catch {}
    room = undefined;
  };
  // LiveKit (s1-livekit-meetings): what the other people in the meeting say is mixed into `heard` and
  // published to the room; the bot's own `output` (its voice and the room sound) never is. Only Meet's
  // audio comes in: its decoder's output, and the tracks of peer connections Meet opened before the
  // room was joined. LiveKit's own peer connections are never tapped.
  const heard = camera?.liveKit ? context.createMediaStreamDestination() : undefined;
  let meetPeers = true;
  const sinks: PageSink[] = [];
  const hear = (stream: PageStream, into: unknown) => {
    // Chromium delivers silence to Web Audio until a media element plays the track: one muted sink each.
    if (typeof Audio === 'function') {
      const sink = new Audio();
      sink.muted = true;
      sink.srcObject = stream;
      void sink.play().catch(() => {});
      sinks.push(sink);
    }
    context.createMediaStreamSource?.(stream).connect(into);
  };
  if (heard) {
    // Silent once Meet decodes for itself: the receivers' tracks are then silence or a duplicate.
    const peerTracks = context.createGain();
    peerTracks.connect(heard);
    const meet = window as unknown as MeetAudioWindow;
    if (meet.AudioWorkletNode)
      meet.AudioWorkletNode = new Proxy(meet.AudioWorkletNode, {
        construct(target, args, newTarget) {
          const node = Reflect.construct(target, args, newTarget);
          if (args[1] === 'neteq-processor')
            try {
              // One output for each voice heard at once: the first alone is one person.
              for (let i = 0; i < (node.numberOfOutputs ?? 1); i++) {
                const out = args[0].createMediaStreamDestination();
                node.connect(out, i);
                peerTracks.gain.value = 0;
                hear(out.stream, heard);
              }
            } catch {}
          return node;
        },
      });
    if (meet.RTCPeerConnection)
      meet.RTCPeerConnection = new Proxy(meet.RTCPeerConnection, {
        construct(target, args, newTarget) {
          const peer = Reflect.construct(target, args, newTarget);
          if (meetPeers)
            peer.addEventListener('track', ({ track }: { track: { kind: string } }) => {
              if (track.kind === 'audio' && typeof MediaStream === 'function')
                hear(new MediaStream([track]), peerTracks);
            });
          return peer;
        },
      });
  }
  const stopAgent = () => {
    if (!agentVoice) return;
    clearInterval(agentVoice.meter);
    for (const node of agentVoice.nodes) node.disconnect();
    agentVoice.sink?.pause();
    agentVoice = undefined;
    voicePeaks = [];
    limitRoom();
  };
  // The agent's track: read by the meter, then delayed by the lead into the microphone at gain 1, so
  // the room sound is lowered before a louder word reaches the meeting. The voice is never changed.
  const playAgent = (track: unknown) => {
    stopAgent();
    if (typeof MediaStream !== 'function' || !context.createMediaStreamSource || !context.createDelay) return;
    const meter = context.createAnalyser?.();
    if (!meter?.connect) return;
    meter.fftSize = 2048;
    const stream = new MediaStream([track]);
    const source = context.createMediaStreamSource(stream);
    const delay = context.createDelay(1);
    delay.delayTime.value = VOICE_LEAD_SECONDS;
    const voice = context.createGain();
    voice.gain.value = 1;
    source.connect(meter);
    source.connect(delay);
    delay.connect(voice);
    voice.connect(output);
    if (voiceTap) voice.connect(voiceTap);
    if (analyser) voice.connect(analyser);
    let sink: PageSink | undefined;
    if (typeof Audio === 'function') {
      sink = new Audio();
      sink.muted = true;
      sink.srcObject = stream;
      void sink.play().catch(() => {});
    }
    const reading = new Float32Array(meter.fftSize);
    const bytes = new Uint8Array(meter.fftSize);
    const read = () => {
      let max = 0;
      if (meter.getFloatTimeDomainData) {
        meter.getFloatTimeDomainData(reading);
        for (const sample of reading) max = Math.max(max, Math.abs(sample));
      } else {
        meter.getByteTimeDomainData(bytes);
        for (const sample of bytes) max = Math.max(max, Math.abs(sample - 128) / 128);
      }
      voicePeaks.push({ at: performance.now(), peak: Math.min(1, max) });
      limitRoom();
    };
    agentVoice = {
      track,
      nodes: [source, meter as PageNode, delay, voice],
      ...(sink ? { sink } : {}),
      meter: setInterval(read, VOICE_METER_MS),
    };
    read();
  };
  let liveKitRoom: LiveKitRoom | undefined;
  const joinLiveKit = async (join: { serverUrl: string; accessToken: string }) => {
    const client = window.LivekitClient;
    if (!heard || !client) throw new Error('LiveKit is not loaded on this page');
    // From here on a new peer connection is LiveKit's: what it receives is the agent, never the meeting.
    meetPeers = false;
    window.cardeaSound?.peersDone();
    await context.resume();
    const lk = new client.Room();
    lk.on(client.RoomEvent.TrackSubscribed, (track, _publication, participant) => {
      if (track.kind === client.Track.Kind.Audio && participant.isAgent) playAgent(track.mediaStreamTrack);
    });
    lk.on(client.RoomEvent.TrackUnsubscribed, (track) => {
      if (agentVoice?.track === track.mediaStreamTrack) stopAgent();
    });
    liveKitRoom = lk;
    await lk.connect(join.serverUrl, join.accessToken);
    const [track] = heard.stream.getTracks?.() ?? [];
    if (!track) throw new Error('Nothing to publish');
    await lk.localParticipant.publishTrack(track, { name: 'caller', source: client.Track.Source.Microphone });
  };
  const leaveLiveKit = async () => {
    stopAgent();
    for (const sink of sinks.splice(0)) sink.pause();
    const lk = liveKitRoom;
    liveKitRoom = undefined;
    await lk?.disconnect();
  };
  const stopCamera = () => {
    if (cameraTimer !== undefined) {
      clearInterval(cameraTimer);
      cameraTimer = undefined;
    }
    if (voiceTimer !== undefined) {
      clearInterval(voiceTimer);
      voiceTimer = undefined;
    }
    if (copyTimer !== undefined) {
      clearInterval(copyTimer);
      copyTimer = undefined;
    }
    cameraStream = undefined;
  };
  Object.assign(window, {
    cardeaVoice: {
      startVoiceCopy,
      stopVoiceCopy: () => stopVoiceCopy(),
      own: () => output.stream,
      stop,
      stopRoomSound,
      liveKit: joinLiveKit,
      leaveLiveKit,
      async roomSound(encoded: string) {
        stopRoomSound();
        const token = roomGeneration;
        await context.resume();
        const bytes = Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0));
        const buffer = await context.decodeAudioData(bytes.buffer);
        if (token !== roomGeneration) return;
        const source = context.createBufferSource();
        source.buffer = buffer;
        source.loop = true;
        const volume = context.createGain();
        source.connect(volume);
        volume.connect(output);
        room = { source, volume, peak: peak(buffer) };
        limitRoom();
        source.start();
      },
      async pcm(encoded: string) {
        const token = generation;
        await context.resume();
        if (token !== generation) return;
        const samples = new Int16Array(Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0)).buffer);
        const source = context.createBufferSource();
        source.buffer = context.createBuffer(1, samples.length, 24000);
        const data = source.buffer.getChannelData(0);
        samples.forEach((value, i) => {
          data[i] = value / 32768;
        });
        source.connect(output);
        if (voiceTap) source.connect(voiceTap);
        if (analyser) source.connect(analyser);
        queued.add(source);
        limitRoom();
        source.onended = () => {
          queued.delete(source);
          source.disconnect();
          if (queued.size === 0) empty();
        };
        next = Math.max(next, context.currentTime);
        began ??= performance.now();
        source.start(next);
        next += samples.length / 24000;
      },
      /** Waits until what `pcm` was given has been heard, or was stopped. When it began, or nothing. */
      async drained() {
        const started = began;
        if (queued.size > 0) await new Promise<void>((done) => emptied.push(done));
        if (began === started) began = undefined;
        return started;
      },
      async play(encoded: string) {
        stop();
        const token = generation;
        await context.resume();
        const bytes = Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0));
        const buffer = await context.decodeAudioData(bytes.buffer);
        if (token !== generation) return;
        const source = context.createBufferSource();
        source.buffer = buffer;
        source.connect(output);
        if (voiceTap) source.connect(voiceTap);
        if (analyser) source.connect(analyser);
        current = source;
        limitRoom();
        return new Promise<number>((resolve) => {
          const started = performance.now();
          source.onended = () => {
            source.disconnect();
            if (current === source) {
              current = undefined;
              limitRoom();
            }
            resolve(started);
          };
          source.start();
        });
      },
    },
    ...(cameraStream
      ? {
          cardeaCamera: {
            setState(next: string) {
              currentState = next;
            },
            state: () => currentState,
            stop: stopCamera,
            loadFace: (payload: LiveFacePayload | PictureFacePayload) => loadFace?.(payload) ?? false,
            loadPictures: (pictures: MeetCameraPictures) => loadPictures?.(pictures),
            liveFace: () => faceStats?.(),
            copies: () => ({ ...copyStats }),
            picture: cameraCanvas,
            ownTracks: () => [...ownTracks],
            sending: () => handedOut.some((track) => track.readyState === 'live' && track.enabled !== false),
          },
        }
      : {}),
  });
}

/** Meet's audio constructors, wrapped by the page script before Meet's own scripts run. */
interface MeetAudioWindow {
  AudioWorkletNode?: new (
    context: { createMediaStreamDestination(): { stream: PageStream } },
    name: string,
    options?: unknown,
  ) => PageNode;
  RTCPeerConnection?: new (
    ...args: unknown[]
  ) => { addEventListener(event: 'track', fn: (event: { track: { kind: string } }) => void): void };
}

interface MeetWindow {
  top: MeetWindow;
  cardeaVoice: {
    startVoiceCopy(): void;
    stopVoiceCopy(): void;
    /** What the meeting hears of Cardea: its voice and the room sound. */
    own(): PageStream;
    pcm(encoded: string): Promise<void>;
    drained(): Promise<number | undefined>;
    play(encoded: string): Promise<number | undefined>;
    stop(): number | undefined;
    roomSound(encoded: string): Promise<void>;
    stopRoomSound(): void;
    /** Joins the meeting's LiveKit room: publishes what the meeting says, plays the agent. */
    liveKit(join: { serverUrl: string; accessToken: string }): Promise<void>;
    leaveLiveKit(): Promise<void>;
  };
  LivekitClient?: LiveKitClient;
  /** The meeting's sound for its recording (page-sound.ts). */
  cardeaSound?: { start(): Promise<void>; stop(): void; peersDone(): void };
  cardeaCamera?: {
    setState(state: string): void;
    state(): string;
    stop(): void;
    /** Starts drawing the live face; false when the page cannot (no WebGL, or no live face asked for). */
    loadFace(payload: LiveFacePayload | PictureFacePayload): boolean;
    loadPictures(pictures: MeetCameraPictures): void;
    /** Whether Meet took the camera and its picture still runs (PANT-4774). */
    sending?(): boolean;
    /** Frame times and fallbacks of the live face, once one is loaded. */
    liveFace(): FrameBudgetStats | undefined;
    /** How many operator copies were made and what they cost the page, in milliseconds. */
    copies(): { count: number; maxMs: number; totalMs: number };
    /** The camera's canvas, for the room picture's own cell. */
    picture: unknown;
    /** The ids of the camera tracks handed to Meet. */
    ownTracks(): string[];
  };
  /** The page bridge for the operator's copy of the camera; present only when the receptionist asked for it. */
  cardeaCameraCopy?: (jpeg: string) => Promise<void> | void;
  /** The page bridge for the operator's copy of the voice; present only when the receptionist asked for it. */
  cardeaVoiceCopy?: (chunk: string) => Promise<void> | void;
  /** The room picture's allowed list, from `installRoomPicture`. */
  cardeaRoom?: { allow(ids: unknown): void };
  /** The page bridge for what became of the live face: one of a few fixed words. */
  cardeaFaceNews?: (news: string) => Promise<void> | void;
  cardeaLiveFaceKit?: LiveFaceKit;
  captionIds?: WeakMap<CaptionElement, number>;
  lastId?: number;
}

/** The part of a DOM element that reading a participant tile needs. */
interface TileElement extends CaptionElement {
  parentElement: TileElement | null;
  closest(selector: string): TileElement | null;
  querySelectorAll(selector: string): ArrayLike<TileElement>;
}

/** The part of a DOM element that finding a tile needs. */
interface Tile {
  querySelector(selector: string): unknown;
  parentElement: Tile | null;
}

/**
 * The people in the call besides the receptionist, by the names on their tiles. Page code: self-contained. A
 * recorder or note-taking bot is no person (D104): with only those left, the receptionist is alone.
 */
export function others(): { name: string; recorder: boolean }[] {
  const bots =
    /\b(?:note ?-?taker|recorder|circleback|otter(?:\.ai| ?pilot)|fireflies|fathom|read\.ai|tl;?dv|avoma|granola|meetgeek|sembly|krisp)\b/i;
  const share = /\s*(?:\(presentation\)|is presenting|['’]s presentation)\s*$/i;
  const names = new Map<string, boolean>();
  for (const more of Array.from(document.querySelectorAll('button[aria-label^="More options for "]'))) {
    const name = (more.getAttribute('aria-label') ?? '').slice('More options for '.length).trim().slice(0, 120);
    // Its own tile is the one with its own camera controls.
    let tile: Tile | null = more as unknown as Tile;
    for (let up = 0; tile && up < 8 && !tile.querySelector('button[aria-label^="Pin "]'); up += 1) {
      if (tile.querySelector('button[aria-label="Backgrounds and effects"], button[aria-label="Reframe"]')) break;
      tile = tile.parentElement;
    }
    const own = tile?.querySelector('button[aria-label="Backgrounds and effects"], button[aria-label="Reframe"]');
    if (name && !own && !share.test(name)) names.set(name, bots.test(name));
  }
  // A tile of somebody else has no such button until it is pointed at; its name label is always there.
  for (const tile of Array.from(document.querySelectorAll('[data-participant-id]')) as unknown as TileElement[]) {
    if (tile.closest('[role="list"]') || tile.getAttribute('data-self') === 'true') continue;
    if (tile.querySelector('button[aria-label="Backgrounds and effects"], button[aria-label="Reframe"]')) continue;
    const labels = new Set(
      Array.from(tile.querySelectorAll('span.notranslate'), (label) => (label.textContent ?? '').trim()),
    );
    labels.delete('');
    const [name] = labels;
    if (name && labels.size === 1 && !share.test(name)) names.set(name.slice(0, 120), bots.test(name));
  }
  return Array.from(names, ([name, recorder]) => ({ name, recorder }));
}

// Only caption rows become speech. Roster keys stay in the browser adapter.
export function snapshot() {
  const state = window;
  state.captionIds ??= new WeakMap();
  const ids = state.captionIds;
  const captions = Array.from(document.querySelectorAll('.nMcdL, [data-caption-id]'), (row) => {
    if (!ids.has(row)) {
      state.lastId = (state.lastId ?? 0) + 1;
      ids.set(row, state.lastId);
    }
    return {
      id: ids.get(row) as number,
      speaker: row.querySelector('.NWpY1d, [data-speaker-name]')?.textContent?.trim().slice(0, 120) ?? '',
      text: row.querySelector('.ygicle, [data-caption-text]')?.textContent?.trim().slice(0, 4000) ?? '',
    };
  });
  // The number on the People button, by the button's name: the class of the number changes with Meet's releases.
  const badge = Array.from(
    document.querySelectorAll('[role="button"][aria-labelledby]') as ArrayLike<TileElement>,
  ).find((button) =>
    /^people$/i.test(document.getElementById(button.getAttribute('aria-labelledby') ?? '')?.textContent?.trim() ?? ''),
  );
  const shown = Array.from(badge?.querySelectorAll('*') ?? [], (part) => part.textContent?.trim() ?? '');
  const count =
    document.querySelector('.uGOf1d')?.textContent?.trim() ?? shown.find((text) => /^\d{1,4}$/.test(text)) ?? '';
  const rows = document.querySelectorAll('[role="list"][aria-label="Participants"] [role="listitem"]');
  const roster = Array.from(rows, (row) =>
    (row.getAttribute('data-participant-id') || row.getAttribute('aria-label') || '').trim().slice(0, 256),
  );
  const complete = roster.length > 0 && roster.every(Boolean);
  // Whether it can hear (PANT-2804): captions are on when their region shows, or the button (named by its
  // label or its text, as the role lookup that presses it names it) offers to turn them off; somebody else is speaking when a tile other than its own says so.
  const labelled = (re: RegExp) =>
    Array.from(document.querySelectorAll('button')).some((b) =>
      re.test((b.getAttribute('aria-label') ?? b.textContent ?? '').trim()),
    );
  const region = document.querySelector('[role="region"][aria-label="Captions"], [data-captions-region]');
  const captionsOn = region !== null || labelled(/^turn off (?:live )?captions/i);
  const othersSpeaking = Array.from(document.querySelectorAll('[data-participant-id][data-speaking="true"]')).some(
    (tile) => tile.getAttribute('data-self') !== 'true',
  );
  const unreadable = !!region?.textContent?.trim() && !captions.some((row) => row.text && row.speaker);
  // Who is in the meeting by participant id and the one name each tile shows (s20-guest-allow), read as
  // the room picture reads them. A tile with no id or not exactly one name is left out: it is never allowed.
  const share = /\s*(?:\(presentation\)|is presenting|['’]s presentation)\s*$/i;
  const tiles: { id: string; name: string }[] = [];
  let others = 0;
  let ownTile = false;
  for (const tile of Array.from(document.querySelectorAll('[data-participant-id]')) as unknown as TileElement[]) {
    if (tile.closest('[role="list"]') || tile.parentElement?.closest('[data-participant-id]')) continue;
    const own = 'button[aria-label="Backgrounds and effects"], button[aria-label="Reframe"]';
    if (tile.getAttribute('data-self') === 'true' || tile.querySelector(own)) {
      ownTile = true;
      continue;
    }
    const labels = new Set<string>();
    const named = '[data-participant-name], [data-self-name], span.notranslate';
    for (const label of Array.from(tile.querySelectorAll(named))) {
      const text = (label.textContent ?? '').trim();
      if (text) labels.add(text.slice(0, 120));
    }
    for (const more of Array.from(tile.querySelectorAll('button[aria-label^="More options for "]'))) {
      const text = (more.getAttribute('aria-label') ?? '').slice('More options for '.length).trim();
      if (text) labels.add(text.slice(0, 120));
    }
    const id = (tile.getAttribute('data-participant-id') ?? '').trim().slice(0, 256);
    const name = labels.size === 1 ? [...labels][0] : undefined;
    if (!(name && share.test(name))) others += 1;
    if (id && name) tiles.push({ id, name });
  }
  return {
    ...(unreadable ? { unreadable: true } : {}),
    captions,
    tiles,
    captionsOn,
    othersSpeaking,
    cameraSending: window.cardeaCamera?.sending?.() === true,
    // With no number to read, the tiles say who is there; alone only when its own tile is seen by itself.
    count: Number(count) || (complete ? roster.length : others > 0 || ownTile ? others + 1 : undefined),
    roster: complete ? roster : undefined,
  };
}

/** A caption still for this long is finished. A number is often said in parts, so one is given longer. */
const SETTLED_MS = 600;
const NUMBER_SETTLED_MS = 1800;

/** How long after somebody starts to speak Meet shows the first words. */
const CAPTION_LAG_MS = 1000;

/**
 * What `text` adds to what was already passed on. Meet goes back over a caption: a full stop becomes a comma,
 * a capital goes. That is not said again; another word or another number is, with its sentence.
 */
function added(sent: string, text: string): string {
  if (text.startsWith(sent)) return text.slice(sent.length).trim();
  const tokens = text.split(/\s+/);
  const before = sent.split(/\s+/).length;
  return words(tokens.slice(0, before).join(' ')) === words(sent) ? tokens.slice(before).join(' ') : text;
}

export function captionReader() {
  const rows = new Map<number, { speaker: string; text: string; sent: string; since: number; began: number }>();
  return (captions: ReturnType<typeof snapshot>['captions'], now: number): MeetingUtterance[] => {
    const fresh: MeetingUtterance[] = [];
    const visible = new Set(captions.map((row) => row.id));
    // Gone before it stood still: Meet shows a few lines, and on a busy computer the looks at it are far apart.
    for (const [id, { speaker, text, sent, began }] of rows) {
      if (visible.has(id)) continue;
      const delta = sent === text ? '' : added(sent, text);
      if (delta) fresh.push({ speaker, text: delta, saidAt: began - CAPTION_LAG_MS });
      rows.delete(id);
    }
    for (const { id, text, speaker } of captions) {
      if (!text || !speaker || /^you(?:\s*\(.*\))?$/i.test(speaker)) continue;
      const last = rows.get(id);
      if (!last || last.text !== text) {
        // Its time is that of its first words: it is passed on only once it stands still, many seconds later.
        const began = last && last.sent !== last.text ? last.began : now;
        rows.set(id, { speaker, text, sent: last?.sent ?? '', since: now, began });
      } else if (last.sent !== text && now - last.since >= (/\d\W*$/.test(text) ? NUMBER_SETTLED_MS : SETTLED_MS)) {
        const delta = added(last.sent, text);
        last.sent = text;
        if (delta) fresh.push({ speaker, text: delta, saidAt: last.began - CAPTION_LAG_MS });
      }
    }
    return fresh;
  };
}

/** The longest it spends on removing others before it leaves anyway. */
const CLEAR_ROOM_MS = 15_000;

export function meetPage(page: Page, capture = false, keepSound = false) {
  const button = (name: RegExp) => page.getByRole('button', { name }).first();
  const hangup = button(/^leave call/i);
  // "Switch here" shows when a stopped service is still counted as in the call.
  const join = button(/^(join now(?: without camera)?|ask to join|switch here)$/i);
  const guest = page.getByRole('textbox', { name: /your name/i }).first();
  const denied = page
    .getByText(/^(?:you can.t join this (?:video )?call|your request to join was denied|you weren.t let in)/i)
    .first();
  const signIn = page.getByText(/^sign in to join/i).first();
  const muted = button(/^turn on microphone/i);
  const live = button(/^turn off microphone/i);
  const allow = button(/^allow microphone(?: and camera)?$/i);
  const problem = button(/^(microphone problem|show more info about microphone permission)/i);
  const recoverMic = async () => {
    const control = live.or(muted).or(problem).or(allow).first();
    // A page that shows no microphone control has nothing to recover.
    if (
      !(await control.waitFor({ timeout: 3000 }).then(
        () => true,
        () => false,
      ))
    )
      return;
    if (await live.isVisible()) return;
    const recovering = (await problem.isVisible()) || (await allow.isVisible());
    if (recovering) {
      if (new URL(page.url()).origin !== 'https://meet.google.com') throw new Error('Left Meet');
      await page.context().grantPermissions(['microphone'], { origin: 'https://meet.google.com' });
      if (await problem.isVisible()) await problem.click({ timeout: 3000 });
      const retry = button(/^(try again|retry microphone)$/i);
      await allow.or(retry).or(live).or(muted).first().waitFor({ timeout: 3000 });
      if (await allow.isVisible()) await allow.click({ timeout: 3000 });
      else if (await retry.isVisible()) await retry.click({ timeout: 3000 });
      await live.or(muted).first().waitFor({ timeout: 3000 });
    }
    if (await muted.isVisible()) await muted.click({ timeout: 3000 });
    await live.waitFor({ timeout: 3000 });
  };

  let admitted = false;
  let receive: ((packet: unknown) => void) | undefined;
  let soundTo: ((packet: unknown) => void) | undefined;
  let installed = false;
  /** Puts a pop-up of Meet's away by the answer that decides nothing (PANT-4301). */
  const putAway = async () => {
    const no = page
      .getByRole('dialog')
      .getByRole('button', { name: /^(?:got it|dismiss|not now|no,? thanks|maybe later|skip)$/i })
      .first();
    if (await no.isVisible()) await no.click({ timeout: 1000 }).catch(() => {});
  };
  /** Captions are per call: on after joining, and again in every room. */
  const ensureCaptions = async () => {
    const item = (name: RegExp) => page.getByRole('menuitem', { name }).first();
    const on = button(/^turn off (?:live )?captions/i)
      .or(item(/^turn off (?:live )?captions/i))
      .first();
    const off = button(/^turn on (?:live )?captions/i)
      .or(item(/^turn on (?:live )?captions/i))
      .first();
    // Meet's newer layout keeps the switch in its "Captions and translation" menu, on the bar or under "More options".
    const menu = button(/^captions and translation/i)
      .or(item(/^captions and translation$/i))
      .first();
    const more = button(/^more options/i);
    await off.or(on).or(menu).or(more).first().waitFor({ timeout: 10000 });
    if (await off.isVisible()) return off.click({ timeout: 3000 });
    if (await on.isVisible()) return;
    if (await page.locator('[role="region"][aria-label="Captions"], [data-captions-region]').count()) return;
    if (!(await menu.isVisible())) await more.click({ timeout: 3000 });
    await menu.or(off).or(on).first().waitFor({ timeout: 3000 });
    try {
      if (await menu.isVisible()) await menu.click({ timeout: 3000 });
      await off.or(on).first().waitFor({ timeout: 5000 });
      if (await off.isVisible()) await off.click({ timeout: 3000 });
    } finally {
      if ((await page.getByRole('dialog', { name: /^captions and translation/i }).count()) || (await on.isVisible()))
        await page.keyboard.press('Escape');
    }
  };
  return {
    admitted: () => admitted,
    async enter(
      url: string,
      displayName: string,
      waiting: () => void,
      camera?: MeetCameraConfig,
      /** livekit-client's UMD bundle, for a meeting heard and spoken through LiveKit. */
      liveKit?: { client: string },
      /** Receives the operator's copy of the camera, a small JPEG twice a second (s20-camera-mirror). */
      onCameraCopy?: (jpeg: Uint8Array) => void,
      /** Receives the operator's copy of the voice, Opus in WebM in 500 ms chunks (s20-voice-listen). */
      onVoiceCopy?: (chunk: Uint8Array) => void,
      /**
       * Receives the room picture, a 640x360 JPEG at most once a second, only when `meetings.room_picture` is
       * `ask` (s20-room-picture). Without it the composer is not installed at all.
       */
      onRoomPicture?: (jpeg: Uint8Array) => void,
      /** Hears why the still picture is shown in place of the live face, and when the face is back. */
      onFace?: (news: MeetFaceNews) => void,
    ): Promise<JoinRefusal | undefined> {
      const { liveFace, states, layers, background, ...small } = camera ?? {
        background: CHARACTER_DEFAULT_BACKGROUND,
        states: {},
      };
      // The kit draws the live face and moves the 2D layers with the same driver (PANT-3430).
      if (liveFace || layers) await page.addInitScript({ content: liveFaceKitScript() });
      if (liveKit) await page.addInitScript({ path: liveKit.client });
      await page.addInitScript(installVoice, {
        ...small,
        background: background.startsWith('data:') ? CHARACTER_DEFAULT_BACKGROUND : background,
        states: {},
        displayName,
        ...(liveKit ? { liveKit: true } : {}),
        ...(liveFace
          ? {
              faceBudget: {
                budgetMs: LIVE_FACE_BUDGET_MS,
                cooldownMs: LIVE_FACE_COOLDOWN_MS,
                maxFallbacks: LIVE_FACE_MAX_FALLBACKS,
              },
            }
          : {}),
      });
      const tellFace = (said: unknown) => {
        const news = faceNews(said);
        if (news) onFace?.(news);
      };
      if (liveFace && onFace) {
        await page
          .exposeBinding('cardeaFaceNews', ({ frame }, said: unknown) => {
            if (frame === page.mainFrame() && new URL(frame.url()).origin === 'https://meet.google.com') tellFace(said);
          })
          .catch(() => {
            /* The meeting goes on without these lines in the log. */
          });
      }
      if (camera && onCameraCopy) {
        // Only Meet's own top frame may hand over a copy, and only a small JPEG data URL is decoded.
        await page
          .exposeBinding('cardeaCameraCopy', ({ frame }, jpeg: unknown) => {
            if (frame !== page.mainFrame() || new URL(frame.url()).origin !== 'https://meet.google.com') return;
            const bytes = cameraCopyBytes(jpeg);
            if (bytes) onCameraCopy(bytes);
          })
          .catch(() => {
            /* The meeting goes on without the operator's copy. */
          });
      }
      if (onVoiceCopy) {
        // The same rule for the voice: Meet's own top frame, small base64 chunks only.
        await page
          .exposeBinding('cardeaVoiceCopy', ({ frame }, chunk: unknown) => {
            if (frame !== page.mainFrame() || new URL(frame.url()).origin !== 'https://meet.google.com') return;
            const bytes = voiceCopyBytes(chunk);
            if (bytes) onVoiceCopy(bytes);
          })
          .catch(() => {
            /* The meeting goes on without the operator's copy of the voice. */
          });
      }
      if (onRoomPicture) {
        // The page draws only allowed tiles; the bridge still takes only Meet's top frame and a JPEG data URL.
        try {
          await page.addInitScript(installRoomPicture);
          await page.exposeBinding('cardeaRoomPicture', ({ frame }, jpeg: unknown) => {
            if (frame !== page.mainFrame() || new URL(frame.url()).origin !== 'https://meet.google.com') return;
            const bytes = roomPictureBytes(jpeg);
            if (bytes) onRoomPicture(bytes);
          });
        } catch {
          /* The meeting goes on without the room picture. */
        }
      }
      if (capture) {
        try {
          await page.exposeBinding('cardeaFrame', ({ frame }, packet: unknown) => {
            if (frame === page.mainFrame() && new URL(frame.url()).origin === 'https://meet.google.com')
              receive?.(packet);
          });
          await page.addInitScript(installReceivers);
          installed = true;
        } catch {
          /* Captions remain available. */
        }
      }
      if (keepSound) {
        try {
          await page.exposeBinding('cardeaSoundFrame', ({ frame }, packet: unknown) => {
            if (frame === page.mainFrame() && new URL(frame.url()).origin === 'https://meet.google.com')
              soundTo?.(packet);
          });
          await page.addInitScript(installPageSound);
        } catch {
          /* The meeting goes on without its sound being kept; starting it says so. */
        }
      }
      // A busy machine or a slow line gets one more try; a closed tab fails the second one at once.
      const load = async () => page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
      await load().catch(load);
      if (new URL(page.url()).origin !== 'https://meet.google.com') return 'sign_in_required';
      if (onVoiceCopy) await page.evaluate(() => window.cardeaVoice?.startVoiceCopy()).catch(() => {});
      // The pictures and the model are large, so they go to the open Meet tab once rather than into every
      // frame's script: a character's pictures there kept Meet from opening at all (PANT-3314).
      await page
        .evaluate((pictures) => window.cardeaCamera?.loadPictures(pictures), { background, states, layers })
        .catch(() => undefined);
      if (liveFace) {
        const taken = await page
          .evaluate((payload) => window.cardeaCamera?.loadFace(payload), liveFace)
          .catch(() => undefined);
        if (taken !== true) tellFace(taken === false ? 'no_graphics' : 'not_taken');
      }
      await join.or(guest).or(denied).or(signIn).first().waitFor({ timeout: 30000 });
      if (await denied.isVisible()) return 'not_admitted';
      if ((await signIn.isVisible()) || !(await page.evaluate(() => Boolean(window.cardeaVoice))))
        return 'sign_in_required';
      if (await guest.isVisible()) {
        await guest.fill(displayName, { timeout: 5000 });
        await join.waitFor({ timeout: 10000 });
      }
      await recoverMic();
      const knock = await join.innerText();
      await join.click({ timeout: 5000 });
      if (/ask to join/i.test(knock)) waiting();
      await hangup.or(denied).or(signIn).first().waitFor({ timeout: 300000 });
      if (await denied.isVisible()) return 'not_admitted';
      if (await signIn.isVisible()) return 'sign_in_required';
      // Invited accounts can see Leave call before a host lets them in.
      const lobby = page.getByText(/^please wait until a meeting host brings you into the call/i).first();
      if (await lobby.isVisible()) {
        if (!/ask to join/i.test(knock)) waiting();
        await lobby.waitFor({ state: 'hidden', timeout: 300000 });
        if (await denied.isVisible()) return 'not_admitted';
        // Neither in nor told no: Meet lets a wait at the door run out like this too.
        if (!(await hangup.isVisible())) return 'waited_out';
      }
      admitted = true;
      await recoverMic();
      // It is in the meeting: captions that cannot be turned on yet are tried again while it reads them.
      await ensureCaptions().catch(() => {});
    },
    async capture(cb?: (packet: unknown) => void) {
      receive = cb;
      return installed && page.evaluate<boolean, boolean | 'pause'>(toggleCapture, cb ? true : 'pause');
    },
    /** Hands over the meeting's sound for its recording until the returned function is called. */
    async sound(cb: (packet: unknown) => void) {
      if (!(await page.evaluate(() => Boolean(window.cardeaSound)))) throw new Error('This tab hands over no sound');
      soundTo = cb;
      await page.evaluate(() => window.cardeaSound?.start());
      return () => {
        if (soundTo !== cb) return;
        soundTo = undefined;
        void page.evaluate(() => window.cardeaSound?.stop()).catch(() => {});
      };
    },
    ensureCaptions,
    /** Turns the camera on when Meet offers that; nothing when it is on or there is no such button. */
    async ensureCamera() {
      const off = button(/^turn on camera/i);
      if (await off.isVisible()) await off.click({ timeout: 3000 });
    },
    /** What the tab shows about breakout rooms; with `act`, presses that prompt's button. */
    rooms: (act?: 'join' | 'return') => page.evaluate(readRooms, act ?? ''),
    async read() {
      if (!(await hangup.isVisible())) {
        const heading = (name: RegExp) => page.getByRole('heading', { name }).first().isVisible();
        if (await heading(/^you(?:.ve| have| were) (?:been )?removed from the meeting$/i)) return 'removed' as const;
        if (await heading(/^the meeting has ended$/i)) return 'ended' as const;
        const dialog = page.getByRole('dialog');
        if (!(await dialog.first().isVisible())) return 'lost' as const;
        // A hint of Meet's lies over the call, which hides the whole bar from a lookup by role. It is still in the
        // call while the button is there: it goes on hearing, and puts a hint with nothing to decide away.
        await putAway();
        const there = page.locator('button[aria-label="Leave call" i]').first();
        if (!(await there.isVisible())) return 'overlay' as const;
      }
      return page.evaluate(snapshot);
    },
    pcm: (audio: Buffer) => page.evaluate((data) => window.cardeaVoice.pcm(data), audio.toString('base64')),
    play: (audio: Uint8Array) =>
      page.evaluate((data) => window.cardeaVoice.play(data), Buffer.from(audio).toString('base64')),
    drained: () => page.evaluate(() => window.cardeaVoice.drained()),
    stop: () => page.evaluate(() => window.cardeaVoice.stop()),
    /** Starts the room sound: `wav` is one seamless loop at its level, played until stopped. */
    roomSound: (wav: Uint8Array) =>
      page.evaluate((data) => window.cardeaVoice.roomSound(data), Buffer.from(wav).toString('base64')),
    stopRoomSound: () => page.evaluate(() => window.cardeaVoice.stopRoomSound()),
    /** Joins the meeting's LiveKit room (s1-livekit-meetings). */
    joinLiveKit: (join: { serverUrl: string; accessToken: string }) =>
      page.evaluate((next) => window.cardeaVoice.liveKit(next), join),
    leaveLiveKit: () => page.evaluate(() => window.cardeaVoice.leaveLiveKit()),
    setCameraState: (state: CharacterState) => page.evaluate((next) => window.cardeaCamera?.setState(next), state),
    /** Replaces the room picture's allowed list: Meet participant ids (s20-guest-allow fills it). */
    setRoomAllowed: (ids: readonly string[]) =>
      page.evaluate((next) => window.cardeaRoom?.allow(next), [...ids]).catch(() => {}),
    others: () => page.evaluate(others),
    /** Host controls are on the bar only for the host of the meeting. */
    hosts: () => button(/^host controls$/i).isVisible(),
    async removePerson(name: string) {
      if (
        !admitted ||
        new URL(page.url()).origin !== 'https://meet.google.com' ||
        !(await this.hosts()) ||
        !(await page.evaluate(others)).some((other) => other.name === name)
      )
        throw new Error('Participant unavailable');
      // Strict locators refuse ambiguous display names.
      const tile = page.getByRole('button', { name: `More options for ${name}`, exact: true });
      await tile.click({ timeout: 2000 });
      await page.getByRole('menuitem', { name: /^remove from the call$/i }).click({ timeout: 2000 });
      await page.getByRole('button', { name: 'Remove', exact: true }).click({ timeout: 2000 });
      await tile.waitFor({ state: 'hidden', timeout: 3000 });
    },
    async clearRoom(onlyIfAlone = false) {
      if (!(await this.hosts())) throw new Error('Host controls unavailable');
      const roster = await page.evaluate(others);
      if (onlyIfAlone && roster.some((other) => !other.recorder)) return;
      const until = Date.now() + CLEAR_ROOM_MS;
      for (const other of roster) {
        if (!other.recorder) continue;
        if (Date.now() >= until) throw new Error('Recorder cleanup timed out');
        await this.removePerson(other.name);
      }
    },
    async endRoom(clear: boolean) {
      const url = new URL(page.url());
      if (!admitted || url.origin !== 'https://meet.google.com' || !(await this.hosts()))
        return 'not_confirmed' as const;
      const endAll = button(/^end (?:the )?call(?: for everyone)?$/i);
      return closeRoom({
        async end() {
          if (!(await endAll.isVisible())) return false;
          await endAll.click({ timeout: 2000 });
          return true;
        },
        recorders: async () => {
          if (clear) await this.clearRoom();
        },
        leave: () => this.leave(true),
        empty: async () => {
          await hangup.waitFor({ state: 'hidden', timeout: 4000 });
          admitted = false;
          // A missing tile or a disconnected page is never evidence of an empty room.
          await page.goto(url.origin + url.pathname, { waitUntil: 'domcontentloaded', timeout: 8000 });
          await join.waitFor({ timeout: 5000 });
          if (new URL(page.url()).origin !== url.origin || new URL(page.url()).pathname !== url.pathname) return false;
          await page
            .getByText(
              /^(?:no one else is here|no one else is in (?:this|the) (?:call|meeting)|you.re the first one here)[.!]?$/i,
            )
            .first()
            .waitFor({ timeout: 4000 });
          return true;
        },
      });
    },
    async leave(everyone = false) {
      if (!admitted || new URL(page.url()).origin !== 'https://meet.google.com') return;
      await page.evaluate(() => window.cardeaVoice?.stopVoiceCopy()).catch(() => {});
      await page.evaluate(() => window.cardeaVoice?.stopRoomSound()).catch(() => {});
      await page.evaluate(() => window.cardeaVoice?.leaveLiveKit()).catch(() => {});
      await page.evaluate(() => window.cardeaCamera?.stop()).catch(() => {});
      if (await hangup.isVisible()) await hangup.click({ timeout: 2000 });
      if (everyone)
        await button(/^end (?:the )?call(?: for everyone)?$/i)
          .click({ timeout: 1500 })
          .catch(() => {});
    },
  };
}
