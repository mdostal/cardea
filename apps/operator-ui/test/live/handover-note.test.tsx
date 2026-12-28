// s12-push: the live view says where a handover stands, and `/live/:id` opens with that call chosen.
import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Route, Router } from 'wouter';
import { memoryLocation } from 'wouter/memory-location';
import type { StreamEvent } from '../../src/api/events';
import { SelectionProvider, ServicesProvider } from '../../src/app/services';
import { LivePanel } from '../../src/screens/LivePanel';
import { LIVE_SLUG, push, renderPanel } from '../support/live';
import { asSession, FIT_FORWARD, NO_FIT_MESSAGE } from '../support/recorded';
import { fakeServices } from '../support/render';

const live = (events: readonly StreamEvent[]) => events.filter((event) => event.type !== 'session.ended');

function handover(after: StreamEvent, seq: number, state: string): StreamEvent {
  return { ...after, seq, type: 'handover.state', data: { state }, untrusted: {} };
}

describe('S12 handover note', () => {
  it('says the caller waits, then that a message was taken', () => {
    const { services } = renderPanel();
    const events = live(NO_FIT_MESSAGE).filter((event) => event.seq <= 9);
    const last = events.at(-1);
    if (!last) throw new Error('fixture changed');
    push(services, events);
    expect(document.querySelector('.handover-note')).toBeNull();

    push(services, [handover(last, 50, 'waiting')]);
    expect(document.querySelector('.handover-note')?.textContent).toBe(
      'The caller asked for you and is waiting. Take over to talk to them.',
    );

    push(services, [handover(last, 51, 'message_taken')]);
    expect(document.querySelector('.handover-note')?.getAttribute('data-handover')).toBe('message_taken');
    expect(document.querySelector('.handover-note')?.textContent).toBe(
      'Nobody took the call in time, so the receptionist took a message.',
    );
  });

  it('says that the phone rings when nobody took the call here (PANT-3653)', () => {
    const { services } = renderPanel();
    const events = live(NO_FIT_MESSAGE).filter((event) => event.seq <= 9);
    const last = events.at(-1);
    if (!last) throw new Error('fixture changed');
    push(services, [...events, handover(last, 50, 'waiting'), handover(last, 51, 'phone')]);
    expect(document.querySelector('.handover-note')?.textContent).toBe(
      'Nobody took the call here in time, so your phone is ringing.',
    );
  });

  it('a taken handover says nothing more', () => {
    const { services } = renderPanel();
    const events = live(NO_FIT_MESSAGE).filter((event) => event.seq <= 9);
    const last = events.at(-1);
    if (!last) throw new Error('fixture changed');
    push(services, [...events, handover(last, 50, 'waiting'), handover(last, 51, 'taken')]);
    expect(document.querySelector('.handover-note')).toBeNull();
  });

  it('/live/:id opens with that call chosen', () => {
    const services = fakeServices();
    const { hook } = memoryLocation({ path: '/live/stub-1' });
    render(
      <ServicesProvider services={services}>
        <SelectionProvider selection={{ slug: LIVE_SLUG, select: () => {} }}>
          <Router hook={hook}>
            <Route path="/live/:id?">
              <LivePanel />
            </Route>
          </Router>
        </SelectionProvider>
      </ServicesProvider>,
    );
    push(
      services,
      live(NO_FIT_MESSAGE).filter((event) => event.seq <= 9),
    );
    push(
      services,
      asSession(
        live(FIT_FORWARD).filter((event) => event.seq <= 8),
        'stub-2',
        100,
        60_000,
      ),
    );
    // Without the id the newest call would be shown.
    expect(document.querySelector('.live')?.getAttribute('data-session')).toBe('stub-1');
  });
});
