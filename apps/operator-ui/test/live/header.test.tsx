import { act, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { push, renderPanel } from '../support/live';
import { NO_FIT_MESSAGE } from '../support/recorded';

const START = Date.parse('2026-12-12T10:00:00.000Z');

describe('UI.38 header', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'], now: START });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('timer runs and stops at the end', () => {
    const { services, container } = renderPanel();
    const started = NO_FIT_MESSAGE.filter((event) => event.type !== 'session.ended');
    const ended = NO_FIT_MESSAGE.find((event) => event.type === 'session.ended');
    if (!ended) throw new Error('fixture changed');
    push(services, started);

    const timer = screen.getByRole('timer', { name: 'Call time' });
    expect(timer.textContent).toBe('00:00');
    expect(screen.getByText('Live call')).toBeTruthy();
    expect(container.querySelector('[data-slot="controls"]')).not.toBeNull();

    act(() => {
      vi.advanceTimersByTime(102_000);
    });
    expect(timer.textContent).toBe('01:42');

    push(services, [{ ...ended, at: new Date(START + 102_000).toISOString() }]);
    act(() => {
      vi.advanceTimersByTime(30_000);
    });
    expect(screen.getByRole('timer').textContent).toBe('01:42');
    expect(screen.getByText('Call ended')).toBeTruthy();

    // The outcome card takes the controls' place.
    expect(container.querySelector('[data-slot="controls"]')).toBeNull();
    expect(screen.getByRole('region', { name: 'Call outcome' }).textContent).toContain('Message taken');
  });

  it('shows the call id, channel, recording and monitor', () => {
    const { services, container } = renderPanel({ now: () => START + 5_000 });
    const [started] = NO_FIT_MESSAGE;
    if (!started) throw new Error('fixture changed');
    push(services, [started]);
    const meta = container.querySelector('.live-meta')?.textContent;
    expect(meta).toBe('call stub-1 · phone · not recording · monitor ok');
    expect(screen.getByRole('timer').textContent).toBe('00:05');

    push(services, [
      { ...started, seq: 50, type: 'guard.verdict', data: { verdict: 'refuse', reason: 'override_attempt', turn: 1 } },
    ]);
    expect(container.querySelector('.live-meta')?.textContent).toContain('· monitor refused a reply');
    expect(screen.getByRole('log').textContent).toContain('monitor refused a reply (override attempt)');
  });
});
