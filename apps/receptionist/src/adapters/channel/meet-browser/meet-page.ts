import type { Page } from 'playwright-core';
import type { JoinRefusal, MeetingUtterance } from '../../../contracts/meeting.js';

// These globals exist only inside the serialized page callbacks. Keep the server's Node types intact.
interface AudioSource {
  buffer: unknown;
  connect(destination: unknown): void;
  start(): void;
  stop(): void;
  disconnect(): void;
  onended: () => void;
}
interface MediaStreamLike {
  clone(): MediaStreamLike;
  getTracks?(): unknown[];
}
declare const MediaStream: (new (tracks: unknown[]) => MediaStreamLike) | undefined;
interface CanvasContext2D {
  fillStyle: string;
  strokeStyle: string;
  lineWidth: number;
  font: string;
  textAlign: string;
  textBaseline: string;
  fillRect(x: number, y: number, w: number, h: number): void;
  strokeRect(x: number, y: number, w: number, h: number): void;
  fillText(text: string, x: number, y: number, maxWidth?: number): void;
}
interface CanvasElement {
  width: number;
  height: number;
  getContext?(kind: '2d'): CanvasContext2D | null;
  captureStream?(fps?: number): MediaStreamLike;
}
declare const AudioContext: new () => {
  createMediaStreamDestination(): { stream: MediaStreamLike };
  createBufferSource(): AudioSource;
  resume(): Promise<void>;
  decodeAudioData(data: ArrayBuffer): Promise<unknown>;
};
declare const navigator: {
  mediaDevices: { getUserMedia(request?: { audio?: unknown; video?: unknown }): Promise<unknown> };
};
declare const location: { origin: string };
declare const window: MeetWindow;
interface CaptionElement {
  textContent: string | null;
  querySelector(selector: string): CaptionElement | null;
}
declare const document: CaptionElement & {
  querySelectorAll(selector: string): ArrayLike<CaptionElement>;
  createElement?(tag: string): CanvasElement;
};

// Serialized by Playwright before Meet's first script. Never fall back to a physical device.
export function installVoice(displayName?: string) {
  if (location.origin !== 'https://meet.google.com' || window !== window.top) return;
  const context = new AudioContext();
  const output = context.createMediaStreamDestination();
  let camera: MediaStreamLike | undefined;
  const label = displayName?.trim();
  if (label && typeof document !== 'undefined' && typeof document.createElement === 'function') {
    const canvas = document.createElement('canvas');
    canvas.width = 1280;
    canvas.height = 720;
    const ctx = canvas.getContext?.('2d');
    if (ctx) {
      ctx.fillStyle = '#0f172a';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.strokeStyle = '#334155';
      ctx.lineWidth = 4;
      ctx.strokeRect(32, 32, canvas.width - 64, canvas.height - 64);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const parts = label.split(/\s*·\s*/);
      if (parts.length >= 2) {
        ctx.fillStyle = '#f8fafc';
        ctx.font = '600 64px sans-serif';
        ctx.fillText(parts[0] ?? label, canvas.width / 2, canvas.height / 2 - 28, canvas.width - 160);
        ctx.fillStyle = '#94a3b8';
        ctx.font = '400 36px sans-serif';
        ctx.fillText(parts.slice(1).join(' · '), canvas.width / 2, canvas.height / 2 + 44, canvas.width - 160);
      } else {
        ctx.fillStyle = '#f8fafc';
        ctx.font = '600 56px sans-serif';
        ctx.fillText(label, canvas.width / 2, canvas.height / 2, canvas.width - 160);
      }
      camera = canvas.captureStream?.(5);
    }
  }
  navigator.mediaDevices.getUserMedia = async (request) => {
    if (request?.audio && request?.video) {
      if (camera && typeof MediaStream === 'function') {
        const audioTracks = output.stream.clone().getTracks?.() ?? [];
        const videoTracks = camera.clone().getTracks?.() ?? [];
        if (audioTracks.length > 0 && videoTracks.length > 0) {
          return new MediaStream([...audioTracks, ...videoTracks]);
        }
      }
      return output.stream.clone();
    }
    if (request?.video) {
      if (camera) return camera.clone();
      throw new DOMException('No camera', 'NotFoundError');
    }
    if (request?.audio) return output.stream.clone();
    throw new DOMException('No media', 'NotFoundError');
  };
  let current: AudioSource | undefined;
  let generation = 0;
  const stop = () => {
    generation++;
    current?.stop();
    current = undefined;
  };
  Object.assign(window, {
    cardeaVoice: {
      stop,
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
        current = source;
        await new Promise<void>((resolve) => {
          source.onended = () => {
            source.disconnect();
            if (current === source) current = undefined;
            resolve();
          };
          source.start();
        });
      },
    },
  });
}

interface MeetWindow {
  top: MeetWindow;
  cardeaVoice: { play(encoded: string): Promise<void>; stop(): void };
  captionIds?: WeakMap<CaptionElement, number>;
  lastId?: number;
}

// Read only caption rows, never chat, notices or arbitrary live regions.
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
  const count = document.querySelector('.uGOf1d')?.textContent?.trim();
  return { captions, count: count ? Number(count) : undefined };
}

export function captionReader() {
  const rows = new Map<number, { text: string; sent: string; since: number }>();
  return (captions: ReturnType<typeof snapshot>['captions'], now: number): MeetingUtterance[] => {
    const fresh: MeetingUtterance[] = [];
    const visible = new Set(captions.map((row) => row.id));
    for (const id of rows.keys()) if (!visible.has(id)) rows.delete(id);
    for (const { id, text, speaker } of captions) {
      if (!text || !speaker || /^you(?:\s*\(.*\))?$/i.test(speaker)) continue;
      const last = rows.get(id);
      if (!last || last.text !== text) {
        rows.set(id, { text, sent: last?.sent ?? '', since: now });
      } else if (last.sent !== text && now - last.since >= 600) {
        const delta = text.startsWith(last.sent) ? text.slice(last.sent.length).trim() : text;
        last.sent = text;
        if (delta) fresh.push({ speaker, text: delta });
      }
    }
    return fresh;
  };
}

export function meetPage(page: Page) {
  const button = (name: RegExp) => page.getByRole('button', { name }).first();
  const hangup = button(/^leave call/i);
  const join = button(/^(join now|ask to join)$/i);
  const guest = page.getByRole('textbox', { name: /your name/i }).first();
  const denied = page
    .getByText(/^(?:you can.t join this (?:video )?call|your request to join was denied|you weren.t let in)/i)
    .first();
  const signIn = page.getByText(/^sign in to join/i).first();
  const muted = button(/^turn on microphone/i);
  const captions = button(/^turn on captions/i);

  let admitted = false;
  return {
    async enter(url: string, displayName: string, waiting: () => void): Promise<JoinRefusal | undefined> {
      await page.addInitScript(installVoice, displayName);
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
      if (new URL(page.url()).origin !== 'https://meet.google.com') return 'sign_in_required';
      await join.or(guest).or(denied).or(signIn).first().waitFor({ timeout: 30000 });
      if (await denied.isVisible()) return 'not_admitted';
      if ((await signIn.isVisible()) || !(await page.evaluate(() => Boolean(window.cardeaVoice))))
        return 'sign_in_required';
      if (await guest.isVisible()) {
        await guest.fill(displayName, { timeout: 5000 });
        await join.waitFor({ timeout: 10000 });
      }
      if (await muted.isVisible()) await muted.click({ timeout: 3000 });
      const knock = await join.innerText();
      await join.click({ timeout: 5000 });
      if (/ask to join/i.test(knock)) waiting();
      await hangup.or(denied).or(signIn).first().waitFor({ timeout: 300000 });
      if (await denied.isVisible()) return 'not_admitted';
      if (await signIn.isVisible()) return 'sign_in_required';
      admitted = true;
      if (await muted.isVisible()) await muted.click({ timeout: 3000 });
      await captions
        .or(button(/^turn off captions/i))
        .first()
        .waitFor({ timeout: 10000 });
      if (await captions.isVisible()) await captions.click({ timeout: 3000 });
    },
    async read() {
      if (!(await hangup.isVisible())) return undefined;
      return page.evaluate(snapshot);
    },
    play: (audio: Uint8Array) =>
      page.evaluate((data) => window.cardeaVoice.play(data), Buffer.from(audio).toString('base64')),
    stop: () => page.evaluate(() => window.cardeaVoice.stop()),
    async leave() {
      if (admitted && new URL(page.url()).origin === 'https://meet.google.com' && (await hangup.isVisible()))
        await hangup.click({ timeout: 2000 });
    },
  };
}
