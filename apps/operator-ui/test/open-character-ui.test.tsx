import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { ServicesProvider } from '../src/app/services';
import { CharacterPanel } from '../src/live/CharacterPanel';
import { createFakeClient, defaultHandlers } from './support/fake-client';
import { fakeServices, renderApp } from './support/render';

const BODY = '1'.repeat(64);
const EYES = '2'.repeat(64);
const BROWS = '3'.repeat(64);
const MOUTH_X = '4'.repeat(64);
const MOUTH_D = '5'.repeat(64);
const IDLE = '6'.repeat(64);
const TINY = 'data:image/png;base64,iVBORw0KGgo=';

const GALLERY = {
  backgrounds: ['#1e242b'],
  background: '#1e242b',
  images: [IDLE, BODY, EYES, BROWS, MOUTH_X, MOUTH_D],
  states: [{ state: 'idle', image: IDLE, fallback: false }],
  preview: null,
  layers: {
    body: BODY,
    eyes: { open: EYES },
    brows: { neutral: BROWS },
    mouth: { X: MOUTH_X, D: MOUTH_D },
  },
  profile: {
    age: 'adult' as const,
    ai_labeled: true as const,
    wiki: [{ slug: 'overview', title: 'Overview' }],
    models: [{ format: 'vrm', bytes: 12 }],
    mouthShapes: ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'X'],
  },
};

afterEach(cleanup);

function makeFake() {
  const { client } = createFakeClient({
    ...defaultHandlers(),
    'character.gallery': ({ image }) => ({
      ...GALLERY,
      preview: image ? TINY : null,
    }),
  });
  return fakeServices({ client });
}

describe('open-character UI (PANT-2691)', () => {
  it('composites 2D layers in CharacterPanel', async () => {
    const services = makeFake();
    const { container } = render(
      <ServicesProvider services={services}>
        <CharacterPanel slug="front-desk" state="speaking" />
      </ServicesProvider>,
    );
    expect(await screen.findByAltText('Character idle')).toBeTruthy();
    const imgs = container.querySelectorAll('.character-panel img');
    // body + brows + eyes + mouth = 4 stacked 2D layer images
    expect(imgs.length).toBe(4);
  });

  it('displays open-character profile summary on Character screen', async () => {
    renderApp({ path: '/characters/front-desk', services: makeFake() });
    expect(await screen.findByText('Open-character profile')).toBeTruthy();
    expect(screen.getByText(/AI-labeled · adult · 2D layers \(9 mouth shapes\) · 3D models: VRM/)).toBeTruthy();
    expect(screen.getByText(/Wiki pages: Overview/)).toBeTruthy();
  });
});
