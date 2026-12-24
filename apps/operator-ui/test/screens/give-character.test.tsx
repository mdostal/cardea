// PANT-3380 (s20-give-to-assistant): "Change" and "Wear this" on the Characters screen open a chooser with
// the assistant's meeting name and opening line, with the character it wears now and the new one side by
// side. Confirming only asks for `assistants.set`, which waits for approval. Invented text only.
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import type { OperationOutput, Untrusted } from '../../src/api/operations';
import { createFakeClient, type Handlers } from '../support/fake-client';
import { fakeServices, renderApp } from '../support/render';

const operator = (text: string, truncated = false) => ({ text, source: 'operator' as const, truncated });

function show(slug: string): OperationOutput<'character.show'> {
  return {
    receptionist: slug,
    id: `lib-${slug}`,
    installed: true,
    adapter: 'character.local',
    imported_at: '2026-12-01T10:00:00.000Z',
    states: ['idle'],
    fallbacks: [],
    defaultBackground: null,
    sheet: null,
    wiki: [],
    hasLayers: false,
    mouthShapes: [],
    models: [],
  } as unknown as OperationOutput<'character.show'>;
}

/** Ada answers for front-desk (Example Desk) wearing its character; lobby holds a second character. */
function handlers(tone = operator('Warm and brief.')): Handlers {
  const names: Untrusted = {
    'assistants[0].name': operator('Ada'),
    'assistants[0].meeting_name': operator('Ada from Example Desk'),
    'assistants[0].tone': tone,
    'assistants[0].voice.voice': operator('Puck'),
    'assistants[0].voice.provider': operator('tts.google'),
  };
  return {
    'assistants.list': () => ({
      kind: 'done',
      data: {
        assistants: [
          {
            slug: 'ada',
            bio: null,
            character: 'lib-front-desk',
            voice: { model: null, instructions: null },
            derived: false,
            roles: [{ role: 'front-desk', audience: 'outside', default: true }],
          },
        ],
      },
      untrusted: names,
    }),
    'receptionist.list': () => ({
      kind: 'done',
      data: {
        receptionists: [
          { slug: 'front-desk', level: 'screening' },
          { slug: 'lobby', level: 'screening' },
        ],
      },
      untrusted: { 'receptionists[0].brand': operator('Example Desk'), 'receptionists[1].brand': operator('Lobby') },
    }),
    'character.show': ({ slug }) => ({
      kind: 'done',
      data: show(slug),
      untrusted: { name: operator(slug === 'lobby' ? 'Robin' : 'Juniper') },
    }),
    'character.gallery': () => ({
      images: ['idle'],
      states: [{ state: 'idle', image: 'idle', fallback: false }],
      backgrounds: [],
      background: null,
      preview: null,
    }),
    'settings.show': ({ slug }) => ({
      receptionist: slug,
      revision: 1,
      settings: [{ setting: 'meetings.opening_line', value: 'default' }],
      adapters: [],
    }),
    'assistants.set': () => ({
      kind: 'pending_approval',
      approval: { id: 'apr-give-1', summary: 'Store assistant ada', expires_at: '2026-12-25T10:00:00.000Z' },
      untrusted: {},
    }),
  };
}

it('S20.72 shows both characters with the meeting name, and confirming asks for approval', async () => {
  const { client, calls } = createFakeClient(handlers());
  renderApp({ path: '/characters', services: fakeServices({ client }) });

  const ada = await screen.findByRole('article', { name: 'Assistant ada' });
  fireEvent.click(await within(ada).findByRole('button', { name: 'Change' }));
  const chooser = await screen.findByRole('region', { name: 'Give a character' });

  const now = within(chooser).getByRole('article', { name: 'Now' });
  const next = within(chooser).getByRole('article', { name: 'New' });
  expect(within(now).getByText('Character: Juniper')).toBeTruthy();
  expect(within(next).getByText('Character: Robin')).toBeTruthy();
  for (const side of [now, next]) {
    expect(within(side).getByText('Ada from Example Desk')).toBeTruthy();
    expect(await within(side).findByText('Hello, this is Ada, the AI assistant for Example Desk.')).toBeTruthy();
  }
  expect(calls).toContainEqual({ name: 'settings.show', input: { slug: 'front-desk' } });

  fireEvent.click(within(chooser).getByRole('button', { name: 'Ask for approval' }));
  // Every stored field goes back as it was; only the character is new.
  await waitFor(() =>
    expect(calls).toContainEqual({
      name: 'assistants.set',
      input: {
        assistant: 'ada',
        name: 'Ada',
        tone: 'Warm and brief.',
        meeting_name: 'Ada from Example Desk',
        voice: 'Puck',
        voice_provider: 'tts.google',
        character: 'lib-lobby',
      },
    }),
  );
  expect(
    await within(chooser).findByText('Waiting for approval: Ada keeps Juniper until Robin is approved.'),
  ).toBeTruthy();
  expect(within(chooser).getByText('cardea approve apr-give-1')).toBeTruthy();
  expect(await within(chooser).findByRole('button', { name: /Approve/ })).toBeTruthy();
  // Nothing changed yet: the card still shows the character Ada wears.
  expect(within(ada).getByText('Character: front-desk')).toBeTruthy();
});

it('"Wear this" opens the chooser with that character, for the assistant picked', async () => {
  const { client } = createFakeClient(handlers());
  renderApp({ path: '/characters', services: fakeServices({ client }) });

  const lobby = await screen.findByRole('article', { name: 'Character lobby' });
  fireEvent.click(within(lobby).getByRole('button', { name: 'Wear this' }));
  const chooser = await screen.findByRole('region', { name: 'Give a character' });
  expect((within(chooser).getByRole('radio', { name: 'Robin' }) as HTMLInputElement).checked).toBe(true);
  expect(within(within(chooser).getByRole('article', { name: 'New' })).getByText('Character: Robin')).toBeTruthy();
  expect((within(chooser).getByRole('combobox', { name: 'Assistant' }) as HTMLSelectElement).value).toBe('ada');
});

it('does not send back a field that came cut short', async () => {
  const { client, calls } = createFakeClient(handlers(operator('Warm and', true)));
  renderApp({ path: '/characters', services: fakeServices({ client }) });

  const ada = await screen.findByRole('article', { name: 'Assistant ada' });
  fireEvent.click(await within(ada).findByRole('button', { name: 'Change' }));
  const chooser = await screen.findByRole('region', { name: 'Give a character' });
  expect(within(chooser).getByText(/too long to send back from here/)).toBeTruthy();
  expect(within(chooser).queryByRole('button', { name: 'Ask for approval' })).toBeNull();
  expect(calls.some((call) => call.name === 'assistants.set')).toBe(false);
});
