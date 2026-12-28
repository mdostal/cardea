import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import { createFakeClient, defaultHandlers } from './support/fake-client';
import { fakeServices, renderApp } from './support/render';

it('S9.32 previews six unassigned images, then shows approved placements and idle fallbacks', async () => {
  const names = ['idle', 'listening', 'thinking', 'speaking', 'pleased', 'sorry', 'confused', 'goodbye'];
  const images = ['hero', 'one', 'two', 'three', 'four', 'five', 'six'];
  const preview = (id: string) => `data:image/png;base64,${btoa(id)}`;
  const pending: Record<string, string> = {};
  const installed: Record<string, string> = { idle: 'hero' };
  const { client } = createFakeClient({
    ...defaultHandlers(),
    'character.gallery': ({ image }) => ({
      backgrounds: ['#123', '#456'],
      background: '#123',
      images,
      preview: image ? preview(image) : null,
      states: names.map((state) => ({ state, image: installed[state] ?? 'hero', fallback: !installed[state] })),
    }),
    'character.place': ({ state, image }) => {
      pending[state] = image;
      return { kind: 'pending_approval', approval: { id: state, summary: 'Place', expires_at: '' }, untrusted: {} };
    },
  });
  renderApp({ path: '/characters/front-desk', services: fakeServices({ client }) });
  await screen.findByAltText('idle');
  expect(screen.getAllByText('Uses idle')).toHaveLength(7);
  for (const [index, state] of names.slice(1, 7).entries()) {
    const id = images[index + 1] ?? '';
    const select = screen.getByLabelText(`Image for ${state}`);
    fireEvent.change(select, { target: { value: id } });
    await waitFor(() => expect(screen.getByAltText(state).getAttribute('src')).toBe(preview(id)));
    const card = select.closest('article');
    if (!card) throw new Error('missing state');
    fireEvent.click(within(card).getByText('Request change'));
    await screen.findByRole('button', { name: `Approve: ${state}` });
  }
  expect(Object.keys(pending)).toHaveLength(6);
  fireEvent.click(screen.getByText('Reload images'));
  await screen.findByAltText('idle');
  expect(screen.getAllByText('Uses idle')).toHaveLength(7);
  Object.assign(installed, pending);
  fireEvent.click(screen.getByText('Reload images'));
  await screen.findByText('Uses idle');
  await screen.findByAltText('confused');
  for (const [i, state] of names.entries())
    expect(screen.getByAltText(state).getAttribute('src')).toBe(preview(images[i] ?? 'hero'));
});
