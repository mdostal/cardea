// PANT-3749: Meet renamed the class of the number on its People button (seen 28 Dec 2026). With no count the
// receptionist never learned that somebody was there, and stayed silent. Invented names only.
import { Window } from 'happy-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { others, snapshot } from '../../../src/adapters/channel/meet-browser/meet-page.js';

const own = `<div data-participant-id="d/1"><span class="notranslate">Example Desk</span>
  <button aria-label="Reframe"></button><button aria-label="Backgrounds and effects"></button>
  <button aria-label="More options for Example Desk"></button></div>`;
const tile = (id: string, name: string) =>
  `<div data-participant-id="d/${id}"><div><span class="notranslate">${name}</span></div></div>`;
const badge = (n: string) =>
  `<div role="button" aria-haspopup="dialog" aria-labelledby="x-1"><div><img alt=""><div class="zz1"><div>${n}</div></div></div></div>
   <div id="x-1">People</div><button aria-label="Chat with everyone"><span>7</span></button>`;

function page(html: string) {
  const win = new Window({ url: 'https://meet.google.com/abc-defg-hij' });
  win.document.body.innerHTML = html;
  vi.stubGlobal('document', win.document);
  vi.stubGlobal('window', win);
}
afterEach(() => vi.unstubAllGlobals());

it('reads the number of people from the People button whatever its class is', () => {
  page(badge('12') + own + tile('2', 'Sam Lee'));
  expect(snapshot().count).toBe(12);
});

it('counts the tiles when no number can be read, and is alone only beside its own tile', () => {
  page(own + tile('2', 'Sam Lee'));
  expect(snapshot().count).toBe(2);
  page(own);
  expect(snapshot().count).toBe(1);
  page('<div>loading</div>');
  expect(snapshot().count).toBeUndefined();
});

it('names the others by the label on their tiles, without buttons', () => {
  page(badge('3') + own + tile('2', 'Sam Lee') + tile('3', 'Fireflies Recorder'));
  expect(others()).toEqual([
    { name: 'Sam Lee', recorder: false },
    { name: 'Fireflies Recorder', recorder: true },
  ]);
  expect(snapshot().tiles).toEqual([
    { id: 'd/2', name: 'Sam Lee' },
    { id: 'd/3', name: 'Fireflies Recorder' },
  ]);
});
