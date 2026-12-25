// The Talk page draws the face each assistant chose (PANT-3429): the still picture, the layered 2D art or the
// 3D model, falling back 3D to 2D to the picture when the model cannot be drawn. This page has no WebGL, so a
// 3D face always falls back here; the drawing itself is checked in a real browser by e2e/live-face.e2e.ts.
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { faceModelBytes } from '../../../receptionist/test/support/face-model.ts';
import { ServicesProvider } from '../../src/app/services';
import { CharacterPanel } from '../../src/live/CharacterPanel';
import { createFakeClient, defaultHandlers } from '../support/fake-client';
import { fakeServices } from '../support/render';

afterEach(cleanup);

const IDLE = '6'.repeat(64);
const BODY = '7'.repeat(64);
type Face = 'picture' | '2d' | '3d';

function gallery(chosen: Face, files: { layers: boolean }) {
  return {
    backgrounds: ['#1e242b'],
    background: '#1e242b',
    images: files.layers ? [IDLE, BODY] : [IDLE],
    states: [{ state: 'idle', image: IDLE, fallback: false }],
    preview: null,
    ...(files.layers ? { layers: { body: BODY } } : {}),
    face: {
      assistant: 'front-desk',
      chosen,
      drawn: chosen,
      faces: [
        { face: 'picture' as const, available: true, reason: null },
        { face: '2d' as const, available: files.layers, reason: files.layers ? null : 'no layered 2D art' },
        { face: '3d' as const, available: true, reason: null },
      ],
    },
    profile: {
      age: 'adult' as const,
      ai_labeled: true as const,
      wiki: [],
      models: [{ format: 'vrm', bytes: 12 }],
      mouthShapes: [],
    },
  };
}

function panel(chosen: Face, files = { layers: true }) {
  const asked: string[] = [];
  const { client } = createFakeClient(
    {
      ...defaultHandlers(),
      'character.gallery': ({ image }) => ({
        ...gallery(chosen, files),
        preview: image ? `data:image/png;base64,${image}` : null,
      }),
    },
    {
      characterModel: (slug) => {
        asked.push(slug);
        return new Uint8Array(faceModelBytes({ vrm: 1 })).buffer;
      },
    },
  );
  const { container } = render(
    <ServicesProvider services={fakeServices({ client })}>
      <CharacterPanel slug="front-desk" state="idle" />
    </ServicesProvider>,
  );
  const shown = () => container.querySelector('.character-panel');
  return { asked, container, shown };
}

describe('the face each assistant chose', () => {
  it('picture: the one state picture, never the layers or the model', async () => {
    const { asked, container, shown } = panel('picture');
    expect(await screen.findByAltText('Character idle')).toBeTruthy();
    expect(container.querySelector('.layer-body')).toBeNull();
    expect(container.querySelector('canvas')).toBeNull();
    expect(shown()?.getAttribute('data-face')).toBe('picture');
    expect(asked).toEqual([]);
  });

  it('2d: the layered art, and no model', async () => {
    const { asked, container, shown } = panel('2d');
    await waitFor(() => expect(container.querySelector('.layer-body')).not.toBeNull());
    expect(shown()?.getAttribute('data-face')).toBe('2d');
    expect(container.querySelector('canvas')).toBeNull();
    expect(asked).toEqual([]);
  });

  it('3d: asks for the model, and falls back to the 2D art when it cannot be drawn', async () => {
    const { asked, container, shown } = panel('3d');
    await waitFor(() => expect(asked).toEqual(['front-desk']));
    await waitFor(() => expect(screen.getByText(/so the 2D face is shown/)).toBeTruthy(), { timeout: 10_000 });
    expect(container.querySelector('canvas')).toBeNull();
    expect(container.querySelector('.layer-body')).not.toBeNull();
    expect(shown()?.getAttribute('data-face')).toBe('2d');
  });

  it('3d with no 2D art falls back to the picture', async () => {
    const { container, shown } = panel('3d', { layers: false });
    await waitFor(() => expect(screen.getByText(/so the picture is shown/)).toBeTruthy(), { timeout: 10_000 });
    expect(container.querySelector('canvas')).toBeNull();
    expect(screen.getByAltText('Character idle')).toBeTruthy();
    expect(shown()?.getAttribute('data-face')).toBe('picture');
  });
});
