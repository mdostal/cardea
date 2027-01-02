// The website's face (PANT-3713): the page's own picture, moved by the operator UI's face code, and the 3D
// Doorway built in code. The fixture is the face as it stands in site/index.html.
// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Mesh } from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { rigOf } from '../../src/live/face-scene';
import { DOORWAY_MORPHS, doorwayModel } from '../../src/site-face/doorway-model';
import { MOUTHS, startFace } from '../../src/site-face/face';

const page = readFileSync(resolve(import.meta.dirname, '../../../../site/index.html'), 'utf8');
const REST = MOUTHS.X?.heights ?? [];
const figure = /<figure class="face"[\s\S]*?<\/figure>/.exec(page)?.[0] ?? '';

let reduced = false;
let frames = 0;
let stop: (() => void) | undefined;

beforeEach(() => {
  reduced = false;
  frames = 0;
  document.body.innerHTML = figure;
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes('reduced-motion') ? reduced : false,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal('requestAnimationFrame', () => ++frames);
  vi.stubGlobal('cancelAnimationFrame', () => {});
});
afterEach(() => {
  stop?.();
  stop = undefined;
  vi.unstubAllGlobals();
});

const face = () => document.querySelector<HTMLElement>('[data-face]') as HTMLElement;
const button = (state: string) =>
  face().querySelector<HTMLButtonElement>(`button[data-state="${state}"]`) as HTMLButtonElement;
const bars = () => [...face().querySelectorAll('[data-bar]')].map((bar) => Number(bar.getAttribute('height')));
const shown = (part: string) =>
  [...face().querySelectorAll(`[data-${part}]`)]
    .filter((el) => el.getAttribute('display') !== 'none')
    .map((el) => el.getAttribute(`data-${part}`));

describe('the website face', () => {
  it('reads without the script: the picture is there and the buttons are hidden', () => {
    expect(face().querySelector('svg[data-face-picture]')?.getAttribute('aria-label')).toMatch(/Doorway/);
    expect(face().querySelector<HTMLElement>('[data-face-controls]')?.hidden).toBe(true);
  });

  it('shows the buttons, presses one state at a time and rests when pressed again', () => {
    stop = startFace();
    expect(face().querySelector<HTMLElement>('[data-face-controls]')?.hidden).toBe(false);
    for (const state of ['listening', 'thinking', 'speaking', 'pleased']) {
      button(state).click();
      expect(face().dataset.faceState).toBe(state);
      const pressed = [...face().querySelectorAll('button[data-state]')].filter(
        (b) => b.getAttribute('aria-pressed') === 'true',
      );
      expect(pressed).toEqual([button(state)]);
    }
    button('pleased').click();
    expect(face().dataset.faceState).toBe('idle');
    expect(face().querySelectorAll('button[aria-pressed="true"]')).toHaveLength(0);
    expect(frames).toBeGreaterThan(0);
  });

  it('under reduced motion draws one still frame per state and asks for no animation frame', () => {
    reduced = true;
    stop = startFace();
    // At rest: the opening smile is over, so the outer bars stand level with the middle one.
    const middles = [...face().querySelectorAll('[data-bar]')].map(
      (bar) => Number(bar.getAttribute('y')) + Number(bar.getAttribute('height')) / 2,
    );
    expect(new Set(middles).size).toBe(1);
    button('speaking').click();
    expect(frames).toBe(0);
    // The still speaking frame opens the mouth beyond its rest.
    expect(Math.max(...bars())).toBeGreaterThan(Math.max(...REST));
    expect(shown('eyes')).toHaveLength(1);
    expect(shown('brows')).toHaveLength(1);
    expect(face().querySelector('[data-features]')?.getAttribute('transform')).toMatch(
      /^translate\(0\.00 0\.00\) rotate\(0\.00 /,
    );
    button('speaking').click();
    expect(bars()).toEqual(REST);
  });

  it('offers 3D only where the browser can draw it', () => {
    stop = startFace();
    const toggle = face().querySelector<HTMLButtonElement>('[data-face-3d]');
    expect(toggle?.hidden).toBe(!('WebGLRenderingContext' in window));
  });

  it('does nothing on a page without the face', () => {
    document.body.innerHTML = '<p>No face here.</p>';
    expect(startFace()).toBeUndefined();
  });
});

describe('the 3D Doorway', () => {
  it('is a glTF binary the operator UI face scene reads, with every shape the face moves', async () => {
    for (const dark of [false, true]) {
      const bytes = doorwayModel(dark);
      expect(new TextDecoder().decode(new Uint8Array(bytes, 0, 4))).toBe('glTF');
      const rig = await rigOf(bytes);
      const names = new Set<string>();
      rig.root.traverse((node) => {
        for (const name of Object.keys((node as Mesh).morphTargetDictionary ?? {})) names.add(name);
      });
      for (const morph of DOORWAY_MORPHS) expect(names).toContain(morph);
    }
  });
});
