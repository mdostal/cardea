// PANT-4293: the Background sound part of Customize with a fake client. Nothing sounds before a press, a second
// press and leaving the page end it, a voice sample is never paid for without the question first, and a sound of
// one's own is checked in the page. The browser test (e2e/room-sound.e2e.ts) does it against the real service.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { OperationInput, OperationOutput } from '../../src/api/operations';
import { ServicesProvider } from '../../src/app/services';
import { OWN_SOUND, OwnSoundError, readOwnSound, wavOf } from '../../src/customize/own-sound';
import { levelWords, SoundPart } from '../../src/customize/SoundPart';
import { createFakeClient, type Handlers } from '../support/fake-client';
import { fakeServices } from '../support/render';

type Preview = OperationOutput<'room_sound.preview'>;
const WAV = 'data:audio/wav;base64,UklGRg==';

class FakeAudio {
  static made: FakeAudio[] = [];
  src = '';
  paused = true;
  onended: (() => void) | null = null;
  constructor() {
    FakeAudio.made.push(this);
  }
  play() {
    this.paused = false;
    return Promise.resolve();
  }
  pause() {
    this.paused = true;
  }
}
const sounding = () => FakeAudio.made.filter((one) => !one.paused && one.src === WAV).length;

beforeEach(() => {
  FakeAudio.made = [];
  vi.stubGlobal('Audio', FakeAudio);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function show(
  over: {
    clips?: object[];
    choice?: string;
    own?: string;
    preview?: (asked: OperationInput<'room_sound.preview'>) => Partial<Preview>;
  } = {},
) {
  let clips = over.clips ?? [];
  const stored = { choice: over.choice ?? 'none', level_dbfs: -46, own: over.own ?? 'any' };
  const handlers: Handlers = {
    'room_sound.show': () =>
      ({ receptionist: 'studio', kinds: 'fan,home', ...stored, clips }) as OperationOutput<'room_sound.show'>,
    'room_sound.set': ({ choice, level, own }) => {
      Object.assign(stored, { choice, level_dbfs: level, ...(own ? { own } : {}) });
      return { receptionist: 'studio', kinds: 'fan,home', ...stored, changed: [] } as never;
    },
    'room_sound.preview': (asked) =>
      ({ voice: asked.alone ? 'none' : 'spoken', audio: WAV, seconds: 10, ...over.preview?.(asked) }) as Preview,
    'room_sound.remove': () => {
      clips = [];
      return { kind: 'own', name: 'kitchen', removed: true, left: 0 };
    },
  };
  const { client, calls } = createFakeClient(handlers);
  const sampler = { state: 'idle' as const, stop: vi.fn() };
  const view = render(
    <ServicesProvider services={fakeServices({ client })}>
      <SoundPart slug="studio" name="Ada" voice={{ voice: 'Kore' }} sampler={sampler} />
    </ServicesProvider>,
  );
  const asked = () => calls.filter((one) => one.name === 'room_sound.preview').map((one) => one.input);
  return { ...view, calls, asked, sampler };
}
const state = () => document.querySelector('.sound-state')?.textContent;

it('plays only on a press, stops on a second one, and says what it does', async () => {
  const { asked, sampler } = show();
  const play = await screen.findByRole('button', { name: 'Play Soft fan' });
  expect(asked()).toEqual([]);
  expect(FakeAudio.made).toEqual([]);
  expect(state()).toBe('Nothing is playing.');

  fireEvent.click(play);
  await waitFor(() => expect(state()).toBe('Playing: Soft fan, with the voice. Press it again to stop.'));
  expect(sampler.stop).toHaveBeenCalled();
  expect(asked()).toEqual([{ slug: 'studio', sound: 'fan', voice: { voice: 'Kore' }, level: -46, audio: true }]);
  expect(sounding()).toBe(1);

  fireEvent.click(screen.getByRole('button', { name: 'Stop Soft fan' }));
  expect(sounding()).toBe(0);
  expect(state()).toBe('Nothing is playing.');
  expect(asked()).toHaveLength(1);
});

it('one sound at a time, and none after leaving the page', async () => {
  const { unmount } = show();
  fireEvent.click(await screen.findByRole('button', { name: 'Play Soft fan' }));
  await screen.findByRole('button', { name: 'Stop Soft fan' });
  await waitFor(() => expect(sounding()).toBe(1));
  fireEvent.click(screen.getByRole('button', { name: 'Play Soft office' }));
  await waitFor(() => expect(state()).toContain('Playing: Soft office'));
  expect(sounding()).toBe(1);
  unmount();
  expect(sounding()).toBe(0);
});

it('does not start a sound that arrives after the page was left', async () => {
  let give: (value: Preview) => void = () => {};
  const late = new Promise<Preview>((resolve) => {
    give = resolve;
  });
  const { client } = createFakeClient({
    'room_sound.show': () =>
      ({ receptionist: 'studio', choice: 'none', kinds: 'fan', level_dbfs: -46, clips: [] }) as never,
    'room_sound.preview': () => late as never,
  });
  const { unmount } = render(
    <ServicesProvider services={fakeServices({ client })}>
      <SoundPart slug="studio" name="Ada" sampler={{ state: 'idle', stop: () => {} }} />
    </ServicesProvider>,
  );
  fireEvent.click(await screen.findByRole('button', { name: 'Play Soft fan' }));
  unmount();
  await act(async () => give({ voice: 'spoken', audio: WAV } as Preview));
  expect(sounding()).toBe(0);
});

it('asks before it uses the voice service, with the free answer first', async () => {
  const { asked } = show({
    preview: (one) => (one.alone || one.make_voice ? {} : { voice: 'needed', audio: null }),
  });
  fireEvent.click(await screen.findByRole('button', { name: 'Play Soft home' }));
  const free = await screen.findByRole('button', { name: 'Play the sound alone, free' });
  expect(state()).toContain('uses your voice service once');
  await waitFor(() => expect(document.activeElement).toBe(free));
  expect(asked().some((one) => 'make_voice' in (one as object))).toBe(false);
  expect(sounding()).toBe(0);

  fireEvent.click(free);
  await waitFor(() => expect(state()).toContain('by itself'));
  expect(asked().at(-1)).toMatchObject({ alone: true });
  expect(asked().at(-1)).not.toHaveProperty('make_voice');

  fireEvent.click(screen.getByRole('button', { name: 'Stop Soft home' }));
  fireEvent.click(screen.getByRole('button', { name: 'Play Soft home' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Make the sample and play' }));
  await waitFor(() => expect(state()).toContain('with the voice'));
  expect(asked().at(-1)).toMatchObject({ make_voice: true });
});

it('plays again at the level the slider is moved to, and says the level in words', async () => {
  const { asked } = show();
  fireEvent.click(await screen.findByRole('button', { name: 'Play Soft fan' }));
  await waitFor(() => expect(state()).toContain('Playing'));
  const slider = screen.getByRole('slider', { name: 'How loud it is' });
  expect(slider.getAttribute('min')).toBe('-60');
  expect(slider.getAttribute('max')).toBe('-36');
  fireEvent.change(slider, { target: { value: '-40' } });
  fireEvent.change(slider, { target: { value: '-36' } });
  expect(slider.getAttribute('aria-valuetext')).toBe('loud: only for a busy sales floor, -36 decibels');
  await waitFor(() => expect(asked()).toHaveLength(2));
  expect(asked().at(-1)).toMatchObject({ level: -36 });
  expect(levelWords(-46)).toBe('soft');
});

it('saves the sound and its level, and nothing before that', async () => {
  const { calls } = show();
  fireEvent.click(await screen.findByRole('radio', { name: /^Soft office/ }));
  expect(calls.some((one) => one.name === 'room_sound.set')).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: 'Use this sound' }));
  await screen.findByText('Saved. The next call has it.');
  expect(calls.find((one) => one.name === 'room_sound.set')?.input).toEqual({
    slug: 'studio',
    choice: 'office',
    level: -46,
  });
});

const mine = (...names: string[]) => names.map((name) => ({ kind: 'own', name, source: 'operator' }));

it('lets one own sound be heard, chosen by itself and deleted', async () => {
  const { asked, calls } = show({ clips: mine('kitchen.wav', 'yard.wav'), choice: 'own' });
  // What was stored before one could be named still means any of them.
  const any = (await screen.findByRole('radio', { name: /^Any of yours/ })) as HTMLInputElement;
  expect(any.checked).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Play Kitchen' }));
  await waitFor(() => expect(state()).toContain('Playing: Kitchen'));
  expect(asked().at(-1)).toMatchObject({ sound: 'own', name: 'kitchen.wav' });

  fireEvent.click(screen.getByRole('radio', { name: /^Kitchen/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Use this sound' }));
  await screen.findByText('Saved. The next call has it.');
  const sent = () => calls.filter((one) => one.name === 'room_sound.set').at(-1)?.input;
  expect(sent()).toMatchObject({ choice: 'own', own: 'kitchen.wav' });
  fireEvent.click(screen.getByRole('radio', { name: /^Any of yours/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Use this sound' }));
  await waitFor(() => expect(sent()).toMatchObject({ choice: 'own', own: 'any' }));

  fireEvent.click(screen.getByRole('button', { name: 'Delete Kitchen' }));
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Play Kitchen' })).toBeNull());
  expect(sounding()).toBe(0);
  expect(calls.find((one) => one.name === 'room_sound.remove')?.input).toEqual({ name: 'kitchen.wav', kind: 'own' });
});

it('says so when the chosen own sound is not here any more', async () => {
  show({ clips: mine('yard.wav'), choice: 'own', own: 'kitchen.wav' });
  await screen.findByText(/a sound of your own that is not here any more/);
});

it('opens one microphone for two presses, and lets it go', async () => {
  let allow: (stream: unknown) => void = () => {};
  const getUserMedia = vi.fn(
    () =>
      new Promise((resolve) => {
        allow = resolve;
      }),
  );
  const tracks = [{ stop: vi.fn() }, { stop: vi.fn() }];
  vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { mediaDevices: { getUserMedia } }));
  vi.stubGlobal(
    'MediaRecorder',
    class {
      state = 'inactive';
      start() {
        this.state = 'recording';
      }
      stop() {
        this.state = 'inactive';
      }
    },
  );
  show();
  fireEvent.click(await screen.findByText('Add a sound of your own'));
  const button = screen.getByRole('button', { name: 'Record this room' });
  act(() => {
    button.click();
    button.click();
  });
  expect(getUserMedia).toHaveBeenCalledTimes(1);
  expect((screen.getByRole('button', { name: /^Asking for the microphone/ }) as HTMLButtonElement).disabled).toBe(true);
  await act(async () => allow({ getTracks: () => tracks }));
  fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
  for (const track of tracks) expect(track.stop).toHaveBeenCalled();
});

it("asks for no other people's voices where a sound is added", async () => {
  show();
  fireEvent.click(await screen.findByText('Add a sound of your own'));
  const file = screen.getByLabelText('A sound file');
  const hint = document.getElementById(file.getAttribute('aria-describedby') ?? '');
  expect(hint?.textContent).toContain("No other people's voices in it");
});

it('writes a 16-bit mono WAV, and refuses what is too large, too short or no sound', async () => {
  const wav = wavOf(new Float32Array([0, 1, -1, 2]), 16_000);
  const view = new DataView(wav.buffer);
  expect(new TextDecoder().decode(wav.subarray(0, 4))).toBe('RIFF');
  expect(view.getUint32(24, true)).toBe(16_000);
  expect([0, 1, 2, 3].map((i) => view.getInt16(44 + i * 2, true))).toEqual([0, 32767, -32767, 32767]);

  const decode = vi.fn();
  vi.stubGlobal(
    'OfflineAudioContext',
    class {
      decodeAudioData = decode;
    },
  );
  const blob = (size: number) => ({ size, arrayBuffer: async () => new ArrayBuffer(8) }) as unknown as Blob;
  await expect(readOwnSound(blob(OWN_SOUND.maxFileBytes + 1))).rejects.toThrow('larger than 60 MB');
  expect(decode).not.toHaveBeenCalled();
  decode.mockRejectedValueOnce(new Error('no'));
  await expect(readOwnSound(blob(8))).rejects.toBeInstanceOf(OwnSoundError);
  decode.mockResolvedValueOnce({ duration: 4 });
  await expect(readOwnSound(blob(8))).rejects.toThrow('only 4 seconds');
});
