// The panel in Google Meet (PANT-4315) with invented answers: what it shows without a pass, that outside text stays
// text, that a refused pass takes everything off the page, and that Google's kit is asked for in a frame only. And the
// set-up on the settings page.
import { readFileSync } from 'node:fs';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MeetPanel } from '../src/meetings/MeetPanel';
import { type PanelParts, runPanel } from '../src/panel/panel';
import { fakeServices } from './support/render';
import { renderScreen, SLUG } from './support/screens';
import { clientOver, ok } from './support/wizard';

const KIT = 'https://kit.example/addons.js';
const EVIL = '<img src=x onerror="window.stolen = true">';
const MEETING = {
  data: {
    state: 'listening',
    from: 'in_the_meeting',
    lines: [{ by: 'guest' }, { by: 'cardea' }],
    points: [{ kind: 'agreed' }],
  },
  untrusted: {
    'lines[0].name': { text: `Ada ${EVIL}` },
    'lines[0].text': { text: EVIL },
    'lines[1].text': { text: 'Hello.' },
    'points[0].text': { text: `Send ${EVIL}` },
  },
};
const NOT_HERE = { data: { state: 'not_here', from: null, lines: [], points: [] }, untrusted: {} };

describe('the panel in Google Meet', () => {
  let end: AbortController;
  beforeEach(() => {
    end = new AbortController();
    const page = new DOMParser().parseFromString(readFileSync('apps/operator-ui/panel.html', 'utf8'), 'text/html');
    document.body.innerHTML = page.querySelector('main')?.outerHTML ?? '';
    Object.assign(document.documentElement.dataset, { kit: KIT, project: '123456789012' });
  });
  afterEach(() => {
    end.abort();
    document.body.innerHTML = '';
    for (const name of ['kit', 'project']) delete document.documentElement.dataset[name];
  });

  /** Runs the panel over `answers`, by route; each request is written down. */
  function open(answers: Record<string, (body: never) => [number, unknown]>, over: Partial<PanelParts> = {}) {
    const asked: { route: string; body: unknown; pass: string | null }[] = [];
    const kept = new Map<string, string>();
    const loadKit = vi.fn(async () => ({
      addon: {
        createAddonSession: async () => ({
          createSidePanelClient: async () => ({ getMeetingInfo: async () => ({ meetingCode: 'abc-defg-hij' }) }),
        }),
      },
    }));
    void runPanel(
      {
        page: document,
        framed: true,
        loadKit,
        storage: {
          getItem: (key) => kept.get(key) ?? null,
          setItem: (key, value) => void kept.set(key, value),
          removeItem: (key) => void kept.delete(key),
        },
        wait: () => new Promise((resolve) => setTimeout(resolve, 5)),
        fetch: async (input, init) => {
          const route = String(input).replace('/api/v1/panel/', '');
          const body = JSON.parse(String(init?.body)) as never;
          asked.push({ route, body, pass: new Headers(init?.headers).get('authorization') });
          const [status, answer] = answers[route]?.(body) ?? [500, {}];
          return new Response(JSON.stringify(answer), { status });
        },
        ...over,
      },
      end.signal,
    );
    return { asked, kept, loadKit };
  }
  const shown = (id: string) => document.getElementById(id)?.closest('[hidden]') === null;
  const text = (id: string) => document.getElementById(id)?.textContent ?? '';

  it.each([
    ['quiet', 'Cardea was told to be quiet. It still listens and takes notes.'],
    ['only_listens', 'Cardea only listens and takes notes.'],
    ['may_speak', 'Cardea is listening and takes notes.'],
  ])('says how it is there: %s (PANT-4524)', async (how, says) => {
    open({
      code: () => [200, { code: 'ABCD-EFGH', secret: 'the-secret', minutes: 10 }],
      pass: () => [200, { state: 'ready', pass: 'the-pass' }],
      meeting: () => [200, { ...MEETING, data: { ...MEETING.data, how } }],
    });
    await waitFor(() => expect(text('says')).toBe(says));
    expect([shown('stop'), shown('notes')]).toEqual([true, false]);
  });

  it('outside Google Meet it loads nothing and asks nothing', async () => {
    const { asked, loadKit } = open({}, { framed: false });
    await waitFor(() => expect(text('says')).toContain('Open it there'));
    expect([asked.length, loadKit.mock.calls.length]).toEqual([0, 0]);
  });

  it('without a pass it shows the code only; then the meeting, with names and words as text', async () => {
    let approved = false;
    const { asked, kept, loadKit } = open({
      code: () => [200, { code: 'ABCD-EFGH', secret: 'the-secret', minutes: 10 }],
      pass: () => [200, approved ? { state: 'ready', pass: 'the-pass' } : { state: 'waiting' }],
      meeting: () => [200, MEETING],
    });
    await waitFor(() => expect(text('code')).toBe('ABCD-EFGH'));
    expect([shown('code'), shown('lines'), shown('notes'), shown('ask')]).toEqual([true, false, false, false]);
    expect(loadKit).toHaveBeenCalledWith(KIT);
    expect(JSON.stringify(asked)).not.toContain('abc-defg-hij');

    approved = true;
    await waitFor(() => expect(text('lines')).toContain('Hello.'));
    expect([shown('code'), shown('stop'), shown('notes')]).toEqual([false, true, false]);
    expect(document.querySelector('img')).toBeNull();
    expect(text('lines')).toContain(EVIL);
    expect(text('points')).toBe(`Agreed: Send ${EVIL}`);
    expect([...kept.values()]).toEqual(['the-pass']);
    expect(asked.at(-1)).toEqual({ route: 'meeting', body: { code: 'abc-defg-hij' }, pass: 'Bearer the-pass' });
  });

  it('a withdrawn pass takes the meeting off the page and shows a code again', async () => {
    let withdrawn = false;
    const { kept } = open(
      {
        code: () => [200, { code: 'ABCD-EFGH', secret: 'the-secret', minutes: 10 }],
        pass: () => [200, { state: 'waiting' }],
        meeting: () => (withdrawn ? [401, { error: { message: 'no' } }] : [200, MEETING]),
      },
      { storage: undefined as never },
    );
    await waitFor(() => expect(text('code')).toBe('ABCD-EFGH'));
    expect(text('lines')).toBe('');
    expect(kept.size).toBe(0);
    end.abort();

    end = new AbortController();
    const store = new Map([['cardea.panel.pass', 'the-pass']]);
    open(
      {
        code: () => [200, { code: 'JKLM-NPQR', secret: 'the-secret', minutes: 10 }],
        pass: () => [200, { state: 'waiting' }],
        meeting: () => (withdrawn ? [401, { error: { message: 'no' } }] : [200, MEETING]),
      },
      {
        storage: {
          getItem: (key) => store.get(key) ?? null,
          setItem: (key, value) => void store.set(key, value),
          removeItem: (key) => void store.delete(key),
        },
      },
    );
    await waitFor(() => expect(text('lines')).toContain('Hello.'));
    withdrawn = true;
    await waitFor(() => expect(text('code')).toBe('JKLM-NPQR'));
    expect([text('lines'), text('points'), store.size, shown('stop')]).toEqual(['', '', 0, false]);
  });

  it('an unknown meeting offers notes, says the rule first and sends Cardea only after a yes', async () => {
    const RULE = 'Tell everybody in the meeting first.';
    let there = false;
    let refused = false;
    const { asked } = open(
      {
        meeting: () => [200, there ? MEETING : NOT_HERE],
        notes: ({ confirm }: { confirm?: string }) => {
          if (refused) return [400, { error: { message: 'Another meeting is on.' } }];
          if (confirm !== RULE) return [200, { confirm: RULE }];
          there = true;
          return [200, { sent: true }];
        },
        stop: () => {
          there = false;
          return [200, { stopped: true }];
        },
      },
      { storage: { getItem: () => 'the-pass', setItem: () => {}, removeItem: () => {} } },
    );
    await waitFor(() => expect(shown('notes')).toBe(true));
    // Refused, the reason stands where the button is.
    refused = true;
    await userEvent.click(screen.getByRole('button', { name: 'Take notes now' }));
    await waitFor(() => expect(text('problem')).toBe('Another meeting is on.'));
    expect(shown('problem')).toBe(true);
    refused = false;
    await userEvent.click(screen.getByRole('button', { name: 'Take notes now' }));
    expect(text('problem')).toBe('');
    await waitFor(() => expect(text('confirm-text')).toBe(RULE));
    expect(there).toBe(false);
    await userEvent.click(screen.getByRole('button', { name: 'Send it in' }));
    await waitFor(() => expect(shown('stop')).toBe(true));
    await userEvent.click(screen.getByRole('button', { name: 'Stop' }));
    await waitFor(() => expect(shown('notes')).toBe(true));
    expect(asked.filter(({ route }) => route === 'notes').map(({ body }) => body)).toEqual([
      { code: 'abc-defg-hij' },
      { code: 'abc-defg-hij' },
      { code: 'abc-defg-hij', confirm: RULE },
    ]);
  });
});

describe('setting the panel up', () => {
  const SHOWN = {
    receptionist: SLUG,
    address: 'https://cardea.example/meet-panel',
    needs: ['You need a Google Workspace account.'],
    project_number: null,
    steps: [{ title: 'Choose your project', detail: 'Sign in.', opens: 'https://console.example/' }],
    manifest: '{"addOns":{}}',
    from_google: 'One script from Google.',
    passes: [
      {
        id: 'panel_0123456789abcdef',
        device: 'Google Meet panel',
        created_at: '2030-01-07T10:00:00.000Z',
        expires_at: '2030-02-06T10:00:00.000Z',
      },
    ],
  };

  it('without an https address it asks for that and shows nothing else', async () => {
    const { client } = clientOver({
      'meetings.panel.show': () =>
        ok({ ...SHOWN, address: null, needs: ['First Cardea needs an https address.'], steps: [], manifest: null }),
    });
    renderScreen(<MeetPanel slug={SLUG} />, { services: fakeServices({ client }) });
    expect(await screen.findByText('First Cardea needs an https address.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Use Tailscale' })).toBeTruthy();
    expect(screen.queryByLabelText('The code the panel shows')).toBeNull();
  });

  it('names the steps, keeps the number, approves a typed code and withdraws a pass', async () => {
    const done: unknown[] = [];
    const { client } = clientOver({
      'meetings.panel.show': () => ok(SHOWN),
      'meetings.panel.set': (input: unknown) => {
        done.push(input);
        return ok({ project_number: '123456789012', filed_as: 'meet-panel-deployment.json' });
      },
      'meetings.panel.withdraw': (input: unknown) => {
        done.push(input);
        return ok({ pass: 'panel_0123456789abcdef', withdrawn: true });
      },
    });
    const approvePanel = vi.fn(async () => {});
    renderScreen(<MeetPanel slug={SLUG} />, { services: fakeServices({ client, person: { approvePanel } }) });
    expect((await screen.findByRole('link', { name: 'Open the page' })).getAttribute('href')).toBe(
      'https://console.example/',
    );
    await userEvent.type(screen.getByLabelText('The number of your Google project'), '123456789012');
    await userEvent.click(screen.getByRole('button', { name: 'Keep the number' }));
    await screen.findByText('The number is kept.');
    await userEvent.type(screen.getByLabelText('The code the panel shows'), 'ABCD-EFGH');
    await userEvent.click(screen.getByRole('button', { name: 'Open the panel' }));
    await screen.findByText('The panel is open in that browser now.');
    expect(approvePanel).toHaveBeenCalledWith(SLUG, 'ABCD-EFGH');
    await userEvent.click(screen.getByRole('button', { name: /^Withdraw Google Meet panel/ }));
    await screen.findByText('Withdrawn. That panel shows a code again.');
    expect(done).toEqual([{ project_number: '123456789012' }, { slug: SLUG, pass: 'panel_0123456789abcdef' }]);
  });
});
