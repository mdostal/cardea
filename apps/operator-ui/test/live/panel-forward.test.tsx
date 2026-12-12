import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { StreamEvent } from '../../src/api/events';
import { lineTexts, push, renderPanel } from '../support/live';
import { FIT_FORWARD } from '../support/recorded';

/** Any run of digits that could be part of a phone number. */
const NUMBERISH = /\d{3}[\s.-]?\d{4}|\d{5,}/;

function withTarget(events: readonly StreamEvent[], targetId: string): StreamEvent[] {
  return events.map((event) => ('targetId' in event.data ? { ...event, data: { ...event.data, targetId } } : event));
}

describe('UI.37 forward', () => {
  it('forward progress shows a label, never a number', () => {
    const { services, container } = renderPanel();
    const lastLive = FIT_FORWARD.findIndex((event) => event.type === 'forward.result');
    push(services, FIT_FORWARD.slice(0, lastLive));

    const lines = lineTexts();
    expect(lines.at(-2)).toBe('decided: put through to front-desk');
    expect(lines.at(-1)).toBe('putting through to front-desk');

    push(services, FIT_FORWARD.slice(lastLive));
    expect(lineTexts().at(-1)).toBe('front-desk answered');
    const card = screen.getByRole('region', { name: 'Call outcome' });
    expect(card.textContent).toBe('ForwardedTo front-desk, reached.');
    expect(container.textContent).not.toMatch(NUMBERISH);
  });

  it('a target id that looks like a number is never shown', () => {
    const { services, container } = renderPanel();
    push(services, withTarget(FIT_FORWARD, '15550100123'));
    expect(lineTexts()).toContain('putting through to the forward target');
    expect(lineTexts()).toContain('the forward target answered');
    expect(container.textContent).not.toMatch(NUMBERISH);
  });

  it('a forward that fails says so by label', () => {
    const { services } = renderPanel();
    push(
      services,
      FIT_FORWARD.filter((event) => event.type !== 'session.ended').map((event) =>
        event.type === 'forward.result' ? { ...event, data: { ...event.data, reached: 'no', failed: true } } : event,
      ),
    );
    expect(lineTexts().at(-1)).toBe('could not put through to front-desk');
  });
});
