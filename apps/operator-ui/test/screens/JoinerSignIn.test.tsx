import { fireEvent, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { JoinerSignIn } from '../../src/screens/JoinerSignIn';
import { renderScreen, SLUG } from '../support/screens';

it('shows the transient frame, scales pointer input, sends keys in order and clears on close', async () => {
  const events: unknown[] = [];
  let first = true;
  vi.stubGlobal('isSecureContext', true);
  vi.stubGlobal('fetch', async (url: string, opts: RequestInit) => {
    expect(url).toBe('/api/v1/ui/joiner-sign-in');
    expect(opts.cache).toBe('no-store');
    expect(opts.headers).toMatchObject({ authorization: 'Bearer test-token' });
    const { slug, action } = JSON.parse(String(opts.body));
    expect(slug).toBe(SLUG);
    if (action.approval) return Response.json({ id: 'one' });
    expect(action.id).toBe('one');
    if (action.event === 'frame') {
      if (!first) return new Promise(() => {});
      first = false;
      return Response.json({ frame: 'abc' });
    }
    events.push(action.event);
    return Response.json({});
  });
  try {
    renderScreen(<JoinerSignIn slug={SLUG} />);
    fireEvent.change(screen.getByLabelText('One-time approval code'), { target: { value: 'code' } });
    fireEvent.click(screen.getByText('Open sign-in view'));
    const image = await screen.findByRole('img', { name: /separate display/ });
    expect(image.getAttribute('src')).toBe('data:image/jpeg;base64,abc');
    const button = screen.getByRole('button', { name: /separate display/ });
    vi.spyOn(button, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 20, 100, 80));
    fireEvent.click(button, { clientX: 60, clientY: 40 });
    fireEvent.keyDown(button, { key: '5' });
    fireEvent.keyDown(button, { key: 'Enter' });
    await waitFor(() => expect(events).toEqual([{ x: 0.5, y: 0.25 }, { key: '5' }, { key: 'Enter' }]));
    fireEvent.click(screen.getByText('Close sign-in view'));
    expect(events.at(-1)).toBe('close');
    expect(image.isConnected).toBe(false);
  } finally {
    vi.unstubAllGlobals();
  }
});
