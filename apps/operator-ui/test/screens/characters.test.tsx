// PANT-3379 (s20-characters-screen): the Characters screen lists each assistant with the character it
// wears, the library with who wears each character, and a page per character with its expressions and
// voice preview. Operator text is shown as text, never as markup.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { OperationOutput, Untrusted } from '../../src/api/operations';
import { STATE_STEP_MS } from '../../src/screens/Characters';
import { MAX_LINE } from '../../src/screens/CharacterVoices';
import { createFakeClient, type Handlers } from '../support/fake-client';
import { fakeServices, renderApp } from '../support/render';

afterEach(() => {
  vi.useRealTimers();
});

const STATES = ['idle', 'listening', 'thinking', 'speaking'];
const preview = (id: string) => `data:image/png;base64,${btoa(id)}`;
const operator = (text: string) => ({ text, source: 'operator' as const, truncated: false });

function show(slug: string): OperationOutput<'character.show'> {
  return {
    receptionist: slug,
    id: `lib-${slug}`,
    installed: true,
    adapter: slug === 'lobby' ? 'default' : 'character.local',
    imported_at: '2026-12-01T10:00:00.000Z',
    states: STATES,
    fallbacks: [],
    defaultBackground: '#123',
    sheet: {
      age: 'adult',
      ai_labeled: true,
      look: null,
      tagline: null,
      pronouns: null,
      licence: { live_agent_use: true },
      likeness: { real_person: false, consent_ref: null },
    },
    wiki: [],
    hasLayers: false,
    mouthShapes: [],
    models: [],
  };
}

/** Two assistants (Ada wears front-desk, Bo wears studio) and three characters (lobby is worn by nobody). */
function handlers(bio = 'Warm and brief.', shared = false): Handlers {
  const names: Untrusted = {
    'assistants[0].name': operator('Ada'),
    'assistants[0].meeting_name': operator('Ada from Example Desk'),
    'assistants[0].bio': operator(bio),
    'assistants[1].name': operator('Bo'),
  };
  return {
    'receptionist.list': () => ({
      receptionists: [
        { slug: 'front-desk', level: 'screening' },
        { slug: 'studio', level: 'responding' },
        { slug: 'lobby', level: 'screening' },
      ],
    }),
    'assistants.list': () => ({
      kind: 'done',
      data: {
        assistants: [
          {
            slug: 'ada',
            tone: null,
            character: 'lib-front-desk',
            voice: null,
            derived: false,
            roles: [{ role: 'front-desk', audience: 'outside', default: true }],
          },
          {
            slug: 'bo',
            tone: null,
            bio: null,
            character: shared ? 'lib-front-desk' : 'lib-studio',
            voice: null,
            meeting_name: null,
            derived: false,
            roles: [{ role: 'studio', audience: 'outside', default: true }],
          },
        ],
      },
      untrusted: names,
    }),
    'character.show': ({ slug }) => ({
      kind: 'done',
      data: show(shared && slug === 'studio' ? 'front-desk' : slug),
      untrusted: { name: operator(`${slug} character`), 'sheet.licence.holder': operator('Example Studio') },
    }),
    'character.gallery': ({ image }) => ({
      images: STATES,
      states: STATES.map((state) => ({ state, image: state, fallback: false })),
      backgrounds: ['#123'],
      background: '#123',
      preview: image ? preview(image) : null,
    }),
    'character.voices': () => ({
      receptionist: 'front-desk',
      provider: 'tts.google',
      providers: ['tts.google'],
      from: 'documented',
      account: null,
      voices: [{ name: 'Puck', note: null, current: true }],
      next: '',
    }),
  };
}

it('S20.60 lists both assistants with their characters, and the library shows who wears each', async () => {
  const { client } = createFakeClient(handlers());
  renderApp({ path: '/characters', services: fakeServices({ client }) });

  const ada = await screen.findByRole('article', { name: 'Assistant ada' });
  expect(within(ada).getByText('Ada')).toBeTruthy();
  expect(within(ada).getByText('Ada from Example Desk')).toBeTruthy();
  expect(within(ada).getByText('Roles: front-desk')).toBeTruthy();
  expect(await within(ada).findByText('Face: front-desk')).toBeTruthy();
  const bo = screen.getByRole('article', { name: 'Assistant bo' });
  expect(within(bo).getByText('Face: studio')).toBeTruthy();

  const library = await screen.findByRole('article', { name: 'Face lobby' });
  expect(within(library).getByText('Worn by: nobody')).toBeTruthy();
  expect(within(library).getByText(/^Default ·/)).toBeTruthy();
  const frontDesk = screen.getByRole('article', { name: 'Face front-desk' });
  expect(within(frontDesk).getByText('Worn by: Ada')).toBeTruthy();
  expect(within(frontDesk).getByText(/^Folder ·/)).toBeTruthy();
  expect(within(frontDesk).getByText('Example Studio')).toBeTruthy();
  expect(within(screen.getByRole('article', { name: 'Face studio' })).getByText('Worn by: Bo')).toBeTruthy();
  // The idle still of the worn character, on the assistant's card.
  await waitFor(() =>
    expect(within(ada).getByAltText('Idle still of front-desk').getAttribute('src')).toBe(preview('idle')),
  );
});

it("shows a library face that only an assistant wears, no receptionist's own, with its refresh", async () => {
  const base = handlers();
  const { client } = createFakeClient({
    ...base,
    'receptionist.list': () => ({ receptionists: [] }),
    'character.list': () => ({
      kind: 'done',
      data: { characters: [{ id: 'lib-studio', adapter: 'character.flayr', worn_by: ['bo'] }] },
      untrusted: { 'characters[0].name': operator('Sparky') },
    }),
  });
  renderApp({ path: '/characters', services: fakeServices({ client }) });

  const card = await screen.findByRole('article', { name: 'Face Sparky' });
  expect(within(card).getByText('Worn by: Bo')).toBeTruthy();
  expect(within(card).getByRole('button', { name: 'Refresh from Flayr' })).toBeTruthy();
  expect(await within(card).findByAltText('Idle still of Sparky')).toBeTruthy();
  expect(within(screen.getByRole('article', { name: 'Assistant bo' })).getByText('Face: Sparky')).toBeTruthy();
  expect(screen.queryByText('No faces yet')).toBeNull();
});

it('shows a shared library character once and names both wearers across receptionist aliases', async () => {
  const { client } = createFakeClient(handlers(undefined, true));
  renderApp({ path: '/characters', services: fakeServices({ client }) });

  await screen.findByRole('article', { name: 'Face lobby' });
  expect(screen.queryByRole('article', { name: 'Face studio' })).toBeNull();
  const shared = screen.getByRole('article', { name: 'Face front-desk' });
  expect(within(shared).getByText('Worn by: Ada, Bo')).toBeTruthy();
  const bo = screen.getByRole('article', { name: 'Assistant bo' });
  expect(within(bo).getByRole('link', { name: 'Face: front-desk' }).getAttribute('href')).toBe(
    '/characters/front-desk',
  );
});

it('S20.61 "Play states" steps through each state in order', async () => {
  const { client } = createFakeClient(handlers());
  renderApp({ path: '/characters/front-desk', services: fakeServices({ client }) });
  const strip = await screen.findByRole('region', { name: 'Expressions' });
  const current = () => strip.querySelector('[aria-current="step"]')?.getAttribute('data-state') ?? null;
  expect(current()).toBeNull();

  vi.useFakeTimers();
  fireEvent.click(within(strip).getByRole('button', { name: 'Play states' }));
  const seen = [current()];
  for (let step = 1; step < STATES.length; step++) {
    act(() => {
      vi.advanceTimersByTime(STATE_STEP_MS);
    });
    seen.push(current());
  }
  expect(seen).toEqual(STATES);
  act(() => {
    vi.advanceTimersByTime(STATE_STEP_MS);
  });
  expect(current()).toBeNull();
  expect(within(strip).getByRole('button', { name: 'Play states' })).toBeTruthy();
});

it('S20.62 a typed preview line longer than the cap is refused before any call', async () => {
  const { client, calls } = createFakeClient(handlers());
  renderApp({ path: '/characters/front-desk', services: fakeServices({ client }) });
  await screen.findByText('Puck');

  fireEvent.change(screen.getByLabelText('Line to say'), { target: { value: 'a'.repeat(MAX_LINE + 1) } });
  fireEvent.click(screen.getByLabelText('Play Puck'));

  expect((await screen.findByRole('alert')).textContent).toContain(`at most ${MAX_LINE}`);
  expect(calls.filter((call) => call.name === 'character.sample')).toEqual([]);
});

it('S20.63 personality text containing HTML is rendered as text', async () => {
  const bio = '<img src=x onerror="alert(1)"><b>Bold</b>';
  const { client } = createFakeClient(handlers(bio));
  const { container } = renderApp({ path: '/characters/front-desk', services: fakeServices({ client }) });

  const personality = await screen.findByRole('region', { name: 'Personality and look' });
  await within(personality).findByText(bio);
  expect(container.querySelector('img[src="x"]')).toBeNull();
  expect(container.querySelector('b')).toBeNull();
});

it('the old Character screen redirects to Characters for one release', async () => {
  const { client } = createFakeClient(handlers());
  const { location } = renderApp({ path: '/character', services: fakeServices({ client }) });
  await screen.findByRole('heading', { name: 'Faces', level: 1 });
  await waitFor(() => expect(location.history?.at(-1)).toBe('/characters'));
});

it('PANT-3429 chooses how each wearer is drawn, with a face the character has no files for unavailable', async () => {
  const faces = (layered: boolean) => [
    { face: 'picture' as const, available: true, reason: null },
    layered
      ? { face: '2d' as const, available: true, reason: null }
      : { face: '2d' as const, available: false, reason: 'the face has no layered 2D art' },
    { face: '3d' as const, available: false, reason: 'the face has no 3D model' },
  ];
  const base = handlers();
  type Listed = { kind: 'done'; data: OperationOutput<'assistants.list'>; untrusted: Untrusted };
  const listed = base['assistants.list'] as unknown as () => Listed;
  const { client, calls } = createFakeClient({
    ...base,
    'assistants.list': (() => {
      const result = listed();
      result.data.assistants[0] = { ...result.data.assistants[0], face: 'picture', faces: faces(true) } as never;
      return result;
    }) as Handlers['assistants.list'],
    'assistants.face': ({ assistant, face }) => ({ slug: assistant, face, face_drawn: face, faces: faces(true) }),
  });
  renderApp({ path: '/characters/front-desk', services: fakeServices({ client }) });

  const group = await screen.findByRole('group', { name: "Ada's face" });
  const picture = within(group).getByRole('radio', { name: 'Still picture' }) as HTMLInputElement;
  const flat = within(group).getByRole('radio', { name: '2D' }) as HTMLInputElement;
  const deep = within(group).getByRole('radio', { name: /3D/ }) as HTMLInputElement;
  expect(picture.checked).toBe(true);
  expect(deep.disabled).toBe(true);
  expect(within(group).getByText(/unavailable: the face has no 3D model/)).toBeTruthy();

  fireEvent.click(flat);
  await waitFor(() => expect(flat.checked).toBe(true));
  expect(calls).toContainEqual({ name: 'assistants.face', input: { assistant: 'ada', face: '2d' } });
  expect(picture.checked).toBe(false);
});

// A library face that only an assistant wears has no page of its own, so the switch is on the assistant's card.
it('PANT-3708 switches the look of a library face from the Faces page', async () => {
  const faces = [
    { face: 'picture' as const, available: true, reason: null },
    { face: '2d' as const, available: true, reason: null },
    { face: '3d' as const, available: true, reason: null },
  ];
  const base = handlers();
  type Listed = { kind: 'done'; data: OperationOutput<'assistants.list'>; untrusted: Untrusted };
  const listed = base['assistants.list'] as unknown as () => Listed;
  const { client, calls } = createFakeClient({
    ...base,
    'receptionist.list': () => ({ receptionists: [] }),
    'character.list': () => ({
      kind: 'done',
      data: { characters: [{ id: 'lib-studio', adapter: 'character.local', worn_by: ['bo'] }] },
      untrusted: { 'characters[0].name': operator('Sparky') },
    }),
    'assistants.list': (() => {
      const result = listed();
      result.data.assistants = result.data.assistants.map((a) =>
        a.slug === 'bo' ? ({ ...a, face: 'picture', faces } as never) : a,
      ) as never;
      return result;
    }) as Handlers['assistants.list'],
    'assistants.face': ({ assistant, face }) => ({ slug: assistant, face, face_drawn: face, faces }),
  });
  renderApp({ path: '/characters', services: fakeServices({ client }) });

  const card = await screen.findByRole('article', { name: 'Assistant bo' });
  const group = await within(card).findByRole('group', { name: "Bo's face" });
  expect(await within(card).findByAltText('Idle still of Sparky')).toBeTruthy();
  const deep = within(group).getByRole('radio', { name: '3D' }) as HTMLInputElement;
  fireEvent.click(deep);
  await waitFor(() => expect(deep.checked).toBe(true));
  expect(calls).toContainEqual({ name: 'assistants.face', input: { assistant: 'bo', face: '3d' } });
  expect(within(screen.getByRole('article', { name: 'Assistant ada' })).queryByRole('radio')).toBeNull();
});

it("PANT-3656: a face's page shows the manner that came with it, as text to read", async () => {
  const base = handlers();
  const { client } = createFakeClient({
    ...base,
    'character.show': ({ slug }) => ({
      kind: 'done',
      // As the listener answers: every word is under `untrusted`, and the lists it was taken from are empty.
      data: { ...show(slug), manner: { traits: [], catchphrases: [], examples: [{}] } },
      untrusted: {
        name: operator(`${slug} character`),
        'manner.traits[0]': operator('curious'),
        'manner.traits[1]': operator('<b>tidy</b>'),
        'manner.humor': operator('Dry jokes about rubber ducks.'),
        'manner.treats_people': operator('Like an old neighbour.'),
        'manner.catchphrases[0]': operator('Quack on, my friend!'),
        'manner.examples[0].said': operator('Are you busy?'),
        'manner.examples[0].answer': operator('Only counting ducks.'),
      },
    }),
  });
  renderApp({ path: '/characters/front-desk', services: fakeServices({ client }) });
  const manner = await screen.findByRole('region', { name: 'Manner' });
  for (const text of [
    'curious',
    '<b>tidy</b>',
    'Dry jokes about rubber ducks.',
    'Like an old neighbour.',
    'Quack on, my friend!',
    'Are you busy?',
    'Only counting ducks.',
  ])
    expect(within(manner).getByText(text)).toBeTruthy();
  expect(manner.querySelector('b')).toBeNull();
  // Only to read: nothing here changes it.
  expect(within(manner).queryAllByRole('button')).toEqual([]);
  expect(within(manner).queryAllByRole('textbox')).toEqual([]);
});

it('PANT-3656: a face without a manner has no manner part', async () => {
  const { client } = createFakeClient(handlers());
  renderApp({ path: '/characters/front-desk', services: fakeServices({ client }) });
  await screen.findByRole('region', { name: 'Personality and look' });
  expect(screen.queryByRole('region', { name: 'Manner' })).toBeNull();
});
