import { screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { push, lineSeqs, lineTexts, renderPanel } from '../support/live';
import { NO_FIT_MESSAGE } from '../support/recorded';

describe('UI.35 replay', () => {
  it('a recorded call renders in order', () => {
    const { services } = renderPanel();
    push(services, NO_FIT_MESSAGE);

    // Spoken lines and the decision line, in `seq` order (the runtime signals draw nothing).
    expect(lineSeqs()).toEqual([4, 5, 6, 7, 8, 9, 10]);
    const lines = lineTexts();
    expect(lines[0]).toContain('Hello, I would like to talk about a business offer.');
    expect(lines[1]).toBe('CardeaHello, thanks for calling. How can I help?');
    expect(lines[2]).toContain('It is a partnership idea for your company.');
    expect(lines[3]).toMatch(/^CardeaThanks\. They are not taking those calls right now/);
    expect(lines[4]).toContain('Sure, please ask them to call me back at 555-0123.');
    expect(lines[5]).toBe('CardeaGot it, I will pass your message on. Goodbye.');
    expect(lines[6]).toBe('decided: take a message (no fit)');

    // The caller's lines are marked; the receptionist's are not.
    const items = within(screen.getByRole('log')).getAllByRole('listitem');
    for (const index of [0, 2, 4]) expect(items[index]?.textContent).toMatch(/^Caller, untrusted data/);
    for (const index of [1, 3, 5]) expect(items[index]?.querySelector('.untrusted')).toBeNull();

    // The outcome card comes last, after the transcript, in the controls' place.
    const card = screen.getByRole('region', { name: 'Call outcome' });
    expect(card.textContent).toContain('Message taken');
    expect(card.textContent).toContain('Why: no fit.');
    expect(within(card).getByRole('link', { name: 'Open the message' }).getAttribute('href')).toBe(
      '/messages?id=msg-0001',
    );
    expect(screen.getByRole('log').compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(document.querySelector('[data-slot="controls"]')).toBeNull();
  });

  it('the same call delivered out of order and twice renders the same', () => {
    const first = renderPanel();
    push(first.services, NO_FIT_MESSAGE);
    const expected = lineTexts();
    first.unmount();

    const { services } = renderPanel();
    const shuffled = [...NO_FIT_MESSAGE].reverse();
    push(services, [...shuffled, ...NO_FIT_MESSAGE]);
    expect(lineTexts()).toEqual(expected);
  });

  it('an unknown event type is ignored', () => {
    const { services } = renderPanel();
    const [started, ...rest] = NO_FIT_MESSAGE;
    if (!started) throw new Error('fixture empty');
    push(services, [
      started,
      { ...started, seq: 100, type: 'future.thing', data: { anything: 1 }, untrusted: {} },
      ...rest,
    ]);
    expect(lineSeqs()).toEqual([4, 5, 6, 7, 8, 9, 10]);
  });
});
