import { fireEvent, screen, waitFor } from '@testing-library/react';
import { expect, it } from 'vitest';
import { CharacterEditor } from '../src/screens/CharacterEditor';
import { Talk } from '../src/screens/Talk';
import { createFakeClient } from './support/fake-client';
import { push, renderPanel } from './support/live';
import { asSession, FIT_FORWARD } from './support/recorded';
import { fakeServices } from './support/render';
import { renderScreen } from './support/screens';

const names = ['idle', 'listening', 'thinking', 'speaking', 'pleased', 'sorry', 'confused', 'goodbye'];
const preview = (id: string) => `data:image/png;base64,${btoa(id)}`;
function setup() {
  const { client, calls } = createFakeClient({
    'character.gallery': ({ image }) => ({
      images: [...names, 'scene'],
      states: names.map((state) => ({ state, image: state, fallback: false })),
      backgrounds: ['scene', '#123'],
      background: 'scene',
      preview: image ? preview(image) : null,
    }),
    'character.place': () => ({
      kind: 'pending_approval',
      approval: { id: 'pending', summary: 'Background', expires_at: '' },
      untrusted: {},
    }),
    'talk.start': () => ({ session_id: 'first' }),
  });
  return { services: fakeServices({ client }), calls };
}
function start(id: string, seq: number) {
  const event = asSession(FIT_FORWARD, id, seq)[0];
  if (!event) throw new Error('missing fixture');
  return event;
}
const cue = (id: string, seq: number, state: string) => ({
  ...start(id, seq),
  type: 'character.state',
  data: { state },
});

it('S9.50 shows each frame with its backdrop and follows the selected session', async () => {
  const { services } = setup();
  renderPanel({ services });
  push(services, [start('first', 0)]);
  for (const [index, name] of names.entries()) {
    push(services, [cue('first', index + 1, name)]);
    expect((await screen.findByAltText(`Character ${name}`)).getAttribute('src')).toBe(preview(name));
  }
  await waitFor(() => expect(screen.getByAltText('').getAttribute('src')).toBe(preview('scene')));
  push(services, [start('second', 20), cue('second', 21, 'sorry')]);
  const select = screen.getByLabelText('Live call');
  fireEvent.change(select, { target: { value: 'first' } });
  push(services, [cue('second', 22, 'thinking')]);
  await screen.findByAltText('Character goodbye');
  fireEvent.change(select, { target: { value: 'second' } });
  await screen.findByAltText('Character thinking');
});
it('Talk uses the same panel for the test session', async () => {
  const { services } = setup();
  renderScreen(<Talk />, { services });
  fireEvent.click(screen.getByText('Talk by typing'));
  await waitFor(() => expect(services.stream.open()).toBe(1));
  push(services, [start('first', 0), cue('first', 1, 'speaking'), cue('second', 2, 'sorry')]);
  await screen.findByAltText('Character speaking');
});
it('requests a palette background and asks for the approval in place', async () => {
  const { services, calls } = setup();
  renderScreen(<CharacterEditor slug="front-desk" />, { services });
  await screen.findByAltText('Background preview');
  fireEvent.change(screen.getByLabelText('Background'), { target: { value: '#123' } });
  fireEvent.click(screen.getByText('Request background'));
  await screen.findByRole('button', { name: 'Approve: background' });
  expect(calls).toContainEqual({
    name: 'character.place',
    input: { slug: 'front-desk', state: 'background', image: '#123' },
  });
});
it('PANT-2801 a character with one picture still shows each state, as the meeting camera draws it', async () => {
  // The bundled default character: one picture (idle), every other state falls back to it.
  const { client } = createFakeClient({
    'character.gallery': ({ image }) => ({
      images: ['idle'],
      states: names.map((state) => ({ state, image: 'idle', fallback: state !== 'idle' })),
      backgrounds: ['#1e242b'],
      background: '#1e242b',
      preview: image ? preview(image) : null,
    }),
  });
  const services = fakeServices({ client });
  const { container } = renderPanel({ services });
  push(services, [start('first', 0)]);
  await screen.findByAltText('Character idle');
  const panel = () => container.querySelector('.character-panel');
  const badge = () => panel()?.querySelector('.character-state') ?? null;
  expect(badge()).toBeNull();
  for (const [index, [state, label]] of [
    ['listening', 'Listening'],
    ['thinking', 'Thinking'],
    ['speaking', 'Speaking'],
    ['listening', 'Listening'],
  ].entries()) {
    push(services, [cue('first', index + 1, state ?? '')]);
    await waitFor(() => expect(panel()?.getAttribute('data-state')).toBe(state));
    expect(badge()?.textContent).toBe(label);
    // The same picture throughout: the state is told by the badge and the ring.
    expect(screen.getByAltText(`Character ${state}`).getAttribute('src')).toBe(preview('idle'));
  }
  push(services, [cue('first', 10, 'idle')]);
  await waitFor(() => expect(panel()?.getAttribute('data-state')).toBe('idle'));
  expect(badge()).toBeNull();
});
