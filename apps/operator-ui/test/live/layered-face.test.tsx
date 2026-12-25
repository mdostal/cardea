// The moving 2D face (PANT-3430) in the operator UI, with a test character built here: one layer image per eye,
// brow and mouth variant. The clock and the animation frames are the test's, so a blink, a word and an
// interruption run frame by frame.
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VOWELS, vowel } from '../../../receptionist/test/support/vowels.ts';
import type { PlayedSound } from '../../src/live/face-motion';
import { LayeredFace } from '../../src/live/LayeredFace';

const id = (n: number) => n.toString(16).padStart(64, '0');
const LAYERS = {
  body: id(1),
  eyes: { open: id(2), closed: id(3), wide: id(4), squint: id(5) },
  brows: { neutral: id(6), raised: id(7), furrowed: id(8) },
  mouth: { A: id(9), B: id(10), C: id(11), D: id(12), E: id(13), F: id(14), G: id(15), H: id(16), X: id(17) },
};
const IMAGES = new Map(
  [LAYERS.body, ...Object.values(LAYERS.eyes), ...Object.values(LAYERS.brows), ...Object.values(LAYERS.mouth)].map(
    (key) => [key, `data:image/png;base64,${key}`],
  ),
);
const STATES = ['idle', 'listening', 'thinking', 'speaking', 'pleased', 'sorry', 'confused', 'goodbye'];
const RATE = 48_000;

let reduced = false;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance', 'setTimeout'] });
  // One seed for the blinks and head moves, so that no blink lands on the one frame a test looks at.
  vi.spyOn(Math, 'random').mockReturnValue(0.5);
  reduced = false;
  window.matchMedia = ((query: string) => ({
    matches: query.includes('reduced-motion') && reduced,
    media: query,
    addEventListener() {},
    removeEventListener() {},
  })) as unknown as typeof window.matchMedia;
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function face(state: string, sound?: () => PlayedSound | undefined) {
  const { container, rerender } = render(
    <LayeredFace layers={LAYERS} images={IMAGES} state={state} alt={`Character ${state}`} sound={sound} />,
  );
  const element = () => container.querySelector('.layered-face') as HTMLElement;
  const read = () => ({
    eyes: element().dataset.eyes,
    brows: element().dataset.brows,
    mouth: element().dataset.mouth,
    transform: element().style.transform,
  });
  /** Runs `ms` of frames at 60 a second and returns what each one drew. */
  const run = (ms: number) => {
    const seen: ReturnType<typeof read>[] = [];
    for (let t = 0; t < ms; t += 16) {
      act(() => {
        vi.advanceTimersByTime(16);
      });
      seen.push(read());
    }
    return seen;
  };
  return { container, element, read, run, rerender };
}

/** A sung vowel played from the start of the test; `cut` stops it, as an interruption does. */
function singer(shape: keyof typeof VOWELS) {
  const sound = vowel(VOWELS[shape], 120, RATE, 4);
  let playing = true;
  const started = performance.now();
  return {
    sound: (): PlayedSound | undefined => {
      if (!playing) return { samples: new Float32Array(2048), rate: RATE };
      const at = Math.round(((performance.now() - started) / 1000) * RATE) % (sound.length - 2048);
      return { samples: sound.subarray(at, at + 2048), rate: RATE };
    },
    cut: () => {
      playing = false;
    },
  };
}

describe('the 2D face from layers (PANT-3430)', () => {
  it('closes the eyes fully in a blink, and opens them again', () => {
    const { run } = face('idle');
    const eyes = run(8000).map((frame) => frame.eyes);
    expect(eyes).toContain('closed');
    expect(eyes.filter((e) => e === 'closed').length).toBeLessThan(eyes.length / 10);
    expect(eyes).toContain('open');
  });

  it('draws a different mouth for each of the five vowels', () => {
    const mouths: Record<string, string | undefined> = {};
    for (const shape of ['aa', 'ih', 'ou', 'ee', 'oh'] as const) {
      const voice = singer(shape);
      const { run } = face('speaking', voice.sound);
      mouths[shape] = run(400).at(-1)?.mouth;
      cleanup();
    }
    expect(mouths).toEqual({ aa: 'D', ih: 'C', ou: 'F', ee: 'B', oh: 'E' });
  });

  it('shuts the mouth within 150 ms of an interruption', () => {
    const voice = singer('aa');
    const { run } = face('speaking', voice.sound);
    expect(run(400).at(-1)?.mouth).toBe('D');
    voice.cut();
    const after = run(400).map((frame) => frame.mouth);
    const shut = after.indexOf('X');
    expect(shut).toBeGreaterThanOrEqual(0);
    expect((shut + 1) * 16).toBeLessThanOrEqual(150);
    expect(after.slice(shut).every((mouth) => mouth === 'X')).toBe(true);
  });

  it('gives each conversation state its own look', () => {
    const looks: Record<string, string> = {};
    for (const state of STATES) {
      const { run } = face(state, state === 'speaking' ? singer('aa').sound : undefined);
      const last = run(600).at(-1);
      looks[state] = `${last?.eyes}/${last?.brows}/${last?.mouth}`;
      cleanup();
    }
    expect(new Set(Object.values(looks)).size).toBe(STATES.length);
    expect(looks).toMatchObject({
      pleased: 'squint/raised/X',
      thinking: 'open/furrowed/X',
      speaking: 'open/neutral/D',
    });
  });

  it('follows a change of state while it is shown', () => {
    const { run, rerender } = face('idle');
    run(100);
    rerender(<LayeredFace layers={LAYERS} images={IMAGES} state="thinking" alt="Character thinking" />);
    expect(run(500).at(-1)?.brows).toBe('furrowed');
  });

  it('moves the head a little, and not at all under reduced motion', () => {
    const moving = face('thinking').run(600).at(-1)?.transform ?? '';
    expect(moving).toMatch(/rotate\(-?[1-9]/);
    cleanup();
    reduced = true;
    const frames = face('idle').run(8000);
    expect(frames.every((frame) => frame.transform === 'translate(0px, 0px) rotate(0deg)')).toBe(true);
    expect(frames.some((frame) => frame.eyes === 'closed')).toBe(false);
  });

  it('draws the nearest variant a character has when it lacks one', () => {
    const fewer = { body: LAYERS.body, eyes: { open: LAYERS.eyes.open }, mouth: { X: LAYERS.mouth.X } };
    const { container } = render(
      <LayeredFace layers={fewer} images={IMAGES} state="pleased" alt="Character pleased" />,
    );
    const element = container.querySelector('.layered-face') as HTMLElement;
    expect({ ...element.dataset }).toEqual({ eyes: 'open', mouth: 'X' });
    expect(container.querySelectorAll('img')).toHaveLength(3);
  });
});
