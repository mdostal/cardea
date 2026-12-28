// UI.89: with notifications allowed, a call that starts gives exactly one notification, with the fixed
// title and the receptionist's slug and nothing the caller said or sent.
import { act, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CALL_START_TITLE, createCallWatch, FRESH_MS } from '../../src/notify/call-start';
import { callStarted, INJECTION, restoreNotifications, stubNotifications } from '../support/notifications';
import { fakeServices, renderApp } from '../support/render';

afterEach(() => restoreNotifications());

async function appWithStream(path = '/settings') {
  const services = fakeServices();
  const app = renderApp({ services, path });
  await waitFor(() => expect(services.stream.open()).toBe(1));
  return { ...app, push: services.stream.push };
}

describe('UI.89 call-start notification', () => {
  it("the operator's own test talk is not announced (PANT-3553)", async () => {
    const { shown } = stubNotifications('granted');
    const { push } = await appWithStream();
    act(() => push({ ...callStarted(), channel: { id: 'channel.local', kind: 'live' } }));
    expect(shown).toHaveLength(0);
    expect(screen.queryByText(/A call has started/)).toBeNull();
  });

  it('one notification per call, no caller text', async () => {
    const { shown, requestPermission } = stubNotifications('granted');
    const focus = vi.spyOn(window, 'focus').mockImplementation(() => {});
    const { push, location } = await appWithStream();

    act(() => push(callStarted()));
    expect(shown).toHaveLength(1);
    const [notice] = shown;
    expect(notice?.title).toBe(CALL_START_TITLE);
    expect(notice?.options?.body).toContain('front-desk');
    expect(notice?.options?.badge).toMatch(/badge-96\.png$/);
    // Nothing from the caller, in any field, nor any fragment of it.
    const carried = JSON.stringify(notice);
    for (const part of [INJECTION, '555-0199', 'Ignore', 'onerror', '555-0117']) expect(carried).not.toContain(part);

    // The same session again (a replay, a second tab's reconnect): no second notification.
    act(() => push(callStarted()));
    act(() => push({ ...callStarted(), seq: 99 }));
    expect(shown).toHaveLength(1);
    // A different call is a new notification.
    act(() => push(callStarted('s-0143')));
    expect(shown).toHaveLength(2);

    // Clicking it brings the window up on the live panel.
    act(() => notice?.instance.onclick?.());
    expect(focus).toHaveBeenCalled();
    expect(location.history.at(-1)).toBe('/live');
    expect(requestPermission).not.toHaveBeenCalled();
    focus.mockRestore();
  });

  it('a call replayed from the journal lights the banner but does not notify', async () => {
    const { shown } = stubNotifications('granted');
    const { push } = await appWithStream();
    act(() => push(callStarted('s-0100', new Date(Date.now() - FRESH_MS - 1000).toISOString())));
    expect(shown).toHaveLength(0);
    expect(screen.getByRole('alert').textContent).toContain('A call has started');
  });

  it('the watch counts a session once and forgets it when it ends', () => {
    const now = Date.parse('2026-12-12T10:47:30.000Z');
    const watch = createCallWatch(() => now);
    const started = callStarted('s-0142', '2026-12-12T10:47:00.000Z');
    expect(watch.observe(started)).toEqual({ kind: 'started', sessionId: 's-0142', fresh: true });
    expect(watch.observe(started)).toBeNull();
    expect(watch.active()).toEqual(['s-0142']);
    expect(watch.observe({ ...started, type: 'session.ended', seq: 54 })).toEqual({
      kind: 'ended',
      sessionId: 's-0142',
      fresh: true,
    });
    expect(watch.active()).toEqual([]);
    expect(watch.observe(started)).toBeNull();
  });

  // ui.call_start_to_alert_ms: from the event reaching the stream callback to the banner in the DOM
  // and the notification constructed, in the component harness. Target 500 ms.
  it('call start to alert time', async () => {
    const { shown } = stubNotifications('granted');
    const { push } = await appWithStream();
    const start = performance.now();
    act(() => push(callStarted()));
    await screen.findByRole('alert');
    const elapsed = performance.now() - start;
    expect(shown).toHaveLength(1);
    console.info(`ui.call_start_to_alert_ms=${elapsed.toFixed(1)}`);
    expect(elapsed).toBeLessThan(500);
  });
});
