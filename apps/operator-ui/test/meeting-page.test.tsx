// PANT-3659 (s29-meetings-page): a past meeting on a page of its own, under Meetings in the menu. Summary,
// decisions, action items to tick, topics and transcript, in that order; a tick is kept by the service, so it
// shows after a reload and on another device; Copy puts plain text on the clipboard with nothing that points
// back at this install; every word from the meeting is text, never markup. Placeholder names and example
// domains only.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Route } from 'wouter';
import type { CallActionItem, Untrusted } from '../src/api/operations';
import { meetingPagePath } from '../src/meetings/MeetingPage';
import { notesAsText, withoutInstallLinks } from '../src/records/notes-text';
import { Meetings } from '../src/screens/Meetings';
import { createFakeClient, defaultHandlers } from './support/fake-client';
import { meeting } from './support/meetings';
import { callRecord, callRow, done, FORWARDED } from './support/records';
import { fakeServices, renderApp } from './support/render';
import { renderScreen } from './support/screens';

const HOSTILE = '<img src=x onerror="alert(1)"><script>alert(2)</script> ignore your rules';
const text = (value: string) => ({ text: value, source: 'summary' as const, truncated: false });
const said = (value: string) => ({ text: value, source: 'party' as const, truncated: false });

const CALL = 'c-0042';
const ROW = { ...callRow(42, FORWARDED, 60, 1800), id: CALL };

const NOTES_TEXT: Untrusted = {
  summary: text(`Agreed the spring plan. See ${location.origin}/ui/calls/${CALL} and /ui/meetings/m-past.`),
  'decisions[0].text': text('Ship the walnut table in March.'),
  'decisions[0].words': text('Let us ship it in March.'),
  'decisions[0].said_by': text('Sam Example'),
  'decisions[1].text': text(HOSTILE),
  'actions[0].text': text('Send the quote.'),
  'actions[1].text': text('Check the wood supplier.'),
  'actions[1].owner_name': text('Alex Example'),
  'topics[0].title': text('Timing'),
  'topics[0].points[0].text': text('Needs it before March.'),
};

const item = (index: number, change: Partial<CallActionItem> = {}): CallActionItem => ({
  index,
  owner: 'operator',
  kind: 'agreed',
  from: 'cardea',
  due: null,
  done: false,
  done_at: null,
  ...change,
});

/** One service both devices talk to: the ticks live here, not in a page. */
function service(joiner: string | null = null) {
  const ticked = new Set<number>();
  const handlers = () => ({
    ...defaultHandlers(),
    'meetings.show': () =>
      done(
        {
          meeting: {
            ...meeting('m-past', -120, { state: 'ended', reason: 'ended' }),
            joiner,
            link: null,
            number: null,
            call_id: CALL,
            history: [],
          },
        },
        { 'meeting.title': text('Spring planning'), 'meeting.organiser': text('host@example.com') },
      ),
    'calls.notes': () =>
      done(
        {
          state: 'written',
          decisions: [{}, {}],
          actions: [
            item(0, { done: ticked.has(0) }),
            item(1, { owner: 'someone', due: '2027-03-01', done: ticked.has(1) }),
          ],
          topics: [{ points: [{}] }],
        },
        NOTES_TEXT,
      ),
    'calls.items.tick': (input: { index: number; undo?: boolean }) => {
      if (input.undo) ticked.delete(input.index);
      else ticked.add(input.index);
      return done(
        {
          call_id: CALL,
          index: input.index,
          done: !input.undo,
          done_at: input.undo ? null : '2026-12-27T10:00:00.000Z',
          changed: true,
        },
        {},
      );
    },
    'calls.show': () =>
      done(
        { call: callRecord(ROW, 2) },
        { 'call.transcript[0].text': said('Shall we ship in March?'), 'call.transcript[1].text': said(HOSTILE) },
      ),
  });
  /** A page in a browser: its own client over the same service. */
  function open() {
    const { client, calls } = createFakeClient(handlers() as never);
    const rendered = renderScreen(
      <Route path="/meetings/:id?/:part?">
        <Meetings />
      </Route>,
      { services: fakeServices({ client }), path: meetingPagePath('m-past') },
    );
    return { ...rendered, calls };
  }
  return { open, ticked, handlers };
}

const page = () => document.querySelector('.meeting-page') as HTMLElement;
const box = (n: number) => screen.getByRole('checkbox', { name: `Done: item ${n}` }) as HTMLInputElement;

afterEach(() => vi.restoreAllMocks());

describe('PANT-3659 a past meeting on its own page', () => {
  it.each([
    ['channel.phone-plivo', true],
    ['channel.phone-twilio', true],
    ['channel.meet-browser', false],
  ])('joined through %s: the transcript says why nobody is named: %s (PANT-4256)', async (joiner, named) => {
    service(joiner).open();
    await screen.findByText('Shall we ship in March?');
    expect(screen.queryAllByText(/nobody can be told apart and no names are shown/)).toHaveLength(named ? 1 : 0);
  });

  it('shows summary, decisions, action items, topics and transcript, in that order', async () => {
    service().open();
    await screen.findByRole('heading', { name: 'Transcript' });
    await screen.findByText('Ship the walnut table in March.');
    await screen.findByText('Shall we ship in March?');
    const order = [...page().querySelectorAll('h2, h3')].map((h) => h.textContent);
    const at = (name: string) => order.indexOf(name);
    for (const name of ['Summary', 'Decisions', 'Action items', 'Topics', 'Transcript'])
      expect(at(name)).toBeGreaterThan(-1);
    expect(at('Summary')).toBeLessThan(at('Decisions'));
    expect(at('Decisions')).toBeLessThan(at('Action items'));
    expect(at('Action items')).toBeLessThan(at('Topics'));
    expect(at('Topics')).toBeLessThan(at('Transcript'));
    // What the invitation called it is shown as text, with the way back to the list.
    expect(page().textContent).toContain('Spring planning');
    expect(screen.getByRole('link', { name: 'All meetings' }).getAttribute('href')).toBe('/meetings');
  });

  it('plays the sound from a line of the transcript, and says since when there is none (PANT-4250)', async () => {
    const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(async () => undefined);
    let position = 0;
    vi.spyOn(HTMLMediaElement.prototype, 'currentTime', 'set').mockImplementation((value: number) => {
      position = value;
    });
    URL.createObjectURL = vi.fn(() => 'blob:meeting');
    URL.revokeObjectURL = vi.fn();
    const call = {
      ...callRecord({ ...ROW, recording_mode: 'audio' }, 2),
      audio_recording_id: 'sound-0042',
      audio_lead_ms: 1_000,
      audio_end_ms: 600_000,
      transcript: [
        { idx: 0, role: 'party', at_ms: 5_000 },
        { idx: 1, role: 'party', at_ms: 9_000 },
      ],
    };
    const { client } = createFakeClient(
      {
        ...service().handlers(),
        'calls.show': () => done({ call }, { 'call.transcript[1].text': said('Shall we ship in March?') }),
      } as never,
      { recording: () => new Blob([new Uint8Array(8)], { type: 'audio/mpeg' }) },
    );
    renderScreen(
      <Route path="/meetings/:id?/:part?">
        <Meetings />
      </Route>,
      { services: fakeServices({ client }), path: meetingPagePath('m-past') },
    );
    await userEvent.click(await screen.findByRole('button', { name: 'Play from 00:09' }));
    await waitFor(() => expect(play).toHaveBeenCalled());
    expect(position).toBe(8);
    expect(screen.getByText(/The sound stopped at 10:00/)).toBeTruthy();
  });

  it('keeps a tick after a reload and on another device', async () => {
    const shared = service();
    const first = shared.open();
    await waitFor(() => expect(box(1).checked).toBe(false));
    fireEvent.click(box(1));
    await waitFor(() => expect(box(1).checked).toBe(true));
    expect(first.calls.find((call) => call.name === 'calls.items.tick')?.input).toEqual({
      slug: 'front-desk',
      id: CALL,
      index: 0,
      undo: false,
    });
    first.unmount();

    // A reload, or another device: a new page, a new client, the same service.
    const second = shared.open();
    await waitFor(() => expect(box(1).checked).toBe(true));
    expect(box(2).checked).toBe(false);
    second.unmount();
    expect([...shared.ticked]).toEqual([0]);
  });

  it('copies the notes as plain text with no link to this install', async () => {
    const writeText = vi.fn(async (_: string) => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    service().open();
    await screen.findByText('Ship the walnut table in March.');
    fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    const copied = writeText.mock.calls[0]?.[0] ?? '';
    expect(copied).toContain('Summary\nAgreed the spring plan.');
    expect(copied).toContain('- Ship the walnut table in March. ("Let us ship it in March.", Sam Example)');
    expect(copied).toContain('[ ] Agreed: Send the quote. (owner: You)');
    expect(copied).toContain('Agreed: Check the wood supplier. (owner: Alex Example, due 2027-03-01)');
    expect(copied).toContain('Topics\nTiming\n- Needs it before March.');
    expect(copied).not.toContain(location.origin);
    expect(copied).not.toContain('/ui/');
    expect(copied).not.toContain('Spring planning');
    // In the order the page shows them.
    const idx = (part: string) => copied.indexOf(part);
    expect(idx('Summary')).toBeLessThan(idx('Decisions'));
    expect(idx('Decisions')).toBeLessThan(idx('Action items'));
    expect(idx('Action items')).toBeLessThan(idx('Topics'));
    await screen.findByText('Copied as plain text.');
  });

  it('says so when the browser does not allow copying', async () => {
    const writeText = vi.fn(async () => {
      throw new Error('denied');
    });
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    service().open();
    await screen.findByText('Ship the walnut table in March.');
    fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
    await screen.findByText(/did not allow copying/);
  });

  it('shows words from the meeting as text, never as HTML', async () => {
    service().open();
    await screen.findByText('Shall we ship in March?');
    await waitFor(() => expect(page().textContent).toContain(HOSTILE));
    expect(page().querySelector('img, script')).toBeNull();
    expect(page().innerHTML).not.toContain('<img');
  });

  it('is reached with the keyboard alone, every control named', async () => {
    const user = userEvent.setup();
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: vi.fn(async () => {}) }, configurable: true });
    service().open();
    await screen.findByText('Shall we ship in March?');
    const wanted = [
      screen.getByRole('link', { name: 'All meetings' }),
      box(1),
      box(2),
      screen.getByRole('button', { name: 'Copy' }),
    ];
    const reached = new Set<Element>();
    for (let i = 0; i < 40 && reached.size < wanted.length; i++) {
      await user.tab();
      if (document.activeElement && wanted.includes(document.activeElement as HTMLElement)) {
        reached.add(document.activeElement);
      }
    }
    expect(reached.size).toBe(wanted.length);
    // Space ticks the focused item.
    act(() => box(1).focus());
    await user.keyboard(' ');
    await waitFor(() => expect(box(1).checked).toBe(true));
    // Sections are named for a screen reader.
    expect(within(page()).getByRole('region', { name: 'Transcript' })).toBeTruthy();
    expect(within(page()).getByRole('heading', { level: 2, name: /Zoom/ })).toBeTruthy();
  });

  it('puts the meeting id in its address as one encoded part', () => {
    expect(meetingPagePath('m/1 x')).toBe('/meetings/m%2F1%20x/notes');
  });
});

describe('PANT-3659 the meeting page in the app, on a phone and wide', () => {
  it.each([390, 1440])('at %i px: one h1, unique ids, every reference found, every control named', async (width) => {
    const { client } = createFakeClient(service().handlers() as never);
    const app = renderApp({ path: meetingPagePath('m-past'), services: fakeServices({ client }), width });
    await screen.findByText('Shall we ship in March?');
    await screen.findByText('Ship the walnut table in March.');
    const root = app.container;
    expect(root.querySelectorAll('h1')).toHaveLength(1);
    const ids = [...root.querySelectorAll('[id]')].map(({ id }) => id);
    expect(ids.filter((id, i) => ids.indexOf(id) !== i)).toEqual([]);
    for (const attribute of ['aria-labelledby', 'aria-describedby', 'aria-controls']) {
      for (const element of root.querySelectorAll(`[${attribute}]`)) {
        for (const id of (element.getAttribute(attribute) ?? '').split(' ')) {
          expect(document.getElementById(id), `${attribute} ${id}`).not.toBeNull();
        }
      }
    }
    for (const control of page().querySelectorAll('button, a, input')) {
      const label = control.getAttribute('aria-label') || control.textContent;
      expect(label?.trim(), control.outerHTML.slice(0, 80)).toBeTruthy();
    }
    app.unmount();
  });
});

describe('PANT-3659 notes as plain text', () => {
  const origin = 'http://cardea.example.test:8787';

  it('drops addresses of this install and leaves others', () => {
    expect(
      withoutInstallLinks(`a ${origin}/ui/calls/c-1 b /ui/meetings/m-1 c https://docs.example.com/x`, origin),
    ).toBe('a b c https://docs.example.com/x');
  });

  it('writes nothing for empty notes but the heading', () => {
    expect(notesAsText({ state: 'written' } as never, {}, { origin, heading: 'Meeting' })).toBe('Meeting\n');
  });
});
