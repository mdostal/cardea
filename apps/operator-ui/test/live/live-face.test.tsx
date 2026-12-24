// The moving 3D face (PANT-3421) without a graphics card: what it adds to the driver, which model files it
// accepts, and that the still picture stays when the model cannot be drawn. The drawing itself is checked in a
// real browser by e2e/live-face.e2e.ts.
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { faceModelBytes } from '../../../receptionist/test/support/face-model.ts';
import { ServicesProvider } from '../../src/app/services';
import { CharacterPanel } from '../../src/live/CharacterPanel';
import { selfContainedGlb } from '../../src/live/face-gltf';
import { listeningNod, pretendVoice } from '../../src/live/face-motion';
import { createFakeClient, defaultHandlers } from '../support/fake-client';
import { fakeServices, renderApp } from '../support/render';

afterEach(cleanup);

const IDLE = '6'.repeat(64);
const GALLERY = {
  backgrounds: ['#1e242b'],
  background: '#1e242b',
  images: [IDLE],
  states: [{ state: 'idle', image: IDLE, fallback: false }],
  preview: null,
  profile: {
    age: 'adult' as const,
    ai_labeled: true as const,
    wiki: [],
    models: [{ format: 'vrm', bytes: 12 }],
    mouthShapes: [],
  },
};
const buffer = (bytes: Uint8Array) => new Uint8Array(bytes).buffer;

function services() {
  const asked: string[] = [];
  const { client } = createFakeClient(
    {
      ...defaultHandlers(),
      'character.gallery': ({ image }) => ({
        ...GALLERY,
        preview: image ? 'data:image/png;base64,iVBORw0KGgo=' : null,
      }),
    },
    {
      model: (slug) => {
        asked.push(slug);
        return buffer(faceModelBytes({ vrm: 1 }));
      },
    },
  );
  return { asked, services: fakeServices({ client }) };
}

describe('the face’s own small movements', () => {
  it('nods only while listening, now and then', () => {
    const nods = Array.from({ length: 1000 }, (_, i) => listeningNod('listening', i * 10));
    expect(Math.min(...nods)).toBeLessThan(-2);
    expect(nods.filter((nod) => nod !== 0).length).toBeLessThan(200);
    expect(listeningNod('speaking', 200)).toBe(0);
  });

  it('makes a voice of several vowels with pauses in it', () => {
    const frames = Array.from({ length: 400 }, (_, i) => pretendVoice(i * 33));
    for (const vowel of ['aa', 'ih', 'ou', 'ee', 'oh'] as const) {
      expect(Math.max(...frames.map((frame) => frame[vowel])), vowel).toBeGreaterThan(0.4);
    }
    expect(frames.some((frame) => !frame.voiced)).toBe(true);
    expect(frames.every((frame) => [frame.aa, frame.ih, frame.ou, frame.ee, frame.oh].every((w) => w <= 1))).toBe(true);
  });
});

describe('the model file', () => {
  it('passes a binary model through and packs a glTF with its data inside into one', () => {
    const glb = buffer(faceModelBytes());
    expect(selfContainedGlb(glb)).toBe(glb);
    const packed = selfContainedGlb(buffer(faceModelBytes({ json: 'data-uri' })));
    const head = new DataView(packed);
    expect(head.getUint32(0, true)).toBe(0x46546c67);
    expect(head.getUint32(8, true)).toBe(packed.byteLength);
    const json = JSON.parse(new TextDecoder().decode(new Uint8Array(packed, 20, head.getUint32(12, true))));
    expect(json.buffers).toHaveLength(1);
    expect(json.buffers[0].uri).toBeUndefined();
  });

  it('refuses a model that names a file outside itself', () => {
    expect(() => selfContainedGlb(buffer(faceModelBytes({ json: 'external' })))).toThrow(/outside itself/);
  });
});

describe('a character with a model, where it cannot be drawn', () => {
  it('asks for the model once and keeps the still picture', async () => {
    const { asked, services: fake } = services();
    const { container } = render(
      <ServicesProvider services={fake}>
        <CharacterPanel slug="front-desk" state="speaking" />
      </ServicesProvider>,
    );
    expect(await screen.findByAltText('Character idle')).toBeTruthy();
    // This test's page has no WebGL, so the face gives up and takes its canvas away.
    await waitFor(() => expect(container.querySelector('canvas')).toBeNull(), { timeout: 10_000 });
    expect(asked).toEqual(['front-desk']);
    expect(screen.getByAltText('Character idle')).toBeTruthy();
    expect(container.querySelector('.character-panel')?.getAttribute('data-source')).toBe('drawing');
  });

  it('offers every state on the character’s page', async () => {
    renderApp({ path: '/characters/front-desk', services: services().services });
    expect(await screen.findByRole('heading', { name: 'Moving face' })).toBeTruthy();
    const listening = screen.getByRole('button', { name: 'Listening' });
    listening.click();
    await waitFor(() => expect(listening.getAttribute('aria-pressed')).toBe('true'));
  });
});
