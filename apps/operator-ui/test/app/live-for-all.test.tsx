// PANT-3886 (s34): a conversation with any receptionist is told of, wherever the operator is: the alert names who and for
// which company and opens that very conversation; it stands on top of Everyone's list, keeps up and becomes its finished
// row; and the faces say who is talking. Invented names only.
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import type { StreamEvent } from '../../src/api/events';
import { shareStreams } from '../../src/api/shared-stream';
import { conversations, type Held } from '../support/conversations';
import { createFakeClient, defaultHandlers } from '../support/fake-client';
import { callStarted, INJECTION, restoreNotifications, stubNotifications } from '../support/notifications';
import { callRow, ENDED } from '../support/records';
import { fakeServices, renderApp } from '../support/render';

const PEOPLE = [
  ['ada-desk', 'Ada', 'front desk', 'external-receptionist', 'Example Studio'],
  ['bram-desk', 'Bram', 'screener', 'general-screener', 'Example Studio'],
  ['garden', 'Fenn', 'sales', 'sales', 'Example Garden'],
] as const;
const text = (value: string) => ({ text: value, source: 'operator' as const, truncated: false });

async function app(path: string, { width = 1200, people = PEOPLE as readonly (typeof PEOPLE)[number][] } = {}) {
  const held: Held[] = [{ call: callRow(1, ENDED, 5), by: 'ada-desk' }];
  const fake = createFakeClient({
    ...defaultHandlers(),
    'receptionist.list': () => ({
      kind: 'done',
      data: {
        receptionists: people.map(([slug, , , job]) => ({
          slug,
          named: false,
          job,
          audience: 'outside' as const,
          assistant: { id: slug, picture: false },
          line_ids: [],
        })),
      },
      untrusted: Object.fromEntries(
        people.flatMap(([, name, job, , brand], i) => [
          [`receptionists[${i}].brand`, text(brand)],
          [`receptionists[${i}].name`, text(`${name}, ${job}`)],
          [`receptionists[${i}].assistant.name`, text(name)],
        ]),
      ),
    }),
    'conversations.list': (input, options) => conversations(held)(input, options),
  });
  const services = fakeServices({ client: fake.client });
  // As the page does it: every screen listens over the one stream.
  services.openStream = shareStreams(services.stream.openStream);
  const app = renderApp({ path, width, services });
  await waitFor(() => expect(document.querySelector<HTMLElement>('.who-open')?.dataset.receptionist).toBeTruthy());
  const push = (...events: StreamEvent[]) =>
    act(() => {
      for (const event of events) services.stream.push(event);
    });
  return { ...app, services, held, push };
}

const started = (receptionist: string, id: string, seq = 1): StreamEvent => ({ ...callStarted(id), receptionist, seq });
const next = (receptionist: string, id: string, type: string, seq: number, more: Partial<StreamEvent> = {}) => ({
  ...started(receptionist, id, seq),
  type,
  data: {},
  untrusted: {},
  ...more,
});
const heard = (receptionist: string, id: string, seq: number, words: string) =>
  next(receptionist, id, 'turn.heard', seq, {
    untrusted: { text: { text: words, source: 'party', truncated: false } },
  });

afterEach(() => {
  window.localStorage.clear();
  restoreNotifications();
  document.title = 'Cardea';
});

describe('PANT-3886 live for every receptionist', () => {
  it('the alert names a receptionist who is not chosen, with the company, and opens that call with them chosen', async () => {
    const { shown } = stubNotifications('granted');
    const user = userEvent.setup();
    const { location, push, services } = await app('/settings');
    // One connection for everybody.
    expect(services.stream.open()).toBe(1);
    expect(document.querySelector<HTMLElement>('.who-open')?.dataset.receptionist).toBe('ada-desk');

    push(started('garden', 's-1'));
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('A call has started on Fenn, sales at Example Garden.');
    expect(alert.textContent).not.toContain(INJECTION);
    expect(shown[0]?.options?.body).toBe('Receptionist: Fenn, sales at Example Garden');
    expect(shown[0]?.options?.data).toEqual({ open: 'live', receptionist: 'garden', session: 's-1' });

    // Another one at the same time has a line of its own.
    push(started('bram-desk', 's-2'));
    const lines = [...document.querySelectorAll<HTMLElement>('.call-alert-line')];
    expect(lines.map((line) => line.dataset.receptionist)).toEqual(['bram-desk', 'garden']);

    push(heard('garden', 's-1', 2, 'Hello, about the hedge.'));
    await user.click(within(alert).getByRole('link', { name: 'Open the live panel of Fenn, sales at Example Garden' }));
    expect(location.history.at(-1)).toBe('/live/s-1?of=garden');
    await waitFor(() => expect(document.querySelector<HTMLElement>('.who-open')?.dataset.receptionist).toBe('garden'));
    await waitFor(() => expect(document.querySelector('.live')?.getAttribute('data-session')).toBe('s-1'));
    expect(screen.getByRole('log', { name: 'Transcript' }).textContent).toContain('about the hedge');
    // The other call is still told of there: it is somebody else's.
    expect(document.querySelector<HTMLElement>('.call-alert')?.dataset.elsewhere).toBe('true');

    push(next('bram-desk', 's-2', 'session.ended', 2), next('garden', 's-1', 'session.ended', 3));
    expect(screen.queryByRole('alert')).toBeNull();
    // A notification clicked later goes to its own call too.
    act(() => shown[1]?.instance.onclick?.());
    expect(location.history.at(-1)).toBe('/live/s-2?of=bram-desk');
  });

  it('a meeting of somebody else is told of by name and opens their meetings', async () => {
    const user = userEvent.setup();
    const { push, location } = await app('/settings');
    const missed = { type: 'meeting.state', meetingId: 'm-1', sessionId: '', data: { state: 'missed' } };
    push({ ...started('bram-desk', ''), ...missed });
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('A meeting was missed on Bram, screener at Example Studio.');
    await user.click(within(alert).getByRole('link', { name: 'Open the meetings' }));
    expect(location.history.at(-1)).toBe('/meetings');
    expect(document.querySelector<HTMLElement>('.who-open')?.dataset.receptionist).toBe('bram-desk');
    await waitFor(() => expect(document.querySelector('.call-alert')).toBeNull());
  });

  it("stands on top of everyone's list, keeps up, and becomes its finished row", async () => {
    const { held, push } = await app('/calls?co=example-studio&who=all');
    await waitFor(() => expect(document.querySelectorAll('[data-call]')).toHaveLength(1));
    push(started('bram-desk', 'c-live'), started('garden', 'c-other'));
    const list = screen.getByRole('list', { name: 'Live now' });
    const row = within(list).getByRole('listitem');
    // Only of the company on screen, and who has it.
    expect(row.dataset.by).toBe('bram-desk');
    expect(row.querySelector('.handled-by')?.textContent).toContain('Bram');
    expect(row.querySelector('.convo-end')?.textContent).toBe('Live');
    expect(row.querySelector('.convo-time')?.textContent).toMatch(/^Now 00:0\d$/);
    // The caller's words are text and never markup.
    expect(row.textContent).toContain(INJECTION);
    push(heard('bram-desk', 'c-live', 2, '<img src=x onerror=alert(1)> the quote'));
    expect(row.querySelector('.convo-about')?.textContent).toContain('<img src=x onerror=alert(1)> the quote');
    expect(row.querySelector('img')).toBeNull();
    push(next('bram-desk', 'c-live', 'handover.state', 3, { data: { state: 'waiting' } }));
    expect(row.querySelector('.convo-end')?.textContent).toBe('Asks for you');
    push(next('bram-desk', 'c-live', 'takeover.state', 4, { data: { mode: 'operator', action: 'take' } }));
    expect(row.querySelector('.convo-end')?.textContent).toBe('Taken over');

    // It ends; the service writes it a moment later. The row is never missing in between.
    push(next('bram-desk', 'c-live', 'session.ended', 5));
    expect(row.querySelector('.convo-end')?.textContent).toBe('Just ended');
    held.unshift({ call: { ...callRow(9, ENDED, 0), id: 'c-live' }, by: 'bram-desk' });
    await waitFor(() => expect(document.querySelector('[data-call="c-live"]')).not.toBeNull(), { timeout: 4000 });
    expect(screen.queryByRole('list', { name: 'Live now' })).toBeNull();
  });

  it('a call that ended while the page was away goes, and the list is read again', async () => {
    const { held, push, services } = await app('/calls?co=example-studio&who=all');
    act(() => services.stream.live({ 'ada-desk': [], 'bram-desk': [] }));
    push(started('bram-desk', 'c-live'));
    expect(screen.getByRole('list', { name: 'Live now' })).toBeTruthy();
    held.unshift({ call: { ...callRow(9, ENDED, 0), id: 'c-live' }, by: 'bram-desk' });
    act(() => services.stream.live({ 'ada-desk': [], 'bram-desk': [] }));
    expect(screen.queryByRole('list', { name: 'Live now' })).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    await waitFor(() => expect(document.querySelector('[data-call="c-live"]')).not.toBeNull());
  });

  it('the faces say who is in a conversation, by a ring and in words', async () => {
    const user = userEvent.setup();
    const { push } = await app('/calls?co=example-studio&who=all');
    push(started('bram-desk', 's-1'), started('garden', 's-2'));
    const row = screen.getByRole('navigation', { name: 'Whose conversations' });
    expect(within(row).getByRole('link', { name: 'Bram, screener, in a conversation now' })).toBeTruthy();
    expect(within(row).getByRole('link', { name: 'Everyone, 2 receptionists, 1 in a conversation now' })).toBeTruthy();
    expect(row.querySelector('[data-who="bram-desk"] .face')?.hasAttribute('data-live')).toBe(true);
    expect(row.querySelector('[data-who="ada-desk"] .face')?.hasAttribute('data-live')).toBe(false);

    await user.click(document.querySelector('.who-open') as HTMLElement);
    const chooser = await screen.findByRole('dialog');
    expect(within(chooser).getByRole('button', { name: 'Bram, screener, in a conversation now' })).toBeTruthy();
    expect(within(chooser).getByRole('button', { name: /^Example Garden\s*1 receptionist 1 live$/ })).toBeTruthy();
    push(next('bram-desk', 's-1', 'session.ended', 2));
    expect(within(chooser).getByRole('button', { name: 'Bram, screener' })).toBeTruthy();
    expect(chooser.querySelectorAll('[data-receptionist] .face[data-live]')).toHaveLength(0);
  });

  it('an address of a live call without its receptionist finds whose it is', async () => {
    const { push } = await app('/live/s-9');
    push(started('bram-desk', 's-9'), heard('bram-desk', 's-9', 2, 'Good morning.'));
    await waitFor(() =>
      expect(document.querySelector<HTMLElement>('.who-open')?.dataset.receptionist).toBe('bram-desk'),
    );
  });

  it('the setup helper and the test talk raise no alert', async () => {
    const { push } = await app('/settings');
    push(started('setup-helper', 's-1'), {
      ...started('bram-desk', 's-2'),
      channel: { id: 'channel.local', kind: 'live' },
    });
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
