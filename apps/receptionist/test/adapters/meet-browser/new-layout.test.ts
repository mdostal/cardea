// Google Meet's layout of December 2026: the captions switch in a menu, guests waiting in the People
// panel, "Switch here", and audio decoded by the page's own worklet. Placeholder names and links only.
import { Window } from 'happy-dom';
import { type Browser, chromium, type Page } from 'playwright-core';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { knockDialog } from '../../../src/adapters/channel/meet-browser/admission.js';
import { meetPage } from '../../../src/adapters/channel/meet-browser/meet-page.js';
import { installReceivers, toggleCapture } from '../../../src/adapters/channel/meet-browser/remote-audio.js';
import { findChromium } from './chromium.js';

const path = '/abc-defg-hij';
afterEach(() => vi.unstubAllGlobals());

const browserPath = findChromium();
describe.skipIf(!browserPath)('the captions switch', () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await chromium.launch({ executablePath: browserPath, headless: true });
  }, 60_000);
  afterAll(() => browser?.close());

  const menu = (inside: string) => `
    <button aria-label="Leave call">Leave</button>
    <button aria-label="Captions and translation" onclick="menu.hidden=false">CC</button>
    <div id="menu" hidden role="dialog" aria-label="Captions and translation">${inside}</div>
    <script>window.presses=[];addEventListener('keydown',(e)=>{presses.push(e.key);if(e.key==='Escape')menu.hidden=true})</script>`;
  const on = `<button aria-label="Turn on captions" onclick="presses.push('on');const r=document.createElement('div');r.setAttribute('role','region');r.setAttribute('aria-label','Captions');document.body.append(r)">On</button>`;
  const presses = (page: Page) => page.evaluate('presses') as Promise<string[]>;

  it('is turned on once through the menu, which is closed again', async () => {
    const page = await browser.newPage();
    await page.setContent(menu(on));
    const meet = meetPage(page);
    await meet.ensureCaptions();
    expect(await presses(page)).toEqual(['on', 'Escape']);
    await meet.ensureCaptions();
    expect(await presses(page)).toEqual(['on', 'Escape']);
    await page.close();
  }, 60_000);

  it('closes the menu when the switch is not in it, and says so', async () => {
    const page = await browser.newPage();
    await page.setContent(menu('No captions here'));
    await expect(meetPage(page).ensureCaptions()).rejects.toThrow();
    expect(await presses(page)).toEqual(['Escape']);
    await page.close();
  }, 60_000);

  it('goes on hearing behind a hint of Meet, and puts the hint away', async () => {
    const page = await browser.newPage();
    const call = (hint: string) => `
      <div id="call" aria-hidden="true"><button aria-label="Leave call">Leave</button>
        <button aria-label="Turn off live captions">CC</button>
        <div data-caption-id="1"><b data-speaker-name>Robin Baker</b><p data-caption-text>The hall is free.</p></div></div>
      <div id="hint" role="dialog">Others may see your video differently ${hint}</div>`;
    await page.setContent(
      call('<button onclick="hint.remove();call.removeAttribute(\'aria-hidden\')">Got it</button>'),
    );
    const heard = { captionsOn: true, captions: [{ speaker: 'Robin Baker', text: 'The hall is free.' }] };
    expect(await meetPage(page).read()).toMatchObject(heard);
    expect(await page.locator('#hint').count()).toBe(0);
    // One it cannot put away: it hears all the same.
    await page.setContent(call('<button>Decide</button>'));
    expect(await meetPage(page).read()).toMatchObject(heard);
    expect(await page.locator('#hint').count()).toBe(1);
    // Other pop-ups, as the one of 29 December 2026, are put away by the answer that decides nothing (PANT-4301).
    for (const answer of ['Not now', 'Dismiss', 'No thanks', 'Maybe later', 'Skip']) {
      const close = "hint.remove();call.removeAttribute('aria-hidden')";
      const yes = '<button onclick="window.said=\'yes\'">Try it</button>';
      await page.setContent(call(`${yes}<button onclick="${close}">${answer}</button>`));
      expect(await meetPage(page).read(), answer).toMatchObject(heard);
      expect(await page.locator('#hint').count(), answer).toBe(0);
      expect(await page.evaluate('window.said'), answer).toBeUndefined();
    }
    // With no call behind it, it is an overlay.
    await page.setContent('<div role="dialog">Something else</div>');
    expect(await meetPage(page).read()).toBe('overlay');
    await page.close();
  }, 60_000);

  it('takes "Switch here" as the way in, and stays in the call without captions', async () => {
    const page = await browser.newPage();
    await page.route('https://meet.google.com/**', (route) =>
      route.fulfill({
        contentType: 'text/html',
        body: `<button onclick="this.remove();const b=document.createElement('button');b.setAttribute('aria-label','Leave call');b.textContent='Leave';document.body.append(b)">Switch here</button><script>window.cardeaVoice={}</script>`,
      }),
    );
    const waiting = vi.fn();
    const refused = await meetPage(page).enter(`https://meet.google.com${path}`, 'Example Desk', waiting);
    expect(refused).toBeUndefined();
    expect(waiting).not.toHaveBeenCalled();
    await page.close();
  }, 60_000);
});

it('opens the People panel when a notice says somebody waits, then admits only the named guest', async () => {
  const win = new Window({ url: `https://meet.google.com${path}` });
  try {
    vi.stubGlobal('document', win.document);
    vi.stubGlobal('location', win.location);
    const clicks: string[] = [];
    const show = (html: string) => {
      win.document.body.innerHTML = `<button aria-label="Host controls"></button>${html}`;
      for (const el of win.document.querySelectorAll('button,[role="button"]'))
        el.addEventListener('click', () => void clicks.push(el.getAttribute('aria-label') ?? el.textContent ?? ''));
    };
    const notice = (text: string) =>
      `<div role="region" aria-label="Call feature notifications and actions"><div role="button">${text}</div></div>`;
    show(notice('Example Guest raised a hand'));
    expect(knockDialog({ path })).toEqual([]);
    expect(clicks).toEqual([]);

    show(notice('2 guests waiting'));
    expect(knockDialog({ path })).toEqual([]);
    expect(clicks).toEqual(['2 guests waiting']);

    clicks.length = 0;
    show(`${notice('2 guests waiting')}
      <div role="region" aria-label="Waiting to be admitted 2">
        <button aria-label="Admit all">Admit all</button>
        <button aria-label="Admit Example Guest">Admit</button><button aria-label="Admit Example Visitor">Admit</button>
      </div>
      <div role="region" aria-label="In the meeting"><button aria-label="Admit Somebody Else">Admit</button></div>`);
    expect(knockDialog({ path })).toEqual(['Example Guest', 'Example Visitor']);
    expect(clicks).toEqual([]);
    knockDialog({ path, action: { name: 'Example Guest', deny: false } });
    expect(clicks).toEqual(['Admit Example Guest']);
  } finally {
    await win.happyDOM.close();
  }
});

it("listens to the page's own audio decoder, and no longer to the receivers it left silent", () => {
  const packets: { id: number; audio?: string }[] = [];
  const processors: { onaudioprocess?: (e: unknown) => void }[] = [];
  const connected: unknown[] = [];
  class Peer {
    track!: (event: unknown) => void;
    addEventListener(_: string, fn: (event: unknown) => void) {
      this.track = fn;
    }
  }
  class Worklet {
    readonly numberOfOutputs = 3;
    connect(to: unknown, output: number) {
      connected.push([to, output]);
    }
  }
  const audioTrack = (id: string) => ({ kind: 'audio', id, addEventListener: vi.fn() });
  const destination = { stream: { getAudioTracks: () => [audioTrack('decoded')] } };
  const top = {
    RTCPeerConnection: Peer,
    AudioWorkletNode: Worklet as unknown as new (context: unknown, name: string) => Worklet,
    cardeaFrame: async (packet: { id: number; audio?: string }) => void packets.push(packet),
  };
  vi.stubGlobal('window', Object.assign(top, { top }));
  vi.stubGlobal('location', { origin: 'https://meet.google.com' });
  vi.stubGlobal('document', { querySelectorAll: () => [] });
  vi.stubGlobal('MediaStream', class {});
  vi.stubGlobal(
    'Audio',
    class {
      async play() {}
      pause() {}
    },
  );
  vi.stubGlobal(
    'AudioContext',
    class {
      async resume() {}
      async close() {}
      createMediaStreamSource() {
        return { connect: vi.fn(), disconnect: vi.fn() };
      }
      createScriptProcessor() {
        const node = { connect: vi.fn(), disconnect: vi.fn(), onaudioprocess: undefined };
        processors.push(node);
        return node;
      }
    },
  );
  installReceivers();
  new top.RTCPeerConnection().track({ track: audioTrack('receiver'), streams: [] });
  toggleCapture(true);
  const send = (at: number, level: number) =>
    processors[at]?.onaudioprocess?.({
      inputBuffer: { getChannelData: () => new Float32Array(512).fill(level) },
    });
  const context = { createMediaStreamDestination: () => destination };
  // Another worklet of the page changes nothing: the receiver is still the one it hears.
  new top.AudioWorkletNode(context, 'volume-meter');
  expect(processors).toHaveLength(1);
  send(0, 0.25);
  expect(packets.map((p) => p.id)).toEqual([1]);

  new top.AudioWorkletNode(context, 'neteq-processor');
  // One output for each voice heard at once: all of them, or one person is all it hears.
  expect(connected).toEqual([0, 1, 2].map((output) => [destination, output]));
  expect(processors).toHaveLength(4);
  packets.length = 0;
  send(0, 0);
  send(1, 0.5);
  send(3, 0.5);
  expect(packets.map((p) => p.id)).toEqual([2, 4]);
  expect(Buffer.from(packets[0]?.audio ?? '', 'base64').readInt16LE(0)).toBe(16384);
  toggleCapture(false);
});
