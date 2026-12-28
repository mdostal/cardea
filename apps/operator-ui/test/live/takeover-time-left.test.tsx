// PANT-3304: while an operator holds a call, the server warns a minute before the call-length limit
// (`takeover.time_left`). The bar shows it with the time left, counted down on the injected clock, and
// drops it when the call goes back to Cardea. The sentence is announced; the ticking time is not.
import { act, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { push } from '../support/live';
import { renderLiveCall, takeover, timeLeft } from '../support/takeover';

const slot = () => document.querySelector<HTMLElement>('[data-slot="length-left"]');
const timer = () => within(slot() as HTMLElement).queryByRole('timer');

describe('warning before a held call reaches its length limit (PANT-3304)', () => {
  let clock = 0;
  const now = () => clock;
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  const tick = (ms: number) =>
    act(() => {
      clock += ms;
      vi.advanceTimersByTime(ms);
    });

  it('shows the time left while the operator holds the call and counts it down', () => {
    const { services } = renderLiveCall({ now });
    push(services, [takeover('take', 'operator')]);
    expect(slot()).toBeNull();

    const warning = timeLeft(60_000);
    clock = Date.parse(warning.at);
    push(services, [warning]);
    expect(screen.getByText('The call-length limit ends this call soon.').getAttribute('role')).toBe('status');
    expect(timer()?.textContent).toBe('01:00 left');
    // The ticking time sits outside every live region.
    expect(timer()?.closest('[role="status"], [aria-live]')).toBeNull();

    tick(15_000);
    expect(timer()?.textContent).toBe('00:45 left');
    // The sentence the screen reader hears does not change with every second.
    expect(screen.getByText('The call-length limit ends this call soon.')).toBeTruthy();

    tick(45_000);
    expect(screen.getByText('The call-length limit is ending this call.')).toBeTruthy();
    expect(timer()).toBeNull();
  });

  it('counts from when the server sent it, so a panel that joins late shows what is really left', () => {
    const { services } = renderLiveCall({ now });
    const take = takeover('take', 'operator');
    const warning = timeLeft(20_000);
    clock = Date.parse(warning.at) + 5_000;
    push(services, [take, warning]);
    expect(timer()?.textContent).toBe('00:15 left');
  });

  it('goes away when the call goes back to Cardea', () => {
    const { services } = renderLiveCall({ now });
    const take = takeover('take', 'operator');
    const warning = timeLeft(60_000);
    clock = Date.parse(warning.at);
    push(services, [take, warning]);
    expect(slot()).not.toBeNull();

    push(services, [takeover('release', 'model')]);
    expect(screen.getByText('Cardea is answering')).toBeTruthy();
    expect(slot()).toBeNull();

    // Taken again: no warning until the server sends a new one.
    push(services, [takeover('take', 'operator')]);
    expect(slot()).toBeNull();
  });

  it('says nothing when Cardea is answering', () => {
    const { services } = renderLiveCall({ now });
    push(services, [timeLeft(60_000)]);
    expect(screen.getByText('Cardea is answering')).toBeTruthy();
    expect(slot()).toBeNull();
  });
});
