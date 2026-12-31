// PANT-4774: a server has no camera, or video parts that are none (a decoder, an image processor), openable or not.
// Meet reads the list of devices first and asks for a picture only when a camera is on it, so the page it is given
// names Cardea's own camera and no other. The joiner's page script runs in a real Chromium on a page of our own.
import { type Browser, chromium } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { defaultMeetCamera } from '../../../src/adapters/channel/meet-browser/camera.js';
import { installVoice } from '../../../src/adapters/channel/meet-browser/meet-page.js';
import { findChromium } from './chromium.js';

/** What the page has that this file uses inside it; the code handed to `evaluate` runs in Chromium. */
interface PageMedia {
  enumerateDevices(): Promise<Listed[]>;
  getUserMedia(request: unknown): Promise<PageStream>;
}
interface PageStream {
  getTracks(): { stop(): void }[];
}
declare const navigator: { mediaDevices: PageMedia };
declare const MediaStream: new () => PageStream;
declare const document: {
  querySelector(css: string): { srcObject: unknown; play(): Promise<void>; videoWidth: number; videoHeight: number };
};
declare const window: {
  opened?: boolean;
  cardeaCamera?: { sending?(): boolean; loadPictures(camera: unknown): Promise<unknown> | unknown };
};

const CHROMIUM = findChromium();
const LINK = 'https://meet.google.com/abc-defg-hij';
interface Listed {
  kind: string;
  deviceId: string;
  label: string;
}
const part = (label: string, at: number): Listed => ({ kind: 'videoinput', deviceId: `part-${at}`, label });
/** What different machines list, and whether opening one of their own devices would work. */
const MACHINES: { title: string; list: Listed[]; opens: boolean }[] = [
  { title: 'no device at all', list: [], opens: false },
  { title: 'video parts nobody may open', list: [part('hevc-dec', 1), part('isp-output0', 2)], opens: false },
  { title: 'video parts that open', list: [part('hevc-dec', 1), part('isp-output0', 2)], opens: true },
  {
    title: 'a real camera and microphone',
    list: [part('Webcam', 1), { kind: 'audioinput', deviceId: 'mic', label: 'Desk microphone' }],
    opens: true,
  },
];

describe.skipIf(CHROMIUM === undefined)('PANT-4774 the camera on a machine without one (real Chromium)', () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await chromium.launch({
      executablePath: CHROMIUM,
      headless: true,
      args: ['--disable-gpu', '--mute-audio', '--autoplay-policy=no-user-gesture-required'],
    });
  });
  afterAll(async () => {
    await browser?.close();
  });

  for (const machine of MACHINES) {
    it(`${machine.title}: the meeting takes Cardea's picture`, async () => {
      const camera = defaultMeetCamera();
      if (!camera) throw new Error('no default picture');
      const context = await browser.newContext();
      try {
        const page = await context.newPage();
        await page.route('**/*', (route) =>
          route.fulfill({
            status: 200,
            contentType: 'text/html',
            body: '<!doctype html><video muted autoplay></video>',
          }),
        );
        // The machine under it, before Cardea's script: its devices, and a count of attempts to open one.
        await page.addInitScript(({ list, opens }) => {
          const media = navigator.mediaDevices;
          media.enumerateDevices = async () => list;
          media.getUserMedia = async () => {
            window.opened = true;
            if (!opens) throw new DOMException('no access', 'NotReadableError');
            return new MediaStream();
          };
        }, machine);
        await page.addInitScript({ content: 'globalThis.__name = (fn) => fn;' });
        await page.addInitScript(installVoice, { ...camera, displayName: 'Example Desk' });
        await page.goto(LINK);
        await page.evaluate((c) => window.cardeaCamera?.loadPictures(c), camera);
        const seen = await page.evaluate(async () => {
          const before = window.cardeaCamera?.sending?.();
          const devices = await navigator.mediaDevices.enumerateDevices();
          const cameras = devices.filter(({ kind }) => kind === 'videoinput');
          const chosen = cameras[0];
          if (!chosen) return { cameras: [], before };
          const stream = await navigator.mediaDevices.getUserMedia({
            video: { deviceId: { exact: chosen.deviceId } },
          });
          const video = document.querySelector('video');
          video.srcObject = stream;
          await video.play();
          await new Promise((resolve) => setTimeout(resolve, 300));
          const sending = window.cardeaCamera?.sending?.();
          for (const track of stream.getTracks()) track.stop();
          return {
            cameras: cameras.map(({ label }) => label),
            microphones: devices.filter(({ kind }) => kind === 'audioinput').map(({ label }) => label),
            before,
            size: [video.videoWidth, video.videoHeight],
            sending,
            after: window.cardeaCamera?.sending?.(),
            opened: Boolean(window.opened),
          };
        });
        expect(seen).toEqual({
          cameras: ['Cardea camera'],
          microphones: ['Cardea voice'],
          before: false,
          size: [1280, 720],
          sending: true,
          after: false,
          opened: false,
        });
      } finally {
        await context.close();
      }
    });
  }
});
