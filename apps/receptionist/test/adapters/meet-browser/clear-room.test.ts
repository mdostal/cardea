// S16.22 and S16.23: ending a Google Meet for everybody (D104). The page is Meet's December 2026 layout as seen in a
// real room: no "end for everyone" choice when the host leaves, "Remove from the call" in each tile's menu.
import { type Browser, chromium, type Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { meetPage, others } from '../../../src/adapters/channel/meet-browser/meet-page.js';
import { findChromium } from './chromium.js';

const browserPath = findChromium();
describe.skipIf(!browserPath)('clearing the room', () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await chromium.launch({ executablePath: browserPath, headless: true, args: ['--disable-gpu'] });
  }, 60_000);
  afterAll(() => browser?.close());

  async function room(names: string[], host = true): Promise<Page> {
    const page = await browser.newPage();
    const tiles = names
      .map(
        (name) => `<div class="tile"><button aria-label="Pin ${name} to your main screen">p</button>
          <span><span><button aria-label="More options for ${name}" data-name="${name}">m</button></span></span></div>`,
      )
      .join('');
    await page.route('https://meet.google.com/**', (route) =>
      route.fulfill({
        contentType: 'text/html',
        body: `<button id="join">Join now</button><main>${tiles}
          <div class="tile"><button aria-label="Backgrounds and effects">b</button><button aria-label="More options for Example Desk notetaker">m</button></div></main>
          <button aria-label="Turn off captions">c</button>${host ? '<button aria-label="Host controls">h</button>' : ''}
          <script>window.cardeaVoice={};window.log=JSON.parse(sessionStorage.getItem('log')||'[]');
          if(log.includes('left')&&sessionStorage.getItem('empty')==='true'){
            const status=document.createElement('p');status.textContent='No one else is here';document.body.append(status);
          }
          join.onclick=()=>{join.remove();const b=document.createElement('button');b.setAttribute('aria-label','Leave call');b.textContent='Leave';b.onclick=()=>{log.push('left');sessionStorage.setItem('log',JSON.stringify(log));sessionStorage.setItem('empty',String(!document.querySelector('[data-name]')));b.remove()};document.body.append(b)};
          document.querySelectorAll('[data-name]').forEach((m)=>m.onclick=()=>{const i=document.createElement('div');i.setAttribute('role','menuitem');i.textContent='Remove from the call';i.onclick=()=>{i.remove();const r=document.createElement('button');r.textContent='Remove';r.onclick=()=>{r.remove();log.push(m.dataset.name);m.closest('.tile').remove()};document.body.append(r)};document.body.append(i)});
          </script>`,
      }),
    );
    return page;
  }
  const leave = async (page: Page, everyone: boolean) => {
    const meet = meetPage(page);
    expect(await meet.enter('https://meet.google.com/abc-defg-hij', 'Example Desk', () => {})).toBeUndefined();
    if (everyone && (await meet.hosts())) {
      expect(await meet.endRoom(true)).toBe('not_confirmed');
    } else {
      if (await meet.hosts()) await meet.clearRoom(true);
      await meet.leave(everyone);
    }
    return page.evaluate('log');
  };

  it('tells recorders from people, and leaves its own tile out', async () => {
    const page = await room(["Riley's Circleback", 'Note Taker - Eva', 'Riley Example']);
    await page.goto('https://meet.google.com/abc-defg-hij');
    expect(await page.evaluate(others)).toEqual([
      { name: "Riley's Circleback", recorder: true },
      { name: 'Note Taker - Eva', recorder: true },
      { name: 'Riley Example', recorder: false },
    ]);
    await page.close();
  }, 60_000);

  it('checks the lobby after removing two recorders and leaving', async () => {
    const page = await room(['Recorder A', 'Recorder B']);
    const meet = meetPage(page);
    await meet.enter('https://meet.google.com/abc-defg-hij', 'Example Desk', () => {});
    expect(await meet.endRoom(true)).toBe('empty');
    expect(await page.evaluate('log')).toEqual(['Recorder A', 'Recorder B', 'left']);
    await page.close();
  }, 60000);
  it('without an end choice it removes only recorders and cannot confirm an occupied room', async () => {
    const page = await room(["Riley's Circleback", 'Riley Example']);
    expect(await leave(page, true)).toEqual(["Riley's Circleback", 'left']);
    await page.close();
  }, 60_000);

  it('removes recorders that would keep the call open after the last person left', async () => {
    const page = await room(["Riley's Circleback", 'Note Taker - Eva']);
    expect(await leave(page, false)).toEqual(["Riley's Circleback", 'Note Taker - Eva', 'left']);
    await page.close();
  }, 60_000);

  it('removes nobody while a person is there and it only leaves', async () => {
    const page = await room(["Riley's Circleback", 'Riley Example']);
    expect(await leave(page, false)).toEqual(['left']);
    await page.close();
  }, 60_000);

  it('removes nobody where it is not the host', async () => {
    const page = await room(['Riley Example'], false);
    expect(await leave(page, true)).toEqual(['left']);
    await page.close();
  }, 60_000);
});
