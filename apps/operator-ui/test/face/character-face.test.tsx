// PANT-3421: the character's face picks the live 3D face or today's picture. A character without a model
// shows the picture and asks for no model; one with a model draws it live; no WebGL, a slow page or a model
// the listener refused falls back to the picture with a plain line. jsdom has no WebGL, so the renderer is a
// stand-in here; the headless Chromium test (e2e/live-face.e2e.ts) draws the real one.
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { expect, it, vi } from 'vitest';
import { OperationError } from '../../src/api/client';
import { CharacterFace, FACE_FALLBACK_LINES } from '../../src/face/CharacterFace';
import type { LiveFaceProps } from '../../src/face/LiveFace';
import { createFakeClient } from '../support/fake-client';
import { fakeServices } from '../support/render';
import { renderScreen } from '../support/screens';

const drawn: LiveFaceProps[] = [];
vi.mock('../../src/face/LiveFace', () => ({
  default: (props: LiveFaceProps) => {
    drawn.push(props);
    return (
      <div role="img" aria-label={props.label}>
        <button type="button" onClick={() => props.onFailed('webgl')}>
          no webgl
        </button>
        <button type="button" onClick={() => props.onFailed('slow')}>
          slow
        </button>
      </div>
    );
  },
}));

const names = ['idle', 'speaking'];
function setup(options: { models: boolean; model?: () => ArrayBuffer }) {
  const models: string[] = [];
  const { client } = createFakeClient(
    {
      'character.gallery': ({ image }) => ({
        images: names,
        backgrounds: [],
        background: null,
        states: names.map((state) => ({ state, image: state, fallback: false })),
        preview: image ? `data:image/png;base64,${btoa(image)}` : null,
        profile: {
          age: 'adult',
          ai_labeled: true,
          wiki: [],
          models: options.models ? [{ format: 'vrm', bytes: 4 }] : [],
          mouthShapes: [],
        },
      }),
    },
    {
      characterModel: (ref) => {
        models.push(ref);
        if (!options.model) throw new OperationError('model_refused', 'refused', 422);
        return options.model();
      },
    },
  );
  return { services: fakeServices({ client }), models };
}

function Harness({ level }: { level: () => number }) {
  const [state, setState] = useState('listening');
  return (
    <>
      <button type="button" onClick={() => setState('confused')}>
        next
      </button>
      <CharacterFace slug="front-desk" state={state} size="large" level={level} />
    </>
  );
}

it('a character without a model shows the picture and asks for no model', async () => {
  const { services, models } = setup({ models: false });
  renderScreen(<CharacterFace slug="front-desk" state="speaking" />, { services });
  await screen.findByAltText('Character speaking');
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(models).toEqual([]);
  expect(document.querySelector('[data-source="model"]')).toBeNull();
  expect(document.querySelector('.character-face-note')).toBeNull();
});

it('a character with a model draws it live and follows the state', async () => {
  const bytes = new ArrayBuffer(4);
  const { services, models } = setup({ models: true, model: () => bytes });
  const level = () => 0.5;
  renderScreen(<Harness level={level} />, { services });
  await screen.findByRole('img', { name: 'Character, listening' });
  expect(models).toEqual(['front-desk']);
  expect(drawn.at(-1)?.model).toBe(bytes);
  expect(drawn.at(-1)?.level).toBe(level);
  expect(screen.getByRole('status').textContent).toBe('Listening');
  expect(document.querySelector('[data-source="model"]')?.getAttribute('data-size')).toBe('large');
  fireEvent.click(screen.getByText('next'));
  await screen.findByRole('img', { name: 'Character, not sure' });
});

it.each([
  ['no webgl', FACE_FALLBACK_LINES.webgl],
  ['slow', FACE_FALLBACK_LINES.slow],
])('%s: the picture and a plain line saying so', async (button, line) => {
  const { services } = setup({ models: true, model: () => new ArrayBuffer(4) });
  renderScreen(<CharacterFace slug="front-desk" state="idle" />, { services });
  fireEvent.click(await screen.findByText(button));
  await screen.findByText(line);
  await screen.findByAltText('Character idle');
  expect(document.querySelector('[data-source="model"]')).toBeNull();
});

it('a model the listener refused shows the picture and says the model cannot be shown', async () => {
  const { services, models } = setup({ models: true });
  renderScreen(<CharacterFace slug="front-desk" state="idle" />, { services });
  await screen.findByText(FACE_FALLBACK_LINES.refused);
  await waitFor(() => expect(models).toEqual(['front-desk']));
  await screen.findByAltText('Character idle');
});
