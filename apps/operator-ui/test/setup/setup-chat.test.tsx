// The start page and the setup chat (PANT-3394): the words come only from the untrusted part and are drawn as text,
// the plan beside them is edited by hand, Create shows what the operations really made, and the test talk is on the
// same page. Invented names and text only.
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { createOperationsClient } from '../../src/api/client';
import type { SetupChat as Answer } from '../../src/api/operations';
import type { PersonClient } from '../../src/api/person';
import { createMemorySession } from '../../src/api/session';
import { SPEAK } from '../../src/components/DictationButton';
import { SAVE_KEY } from '../../src/setup/ModelKeyForm';
import { JUST_DO_IT, LOOK_AGAIN_MS } from '../../src/setup/SetupChat';
import { Start } from '../../src/setup/Start';
import { knowsNothingLine } from '../../src/talk/knows';
import { fakeServices } from '../support/render';
import { renderScreen } from '../support/screens';
import { clientOver, type Reply } from '../support/wizard';

const base: Answer = {
  chat_id: 'setup-000000000000000001',
  state: 'open',
  waiting: false,
  lines: [{ you: null, assistant: 'What should your assistant be called?' }],
  draft: { company: null, assistants: [], roles: [] },
  missing: ['an assistant', 'something for them to do'],
  ready: false,
  model: { ready: true, provider: 'llm.openai', name: 'example', command: 'cardea setup model', problem: null },
  made: [],
};
const drafted: Answer = {
  ...base,
  lines: [...base.lines, { you: 'Nova <b>please</b>', assistant: null }, { you: null, assistant: 'Nova it is.' }],
  draft: {
    company: null,
    assistants: [
      {
        id: 'a1',
        name: { value: 'Nova', source: 'said' },
        manner: { value: 'Warm', source: 'assumed' },
        character: null,
      },
      { id: 'a2', name: { value: 'Otto', source: 'said' }, manner: null, character: null },
    ],
    roles: [{ id: 'r3', kind: 'sales', kind_source: 'said', job: null, assistants: ['a1'] }],
  },
  missing: [],
  ready: true,
};

/** The envelope: marked text is taken out of `data` and put in `untrusted` under its path. */
function envelope(answer: Answer): Reply {
  const data = structuredClone(answer);
  const untrusted: Record<string, unknown> = {};
  const take = (held: Record<string, unknown> | null, key: string, path: string) => {
    if (held === null || held[key] === null) return;
    untrusted[`${path}.${key}`] = { text: held[key], source: 'operator', truncated: false };
    held[key] = null;
  };
  data.lines.forEach((line, i) => {
    take(line, 'you', `lines[${i}]`);
    take(line, 'assistant', `lines[${i}]`);
  });
  take(data.draft.company, 'value', 'draft.company');
  data.draft.assistants.forEach((one, i) => {
    for (const part of ['name', 'manner', 'character'] as const) {
      take(one[part], 'value', `draft.assistants[${i}].${part}`);
    }
  });
  data.draft.roles.forEach((role, i) => {
    take(role.job, 'value', `draft.roles[${i}].job`);
  });
  return { status: 200, body: { data, untrusted } };
}

function open(handlers: Record<string, () => Reply>) {
  const { client, seen } = clientOver(handlers);
  renderScreen(<Start />, { services: fakeServices({ client }), path: '/start/chat' });
  return seen;
}

afterEach(() => vi.useRealTimers());

describe('the start page', () => {
  it('opens on the first of the four places, with the other ways one step further (PANT-3527)', async () => {
    const { location } = renderScreen(<Start />, { path: '/start' });
    await waitFor(() => expect(location.history.at(-1)).toBe('/start/company'));
    expect(screen.getByRole('button', { name: 'Read my website' }).classList.contains('btn-call')).toBe(true);
    expect(screen.getByRole('link', { name: /Or talk it all through with Cardea/ }).getAttribute('href')).toBe(
      '/start/interview',
    );
    const others = within(screen.getByRole('list', { name: 'Other ways' }));
    expect(others.getAllByRole('link').map((link) => link.getAttribute('href'))).toEqual([
      '/start/chat',
      '/settings/setup',
    ]);
    expect(others.getByRole('link', { name: 'Type it instead' }).classList.contains('btn')).toBe(false);
  });
});

describe('the setup chat', () => {
  it('sends what is said and draws the words as text, with the plan beside them', async () => {
    const user = userEvent.setup();
    const seen = open({ 'setup.chat.start': () => envelope(base), 'setup.chat.say': () => envelope(drafted) });
    await user.type(await screen.findByLabelText(/What you want/), 'Nova please{Enter}');
    const log = screen.getByRole('log');
    expect(await within(log).findByText('Nova <b>please</b>')).toBeTruthy();
    expect(log.querySelector('b')).toBeNull();
    expect(seen.at(-1)).toMatchObject({ name: 'setup.chat.say', body: { text: 'Nova please' } });
    const [nova] = within(screen.getByRole('list', { name: 'Assistants' })).getAllByRole('listitem');
    expect((within(nova as HTMLElement).getByLabelText('Name') as HTMLInputElement).value).toBe('Nova');
    expect(within(nova as HTMLElement).getByText(/my guess/)).toBeTruthy();
  });

  it('calls itself Cardea, never an assistant (PANT-3613)', async () => {
    open({ 'setup.chat.start': () => envelope(base) });
    const log = await screen.findByRole('log');
    await within(log).findByText('What should your assistant be called?');
    expect(log.textContent).toContain('Cardea');
    expect(log.textContent).not.toMatch(/setup assistant/i);
  });

  it('has the Speak button beside the box, saying who hears the voice (PANT-3517)', async () => {
    Object.defineProperty(window.navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: async () => ({ getTracks: () => [] }) },
    });
    onTestFinished(() => {
      Reflect.deleteProperty(window.navigator, 'mediaDevices');
    });
    open({
      'setup.chat.start': () => envelope(base),
      'talk.voice': () => ({ status: 200, body: { data: { configured: true, heard_by: 'openai' }, untrusted: {} } }),
    });
    const box = await screen.findByLabelText(/What you want/);
    const speak = await screen.findByRole('button', { name: SPEAK });
    expect(speak.closest('form')).toBe(box.closest('form'));
    expect(screen.getByText(/goes to OpenAI to be written down/)).toBeTruthy();
  });

  it('every part is changed by hand, and an emptied name comes back', async () => {
    const user = userEvent.setup();
    const seen = open({ 'setup.chat.start': () => envelope(drafted), 'setup.chat.edit': () => envelope(drafted) });
    const [name] = await screen.findAllByLabelText('Name');
    await user.clear(name as HTMLElement);
    await user.tab();
    expect((name as HTMLInputElement).value).toBe('Nova');
    await user.type(name as HTMLElement, 'h{Enter}');
    await waitFor(() => expect(seen.at(-1)?.body).toMatchObject({ what: 'assistant', id: 'a1', name: 'Novah' }));
    await user.click(screen.getByRole('checkbox', { name: 'Otto' }));
    await waitFor(() => expect(seen.at(-1)?.body).toMatchObject({ what: 'role', id: 'r3', assistants: ['a1', 'a2'] }));
    await user.selectOptions(screen.getByLabelText('What it does'), 'internal-assistant');
    await waitFor(() => expect(seen.at(-1)?.body).toMatchObject({ id: 'r3', kind: 'internal-assistant' }));
    await user.click(screen.getByRole('button', { name: 'Take out Otto' }));
    await waitFor(() => expect(seen.at(-1)?.body).toMatchObject({ id: 'a2', remove: true }));
  });

  it('without a model it shows the one command, and looks again', async () => {
    const user = userEvent.setup();
    const none = { ...drafted, model: { ...base.model, ready: false } };
    open({ 'setup.chat.start': () => envelope(none), 'setup.chat.show': () => envelope(drafted) });
    expect(await screen.findByText('cardea setup model')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Create' }) as HTMLButtonElement).disabled).toBe(true);
    await user.click(screen.getByRole('button', { name: 'Check again' }));
    await waitFor(() => expect(screen.queryByText('cardea setup model')).toBeNull());
    expect((screen.getByRole('button', { name: 'Create' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('takes the key once, in a password box that is emptied, and goes on (PANT-3397)', async () => {
    const user = userEvent.setup();
    const none = { ...drafted, model: { ...base.model, ready: false } };
    const { client, seen } = clientOver({
      'setup.chat.start': () => envelope(none),
      'setup.chat.show': () => envelope(drafted),
    });
    const given: unknown[] = [];
    let answers = false;
    const giveModel: PersonClient['giveModel'] = async (one) => {
      given.push(one);
      return answers ? { answers } : { answers, problem: 'the key was refused' };
    };
    renderScreen(<Start />, { services: fakeServices({ client, person: { giveModel } }), path: '/start/chat' });
    const box = (await screen.findByLabelText('Example API key')) as HTMLInputElement;
    expect([box.type, box.autocomplete]).toEqual(['password', 'off']);
    await user.type(box, 'invented-key-1');
    await user.click(screen.getByRole('button', { name: SAVE_KEY }));
    expect(await screen.findByText(/did not answer: the key was refused/)).toBeTruthy();
    expect(box.value).toBe('');
    expect(document.documentElement.outerHTML).not.toContain('invented-key-1');
    answers = true;
    await user.type(box, 'invented-key-2');
    await user.click(screen.getByRole('button', { name: SAVE_KEY }));
    await waitFor(() => expect(screen.queryByLabelText('Example API key')).toBeNull());
    expect(given).toEqual(
      ['invented-key-1', 'invented-key-2'].map((key) => ({
        adapter: 'llm.example',
        settings: { model: 'example-1' },
        keys: { API_KEY: key },
      })),
    );
    // No operation, and no storage, ever held it.
    expect(JSON.stringify([seen, { ...localStorage }, { ...sessionStorage }])).not.toContain('invented-key');
  });

  it('keeps the words when they could not be sent, and says so', async () => {
    const user = userEvent.setup();
    open({
      'setup.chat.start': () => envelope(base),
      'setup.chat.say': () => ({ status: 400, body: { error: { code: 'refused', message: 'Not now.' } } }),
    });
    await user.type(await screen.findByLabelText(/What you want/), 'Nova{Enter}');
    expect(await screen.findByText('Not now.')).toBeTruthy();
    expect((screen.getByLabelText(/What you want/) as HTMLTextAreaElement).value).toBe('Nova');
  });

  it('what a call changed in the same chat shows without typing (PANT-3398)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const seen = open({ 'setup.chat.start': () => envelope(base), 'setup.chat.show': () => envelope(drafted) });
    expect(await screen.findByText('What should your assistant be called?')).toBeTruthy();
    expect(screen.queryByText('Nova it is.')).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(LOOK_AGAIN_MS));
    expect(await within(screen.getByRole('log')).findByText('Nova it is.')).toBeTruthy();
    expect(seen.at(-1)).toMatchObject({ name: 'setup.chat.show', body: { chat_id: base.chat_id } });
    const [nova] = within(screen.getByRole('list', { name: 'Assistants' })).getAllByRole('listitem');
    expect((within(nova as HTMLElement).getByLabelText('Name') as HTMLInputElement).value).toBe('Nova');
  });

  it('while they are away it only says it waits', async () => {
    open({ 'setup.chat.start': () => envelope({ ...base, waiting: true }) });
    expect(await screen.findByText(/Take your time/)).toBeTruthy();
    expect(screen.getByRole('button', { name: JUST_DO_IT })).toBeTruthy();
  });

  it('Create shows what was made and what waits, and each assistant is somebody to call (PANT-3518)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const made: Answer = {
      ...drafted,
      made: [
        { id: 'a1', what: 'assistant', slug: 'nova', state: 'waiting', approve: 'cardea approve ap-1' },
        { id: 'r3', what: 'role', slug: 'studio', state: 'made', approve: null },
      ],
    };
    const done: Answer = {
      ...made,
      state: 'done',
      made: made.made.map((one) => ({ ...one, state: 'made', approve: null })),
    };
    const finished = [made];
    const seen = open({
      'setup.chat.start': () => envelope(drafted),
      'setup.chat.finish': () => envelope(finished.shift() ?? done),
      'setup.chat.show': () => envelope(done),
      'talk.voice': () => ({ status: 200, body: { data: { configured: true } } }),
      'knowledge.list': () => ({ status: 200, body: { data: { count: 0 } } }),
    });
    const create = await screen.findByRole('button', { name: 'Create' });
    const beforeCreate = seen.length;
    await user.click(create);
    const list = await screen.findByRole('list', { name: 'What was made' });
    expect(await within(list).findByRole('button', { name: 'Approve: Nova' })).toBeTruthy();
    expect(within(list).getByText(/Talks with possible customers, with Nova: made/)).toBeTruthy();
    // What was made is no longer changed here.
    expect((screen.getAllByLabelText('Name')[0] as HTMLInputElement).disabled).toBe(true);
    const card = screen.getByRole('article', { name: 'Nova' });
    expect(within(card).getByText('Talks with possible customers')).toBeTruthy();
    expect(await within(card).findByRole('button', { name: 'Call Nova' })).toBeTruthy();
    expect(within(card).getByRole('button', { name: 'Talk by typing' }).className).toContain('btn-quiet');
    // Nothing stored about the company yet: said plainly before the first call.
    expect(await within(card).findByText(knowsNothingLine('Nova'))).toBeTruthy();
    // Dictation also checks the existing receptionist. The card must check the newly created role.
    expect(seen.slice(beforeCreate)).toContainEqual(
      expect.objectContaining({ name: 'talk.voice', body: { slug: 'studio' } }),
    );
    expect(seen.find((call) => call.name === 'knowledge.list')?.body).toEqual({ slug: 'studio' });
    expect(seen.some((call) => call.name === 'try.start')).toBe(false);
    await act(() => vi.advanceTimersByTimeAsync(LOOK_AGAIN_MS));
    expect(await screen.findByText('Your setup is ready')).toBeTruthy();
    // Create went on by itself after the approval, and the card stays.
    await waitFor(() => expect(seen.filter((call) => call.name === 'setup.chat.finish')).toHaveLength(2));
    expect(screen.getByRole('button', { name: 'Call Nova' })).toBeTruthy();
  });
});

/**
 * A slow server for the plan (PANT-3515): every call takes `ms`, and `setup.chat.edit` changes its own draft the way
 * the real one does for the parts the plan sends. `refuse` makes the next edit fail. `hold`, when set, keeps every
 * edit's reply back until that promise settles, so a test can look at the page before the answer arrives whatever
 * the machine's load.
 */
function slowServer(start: Answer, ms = 800) {
  const draft = structuredClone(start);
  let counter = 10;
  const seen: { name: string; body: Record<string, unknown> }[] = [];
  const state: { refuse: boolean; hold?: Promise<void> } = { refuse: false };
  const edit = (body: Record<string, unknown>) => {
    const { what, id, name, assistants, remove } = body as {
      what: string;
      id?: string;
      name?: string;
      assistants?: string[];
      remove?: boolean;
    };
    if (what === 'assistant') {
      let one = draft.draft.assistants.find((held) => held.id === id);
      if (one === undefined) {
        counter += 1;
        one = { id: `a${counter}`, name: null, manner: null, character: null };
        draft.draft.assistants.push(one);
      }
      if (remove) draft.draft.assistants = draft.draft.assistants.filter((held) => held !== one);
      if (name !== undefined) one.name = { value: name, source: 'edited' };
    } else if (what === 'role') {
      let role = draft.draft.roles.find((held) => held.id === id);
      if (role === undefined) {
        counter += 1;
        role = { id: `r${counter}`, kind: null, kind_source: null, job: null, assistants: [] };
        draft.draft.roles.push(role);
      }
      if (assistants !== undefined) role.assistants = assistants;
    }
  };
  const fetch = (async (url: RequestInfo | URL, init: RequestInit = {}) => {
    const name = decodeURIComponent(String(url).split('/').at(-1) ?? '');
    const body = typeof init.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {};
    if (!name.startsWith('setup.chat.')) {
      const none = { error: { code: 'invalid_input', message: `no fake for ${name}` } };
      return new Response(JSON.stringify(none), { status: 400, headers: { 'content-type': 'application/json' } });
    }
    seen.push({ name, body });
    await new Promise((done) => setTimeout(done, ms));
    if (name === 'setup.chat.edit' && state.hold !== undefined) await state.hold;
    let reply = envelope(draft);
    if (name === 'setup.chat.edit') {
      if (state.refuse) {
        state.refuse = false;
        reply = { status: 400, body: { error: { code: 'refused', message: 'That assistant is not in the draft.' } } };
      } else {
        edit(body);
        reply = envelope(draft);
      }
    }
    return new Response(JSON.stringify(reply.body), {
      status: reply.status,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof globalThis.fetch;
  const client = createOperationsClient({ session: createMemorySession('test-token'), fetch });
  renderScreen(<Start />, { services: fakeServices({ client }), path: '/start/chat' });
  return { draft, seen, state };
}

const four: Answer = {
  ...drafted,
  draft: {
    company: null,
    assistants: ['Nova', 'Otto', 'Pia', 'Quin'].map((name, i) => ({
      id: `a${i + 1}`,
      name: { value: name, source: 'said' as const },
      manner: null,
      character: null,
    })),
    roles: [{ id: 'r5', kind: 'sales', kind_source: 'said', job: null, assistants: [] }],
  },
};

describe('the plan on a slow server (PANT-3515)', () => {
  it('four quick ticks show at once and all four are saved, one call at a time', async () => {
    const user = userEvent.setup();
    const { draft, seen } = slowServer(four);
    const names = ['Nova', 'Otto', 'Pia', 'Quin'];
    await screen.findByRole('checkbox', { name: 'Nova' }, { timeout: 3000 });
    for (const name of names) await user.click(screen.getByRole('checkbox', { name }));
    for (const name of names) expect((screen.getByRole('checkbox', { name }) as HTMLInputElement).checked).toBe(true);
    await waitFor(() => expect(draft.draft.roles[0]?.assistants).toEqual(['a1', 'a2', 'a3', 'a4']), {
      timeout: 8000,
    });
    // One at a time, each list worked out from what was on the screen: no tick undoes another.
    const edits = seen.filter((call) => call.name === 'setup.chat.edit').map((call) => call.body.assistants);
    expect(edits).toEqual([['a1'], ['a1', 'a2'], ['a1', 'a2', 'a3'], ['a1', 'a2', 'a3', 'a4']]);
    await waitFor(() => expect(seen.at(-1)?.name).toBe('setup.chat.edit'));
    for (const name of names) expect((screen.getByRole('checkbox', { name }) as HTMLInputElement).checked).toBe(true);
  }, 15000);

  it('leaving a name by clicking "Add an assistant" saves the name and adds one', async () => {
    const user = userEvent.setup();
    const nameless: Answer = {
      ...base,
      draft: { company: null, assistants: [{ id: 'a1', name: null, manner: null, character: null }], roles: [] },
    };
    const { draft, seen } = slowServer(nameless);
    const name = await screen.findByLabelText('Name', {}, { timeout: 3000 });
    const add = screen.getByRole('button', { name: 'Add an assistant' }) as HTMLButtonElement;
    expect(add.disabled).toBe(true);
    await user.type(name, 'Nova');
    expect(add.disabled).toBe(false);
    await user.click(add);
    // Both show at once: the name is kept and a second assistant is there before any answer.
    expect((name as HTMLInputElement).value).toBe('Nova');
    expect(screen.getAllByLabelText('Name')).toHaveLength(2);
    // A name typed into the new one before the server named it follows it to its real id.
    await user.type(screen.getAllByLabelText('Name')[1] as HTMLElement, 'Otto{Enter}');
    await waitFor(() => expect(draft.draft.assistants.map((one) => one.name?.value)).toEqual(['Nova', 'Otto']), {
      timeout: 8000,
    });
    expect(seen.filter((call) => call.name === 'setup.chat.edit').map((call) => call.body)).toEqual([
      { chat_id: base.chat_id, what: 'assistant', id: 'a1', name: 'Nova' },
      { chat_id: base.chat_id, what: 'assistant' },
      { chat_id: base.chat_id, what: 'assistant', id: 'a11', name: 'Otto' },
    ]);
    // The new card was never drawn again from scratch: the box typed into is still on the page.
    expect((screen.getAllByLabelText('Name')[1] as HTMLInputElement).value).toBe('Otto');
  }, 15000);

  it('a change that could not be saved goes back, with a message', async () => {
    const user = userEvent.setup();
    const { state, seen } = slowServer(four, 50);
    const nova = await screen.findByRole('checkbox', { name: 'Nova' }, { timeout: 3000 });
    // The refusal waits until the tick has been seen on the page, so the check cannot lose a race with the answer.
    let release = () => {};
    state.hold = new Promise<void>((done) => {
      release = done;
    });
    state.refuse = true;
    await user.click(nova);
    expect((nova as HTMLInputElement).checked).toBe(true);
    await waitFor(() => expect(seen.some((call) => call.name === 'setup.chat.edit')).toBe(true));
    expect((screen.getByRole('checkbox', { name: 'Nova' }) as HTMLInputElement).checked).toBe(true);
    release();
    expect(await screen.findByText('Not saved: That assistant is not in the draft.')).toBeTruthy();
    expect((screen.getByRole('checkbox', { name: 'Nova' }) as HTMLInputElement).checked).toBe(false);
  });
});
