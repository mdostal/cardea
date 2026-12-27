// Renders the call screen (s24-screen-shell) alone with fake services: `screen.show` answers with an invented
// meeting, and the fake stream delivers `meeting.people`, `meeting.state` and `companion.note` as the server would.
import { render, screen } from '@testing-library/react';
import type { CallResult } from '../../src/api/client';
import type { StreamEvent } from '../../src/api/events';
import type { ScreenShow, Untrusted } from '../../src/api/operations';
import { type Selection, SelectionProvider, ServicesProvider } from '../../src/app/services';
import type { Clock } from '../../src/live/LiveHeader';
import { CallScreen } from '../../src/screen/CallScreen';
import { createFakeClient, defaultHandlers, type Handlers } from './fake-client';
import { fakeServices } from './render';

export const SCREEN_SLUG = 'front-desk';
export const MEETING = 'mtg_example';
export const STARTS = '2026-01-01T10:00:00.000Z';
export const ENDS = '2026-01-01T10:30:00.000Z';
const AT = '2026-01-01T10:05:00.000Z';

export function shown(overrides: Partial<ScreenShow> = {}, untrusted: Untrusted = {}): CallResult<ScreenShow> {
  return {
    kind: 'done',
    data: {
      meeting: { id: MEETING, state: 'in_meeting', starts_at: STARTS, ends_at: ENDS },
      purpose_from: 'title',
      purpose: null,
      live: true,
      people: null,
      notes: [],
      ...overrides,
    },
    untrusted: { purpose: { text: 'Quarterly check-in', source: 'party', truncated: false }, ...untrusted },
  };
}

export function renderScreen(
  options: { answer?: CallResult<ScreenShow>; now?: Clock; slug?: string | null; handlers?: Handlers } = {},
) {
  const answer = options.answer ?? shown();
  const fake = createFakeClient({ ...defaultHandlers(), 'screen.show': () => answer, ...options.handlers });
  const services = fakeServices({ client: fake.client });
  const selection: Selection = { slug: SCREEN_SLUG, select: () => {} };
  const result = render(
    <ServicesProvider services={services}>
      <SelectionProvider selection={selection}>
        <CallScreen slug={options.slug === undefined ? SCREEN_SLUG : options.slug} id={MEETING} now={options.now} />
      </SelectionProvider>
    </ServicesProvider>,
  );
  return { services, fake, ...result };
}

export function people(seq: number, names: string[], extra: { people?: number; recorders?: number } = {}): StreamEvent {
  return {
    seq,
    type: 'meeting.people',
    sessionId: '',
    meetingId: MEETING,
    at: AT,
    data: { people: extra.people ?? names.length, recorders: extra.recorders ?? 0, complete: true },
    untrusted: Object.fromEntries(
      names.map((text, index) => [`names[${index}]`, { text, source: 'party' as const, truncated: false }]),
    ),
  };
}

export function meetingState(seq: number, state: string): StreamEvent {
  return { seq, type: 'meeting.state', sessionId: '', meetingId: MEETING, at: AT, data: { state }, untrusted: {} };
}

export function note(seq: number, noteId: string, text: string): StreamEvent {
  return {
    seq,
    type: 'companion.note',
    sessionId: '',
    meetingId: MEETING,
    at: AT,
    data: { noteId, kind: 'question', sources: [{ kind: 'brief', ref: 'line-1' }] },
    untrusted: { note: { text, source: 'companion_note', truncated: false } },
  };
}

/** A panel of the call screen: a region side by side on a wide screen, the open tab's page on a narrow one. */
export const panel = (name: string) => screen.queryByRole('region', { name }) ?? screen.getByRole('tabpanel', { name });
