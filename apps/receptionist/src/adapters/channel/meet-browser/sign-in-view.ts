import { lstatSync, mkdirSync } from 'node:fs';
import type { Page } from 'playwright-core';
import { type AttachedChrome, attachChrome } from './attach.js';
import { profileOf, stableChrome } from './chrome.js';
import { createDisplay } from './display.js';

export type ViewInput = { key: string } | { x: number; y: number };
export interface SignInView {
  frame(): Promise<string | null>;
  input(event: ViewInput): Promise<void>;
  close(): Promise<void>;
}

const actions = new Set([
  'Tab',
  'Shift+Tab',
  'Enter',
  'Backspace',
  'Delete',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Escape',
  'Home',
  'End',
  'PageDown',
  'PageUp',
]);

// Only the dedicated sign-in tab. No client-supplied URLs, shortcuts or CDP methods.
export async function castSignIn(page: Page, close: () => Promise<void>): Promise<SignInView> {
  const cdp = await page.context().newCDPSession(page);
  const width = 1024,
    height = 700;
  await page.setViewportSize({ width, height });
  await page.bringToFront();
  let pending: ((data: string | null) => void) | undefined;
  let started = false;
  cdp.on('Page.screencastFrame', ({ data, sessionId }) => {
    pending?.(data);
    void cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
  });
  function check() {
    if (page.isClosed() || new URL(page.url()).origin !== 'https://accounts.google.com')
      throw new Error('Sign-in ended');
  }
  return {
    async frame() {
      check();
      if (pending) throw new Error('Already streaming');
      // Deliver directly to a waiting request. Drop intervening frames. Restart after
      // a quiet interval to refresh a static page even if its last update was dropped.
      const next = new Promise<string | null>((resolve) => {
        const timer = setTimeout(() => pending?.(null), 1000);
        pending = (data) => {
          clearTimeout(timer);
          pending = undefined;
          resolve(data);
        };
      });
      if (!started) {
        await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 80 });
        started = true;
      }
      const image = await next;
      if (!image) {
        await cdp.send('Page.stopScreencast');
        started = false;
      }
      check();
      return image;
    },
    async input(event) {
      check();
      if ('x' in event) await page.mouse.click(event.x * width, event.y * height);
      else if (actions.has(event.key)) await page.keyboard.press(event.key);
      else if (/^[^\p{Cc}\p{Cs}]$/u.test(event.key)) await page.keyboard.insertText(event.key);
    },
    async close() {
      pending?.(null);
      await close();
    },
  };
}

export async function openSignInView(dir: string): Promise<SignInView> {
  // Protocol tracing can record both screencast frames and typed secrets.
  if (process.env.DEBUG || process.env.PWDEBUG) throw new Error('Disable protocol tracing before sign-in');
  const binary = stableChrome();
  if (!binary) throw new Error('Chrome unavailable');
  const profile = profileOf(dir);
  mkdirSync(profile, { recursive: true, mode: 0o700 });
  if (!lstatSync(profile).isDirectory()) throw new Error('Invalid profile');
  const display = createDisplay({ choice: 'auto', existingOk: false });
  let chrome: AttachedChrome | undefined;
  async function close() {
    try {
      await chrome?.close();
    } finally {
      await display.stop();
    }
  }
  try {
    const { env } = await display.acquire();
    chrome = await attachChrome(dir, { binary, env, ownedOnly: true });
    const page = await chrome.newPage();
    await page.goto('https://accounts.google.com/ServiceLogin?continue=https%3A%2F%2Faccounts.google.com%2F', {
      waitUntil: 'domcontentloaded',
      timeout: 30000,
    });
    return await castSignIn(page, close);
  } catch (error) {
    await close();
    throw error;
  }
}
