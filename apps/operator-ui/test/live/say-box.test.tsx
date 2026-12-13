// UI.51: a typed line is sent once; it shows in the transcript only when the caller heard it.
import { act, fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { lineTexts, push } from '../support/live';
import { renderLiveCall, spoken, takeoverServer } from '../support/takeover';

const box = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Type a line for Cardea to say' });
const send = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Send' });
const off = () => box().readOnly && box().getAttribute('aria-disabled') === 'true' && send().disabled;
const type = (value: string) => fireEvent.change(box(), { target: { value } });
const settle = () => act(async () => void (await vi.advanceTimersByTimeAsync(0)));
async function enter(init: KeyboardEventInit = {}) {
  fireEvent.keyDown(box(), { key: 'Enter', ...init });
  await settle();
}

describe('UI.51 the say box', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('a line is sent once and shown when spoken', async () => {
    const { server, services, ref } = renderLiveCall();
    box().focus();
    type('One moment please.');
    fireEvent.keyDown(box(), { key: 'Enter' });
    // Off and empty at once, so a second press sends nothing.
    expect(box().value).toBe('');
    expect(off()).toBe(true);
    await enter();
    type('Again');
    await enter();
    expect(server.ran).toEqual([{ name: 'calls.live.say', input: { ...ref, line: 'One moment please.' } }]);
    expect(lineTexts()).toEqual([]);

    push(services, [spoken('One moment please.')]);
    expect(lineTexts()).toEqual(['OperatorOne moment please.']);

    await act(async () => void (await vi.advanceTimersByTimeAsync(1_900)));
    expect(off()).toBe(true);
    await act(async () => void (await vi.advanceTimersByTimeAsync(200)));
    expect(box().readOnly).toBe(false);
    // It kept the focus all along, so a phone keeps its keyboard.
    expect(document.activeElement).toBe(box());
    expect(server.ran).toHaveLength(1);
  });

  it('keys: Shift and Enter writes on, Escape clears, an input method keeps its Enter', async () => {
    const { server } = renderLiveCall();
    type('One');
    await enter({ shiftKey: true });
    await enter({ isComposing: true } as KeyboardEventInit);
    expect(server.sent).toEqual([]);
    expect(box().value).toBe('One');
    fireEvent.keyDown(box(), { key: 'Escape' });
    expect(box().value).toBe('');
    await enter();
    expect(server.sent).toEqual([]);
  });

  it('counts to 500 characters and sends nothing longer', async () => {
    const { server } = renderLiveCall();
    // A character outside the basic plane counts once, as the server counts it.
    type('\u{1F642}'.repeat(500));
    expect(screen.getByText('500/500')).toBeTruthy();
    expect(send().disabled).toBe(false);
    type('x'.repeat(501));
    expect(screen.getByText(/501\/500 too long/)).toBeTruthy();
    expect(send().disabled).toBe(true);
    await enter();
    expect(server.sent).toEqual([]);
  });

  it('a refused line comes back with the reason, in fixed words', async () => {
    const server = takeoverServer();
    renderLiveCall({ server });
    server.refuse('calls.live.say', 'line_refused', 'the line looks like it holds a key, a token or a password, x');
    type('my secret line');
    await enter();
    expect(box().value).toBe('my secret line');
    expect(box().readOnly).toBe(false);
    expect(
      screen.getByText('The line looks like it holds a key, a token or a password, so it was not spoken.'),
    ).toBeTruthy();
    // The next try starts clean.
    await enter();
    expect(screen.queryByText(/was not spoken/)).toBeNull();
    expect(server.ran).toHaveLength(1);
  });

  it('a line that looks like markup is shown as text', async () => {
    const { services, container } = renderLiveCall();
    push(services, [spoken('<img src=x onerror=alert(1)>')]);
    expect(container.querySelector('img')).toBeNull();
    expect(lineTexts()).toEqual(['Operator<img src=x onerror=alert(1)>']);
  });
});
