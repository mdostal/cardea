// PANT-2918: the character screen lists a provider's voices from `character.voices` and plays a sample
// of one with `character.sample`. The spoken line is shown as outside text, never as markup.
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { expect, it } from 'vitest';
import { createFakeClient, defaultHandlers } from './support/fake-client';
import { fakeServices, renderApp } from './support/render';

const WAV = `data:audio/wav;base64,${btoa('RIFF....WAVE')}`;

it('PANT-2918 lists the voices and plays a sample of the one chosen', async () => {
  const { client, calls } = createFakeClient({
    ...defaultHandlers(),
    'character.gallery': () => ({ backgrounds: [], background: null, images: [], preview: null, states: [] }),
    'character.voices': ({ provider }) => ({
      receptionist: 'front-desk',
      provider: provider ?? 'tts.google',
      providers: ['tts.google', 'tts.openai'],
      from: 'documented',
      account: null,
      voices:
        provider === 'tts.openai'
          ? [{ name: 'alloy', note: null, current: false }]
          : [
              { name: 'Puck', note: 'Upbeat', current: true },
              { name: 'Achernar', note: 'Soft', current: false },
            ],
      next: '',
    }),
    'character.sample': ({ voice }) => ({
      kind: 'done',
      data: {
        receptionist: 'front-desk',
        provider: 'tts.google',
        model: 'gemini-3.8-flash-tts',
        voice,
        trimmed: false,
        cached: false,
        format: 'wav',
        bytes: 12,
        file: 'sample.wav',
        audio: WAV,
        next: '',
      },
      untrusted: { text: { text: '<b>Hello</b>, this is Example Desk.', source: 'operator', truncated: false } },
    }),
  });
  renderApp({ path: '/characters/front-desk', services: fakeServices({ client }) });

  await screen.findByText('Achernar');
  expect(screen.getByText(/Soft/)).toBeTruthy();
  fireEvent.change(screen.getByLabelText('Line to say'), { target: { value: 'Take your time.' } });
  fireEvent.click(screen.getByLabelText('Play Achernar'));
  const player = await screen.findByLabelText('Sample of Achernar');
  expect(player.tagName).toBe('AUDIO');
  expect(player.getAttribute('src')).toBe(WAV);
  // The line is text, never markup.
  expect(screen.getByText('<b>Hello</b>, this is Example Desk.')).toBeTruthy();
  expect(calls.filter((c) => c.name === 'character.sample').map((c) => c.input)).toEqual([
    { slug: 'front-desk', voice: 'Achernar', provider: 'tts.google', audio: true, text: 'Take your time.' },
  ]);

  fireEvent.change(screen.getByLabelText('Speech provider'), { target: { value: 'tts.openai' } });
  await screen.findByText('alloy');
  await waitFor(() =>
    expect(calls.filter((c) => c.name === 'character.voices').at(-1)?.input).toEqual({
      slug: 'front-desk',
      provider: 'tts.openai',
    }),
  );
});

it('PANT-2918 shows the refusal when no sample comes back', async () => {
  const { client } = createFakeClient({
    ...defaultHandlers(),
    'character.gallery': () => ({ backgrounds: [], background: null, images: [], preview: null, states: [] }),
    'character.voices': () => ({
      receptionist: 'front-desk',
      provider: 'tts.google',
      providers: ['tts.google'],
      from: 'documented',
      account: null,
      voices: [{ name: 'Kore', note: 'Firm', current: false }],
      next: '',
    }),
    'character.sample': () => {
      throw new Error('No speech key is set for this provider, or the provider rejected it.');
    },
  });
  renderApp({ path: '/characters/front-desk', services: fakeServices({ client }) });
  fireEvent.click(await screen.findByLabelText('Play Kore'));
  expect((await screen.findByRole('alert')).textContent).toContain('No speech key');
});
