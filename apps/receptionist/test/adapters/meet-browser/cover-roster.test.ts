import { Window } from 'happy-dom';
import { expect, it, vi } from 'vitest';
import { humanRoster } from '../../../src/adapters/channel/meet-browser/google-meet.js';
import { others, snapshot } from '../../../src/adapters/channel/meet-browser/meet-page.js';
import { operatorPresence } from '../../../src/meetings/cover/presence.js';

it('S19.14 reads Meet tiles, excludes recorder bots and prefers an exact match', async () => {
  const window = new Window();
  try {
    vi.stubGlobal('document', window.document);
    window.document.body.innerHTML = ['Sam', 'Sam Lee', 'Fireflies Recorder']
      .map(
        (name) =>
          `<div><button aria-label="Pin ${name}"></button><button aria-label="More options for ${name}"></button></div>`,
      )
      .join('');
    const tiles = humanRoster(others());
    expect(tiles).toEqual(['Sam', 'Sam Lee']);
    const tracker = operatorPresence({
      names: ['Sam Lee'],
      spoken: 'Sam',
      deadline: 100,
      now: () => 0,
      publish: vi.fn(),
      notice: vi.fn(),
    });
    tracker.roster(tiles.slice(0, 1));
    expect(tracker.current()?.state).toBe('unclear');
    tracker.roster(tiles);
    expect(tracker.current()?.state).toBe('present');
  } finally {
    vi.unstubAllGlobals();
    await window.close();
  }
});

it('excludes screen-share presentation tiles from others, snapshot count and humanRoster', async () => {
  const window = new Window();
  try {
    vi.stubGlobal('window', window);
    vi.stubGlobal('document', window.document);
    window.document.body.innerHTML = [
      '<div data-participant-id="self" data-self="true"><span class="notranslate">Marlow</span></div>',
      '<div data-participant-id="p1"><span class="notranslate">Avery Example</span></div>',
      '<div data-participant-id="p2"><span class="notranslate">Avery Example (Presentation)</span></div>',
      '<div data-participant-id="p3"><span class="notranslate">Riley Sample</span></div>',
      '<div data-participant-id="p4"><span class="notranslate">Riley Sample is presenting</span></div>',
    ].join('');
    expect(others()).toEqual([
      { name: 'Avery Example', recorder: false },
      { name: 'Riley Sample', recorder: false },
    ]);
    expect(snapshot().count).toBe(3);
    expect(
      humanRoster([
        { name: 'Avery Example', recorder: false },
        { name: 'Avery Example (Presentation)', recorder: false },
        { name: "Riley Sample's presentation", recorder: false },
        { name: 'Riley Sample', recorder: false },
      ]),
    ).toEqual(['Avery Example', 'Riley Sample']);
  } finally {
    vi.unstubAllGlobals();
    await window.close();
  }
});
