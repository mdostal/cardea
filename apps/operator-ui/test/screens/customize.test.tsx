// PANT-3532: the Customize page with a fake client. The voices shown are the ones the build's adapters gave, a
// provider's own words are text, saving sends every stored field in one question, and "Customize it" on Home is
// optional. The browser test (e2e/customize.e2e.ts) drives the whole page against the real service.
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, it } from 'vitest';
import type { OperationOutput, RolePairing } from '../../src/api/operations';
import { CustomizeIt } from '../../src/customize/CustomizeIt';
import { costLine, filterWords, fittingVoice, matches, slugOf } from '../../src/customize/draft';
import { createFakeClient, type Handlers } from '../support/fake-client';
import { fakeServices, renderApp } from '../support/render';
import { renderScreen } from '../support/screens';

const operator = (text: string) => ({ text, source: 'operator' as const, truncated: false });
const outside = (text: string) => ({ text, source: 'party' as const, truncated: false });
const role = {
  role: 'studio',
  audience: 'outside',
  default_assistant: 'ada',
  allowed: ['cy'],
  derived: false,
  pick: 'one',
  mix: null,
} as unknown as RolePairing;

const provider = (id: string, title: string, over: object = {}) => ({
  id,
  title,
  summary: '',
  ready: true,
  needs: [],
  lists_voices: true,
  models: ['usual-1'],
  takes_style: true,
  usd_per_minute: 0.03,
  ...over,
});

function handlers(): Handlers {
  return {
    'assistants.list': () => ({
      kind: 'done',
      data: {
        assistants: [
          {
            slug: 'ada',
            bio: null,
            character: 'lib-ada',
            voice: { model: null, instructions: null },
            derived: false,
            roles: [{ role: 'studio', audience: 'outside', default: true }],
          },
        ],
      } as unknown as OperationOutput<'assistants.list'>,
      untrusted: {
        'assistants[0].name': operator('Ada'),
        'assistants[0].meeting_name': operator('Ada from Example Desk'),
        'assistants[0].tone': operator('Warm.'),
      },
    }),
    'roles.show': () => ({ roles: [role] }),
    'voices.providers': () => ({
      receptionist: 'studio',
      providers: [provider('tts.first', 'First speech'), provider('tts.second', 'Second speech')],
    }),
    'character.voices': ({ provider: asked }) =>
      asked === 'tts.second'
        ? {
            kind: 'done',
            data: {
              voices: [{ name: 'x9-opaque', note: null, current: false }],
            } as unknown as OperationOutput<'character.voices'>,
            untrusted: {
              'voices[0].label': outside('Marlow <b>two</b>'),
              'voices[0].description': outside('A calm reader'),
            },
          }
        : ({
            voices: Array.from({ length: 20 }, (_, i) => ({
              name: `Voice${i}`,
              note: i === 17 ? 'Soft' : i % 2 ? 'Warm' : 'Bright',
              current: false,
            })),
          } as unknown as OperationOutput<'character.voices'>),
    'assistants.starters': () => ({
      kind: 'done',
      data: {
        starters: [{ id: 'dry-wit', voice_words: ['calm'] }],
        skipped: [],
      } as unknown as OperationOutput<'assistants.starters'>,
      untrusted: Object.fromEntries(
        Object.entries({
          title: 'Dry wit',
          name: 'Felix',
          suits: 'Workshops',
          tone: 'Dry.',
          bio: 'Keeps a straight face.',
          line: 'You have reached the one who picks up.',
        }).map(([key, text]) => [`starters[0].${key}`, operator(text)]),
      ),
    }),
    'character.list': () => ({ characters: [] }) as unknown as OperationOutput<'character.list'>,
    'assistants.set': () => ({
      kind: 'pending_approval',
      approval: { id: 'ap_custom', summary: 'Store assistant ada', expires_at: '2026-12-26T10:00:00.000Z' },
      untrusted: {},
    }),
  };
}

beforeEach(() => window.localStorage.clear());

it("shows the adapters' voices, a provider's words as text, and saves every stored field in one question", async () => {
  const { client, calls } = createFakeClient(handlers());
  renderApp({ path: '/roles/ada/customize', services: fakeServices({ client }) });
  const list = await screen.findByRole('list', { name: 'Voices of First speech' });
  // A long list starts short, and a search looks through all of it.
  expect(within(list).getAllByRole('listitem')).toHaveLength(12);
  fireEvent.change(screen.getByLabelText('Find a voice'), { target: { value: 'calm' } });
  expect(
    within(list)
      .getAllByRole('listitem')
      .map((one) => one.textContent),
  ).toEqual(['Voice17Soft']);

  fireEvent.click(screen.getByRole('radio', { name: /Second speech/ }));
  // Looking at another provider changes nothing yet.
  expect(screen.getByRole('button', { name: 'Save' }).hasAttribute('disabled')).toBe(true);
  fireEvent.click(await screen.findByRole('radio', { name: /Marlow <b>two<\/b>/ }));
  fireEvent.click(await screen.findByRole('button', { name: 'Use Dry wit' }));
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(calls.filter((one) => one.name === 'assistants.set')).toHaveLength(1));
  expect(calls.find((one) => one.name === 'assistants.set')?.input).toMatchObject({
    assistant: 'ada',
    name: 'Ada',
    meeting_name: 'Ada from Example Desk',
    character: 'lib-ada',
    tone: 'Dry.',
    bio: 'Keeps a straight face.',
    voice_provider: 'tts.second',
    voice: 'x9-opaque',
  });
  expect(await screen.findByRole('button', { name: 'Approve: Ada' })).toBeTruthy();
  // A change after asking takes the question away: what is approved is what was on the page.
  fireEvent.change(screen.getByLabelText('Name callers hear'), { target: { value: 'Ada B' } });
  expect(screen.queryByRole('button', { name: 'Approve: Ada' })).toBeNull();
});

it('shows how the receptionist thinks beside the voice and the persona (PANT-3537)', async () => {
  const model = { adapter: 'llm.google', company: 'Google' };
  const { client } = createFakeClient({
    ...handlers(),
    'settings.thinking': () =>
      ({
        receptionist: 'studio',
        mode: 'default',
        now: 'layered',
        front: { ...model, model: 'quick-1' },
        deep: { ...model, model: 'deep-1' },
        problem: null,
        quick_cost: 1.2,
        layered_cost: 7.4,
        choices: [{ ...model, model: 'deep-1', usual: true, ready: true, cost: 7.4 }],
        prices_as_of: '2026-12-25',
        next: '',
        talks: [],
      }) as unknown as OperationOutput<'settings.thinking'>,
  });
  renderApp({ path: '/roles/ada/customize', services: fakeServices({ client }) });
  const part = await screen.findByRole('region', { name: 'How it thinks' });
  expect(part.textContent).toContain('quick-1 talks, deep-1 thinks behind it.');
});

const settings = (value = 'default') =>
  ({
    receptionist: 'studio',
    settings: [{ setting: 'calls.opening_line', value }],
  }) as unknown as OperationOutput<'settings.show'>;
const saveBox = () => document.querySelector('.custom-save') as HTMLElement;
const show = (width: number, more: Handlers = {}) => {
  const { client, calls } = createFakeClient({
    ...handlers(),
    'settings.show': () => settings(),
    'receptionist.list': () => ({
      kind: 'done',
      data: { receptionists: [{ slug: 'studio' }] } as never,
      untrusted: { 'receptionists[0].brand': operator('Example Studio') },
    }),
    ...more,
  });
  renderApp({ path: '/roles/ada/customize', width, services: fakeServices({ client }) });
  return calls;
};

it('never says all is saved while a part holds something that is not, and names it with a link', async () => {
  show(1280);
  const own = await screen.findAllByRole('radio', { name: 'My own words' });
  expect(saveBox().textContent).toContain('Everything is saved.');
  fireEvent.click(own[0] as HTMLElement);
  await waitFor(() => expect(saveBox().textContent).toContain('Not saved: first words. Its button is in that part.'));
  expect(within(saveBox()).getByRole('link', { name: 'first words' }).getAttribute('href')).toBe('#words');
  fireEvent.change(screen.getByLabelText('Name callers hear'), { target: { value: 'Bo' } });
  expect(saveBox().textContent).toContain('Not saved: manner, first words.');
  expect(saveBox().getAttribute('data-dirty')).toBe('yes');
  // Back to the line that is stored: nothing of it is open any more.
  fireEvent.click(screen.getByRole('radio', { name: /^Hello, this is Bo .* Who am I speaking with/ }));
  await waitFor(() => expect(saveBox().textContent).toContain('Not saved: manner.'));
});

it('names an unsaved way of thinking until it is put back', async () => {
  const model = { adapter: 'llm.google', company: 'Google' };
  show(1280, {
    'settings.thinking': () =>
      ({
        receptionist: 'studio',
        mode: 'default',
        now: 'layered',
        front: { ...model, model: 'quick-1' },
        deep: { ...model, model: 'deep-1' },
        problem: null,
        quick_cost: 1.2,
        layered_cost: 7.4,
        choices: [{ ...model, model: 'deep-1', usual: true, ready: true, cost: 7.4 }],
        prices_as_of: '2026-12-25',
        next: '',
        talks: [],
      }) as unknown as OperationOutput<'settings.thinking'>,
  });
  fireEvent.click(await screen.findByRole('radio', { name: /Quick only/ }));
  await waitFor(() => expect(saveBox().textContent).toContain('Not saved: how it thinks.'));
  expect(screen.getByRole('link', { name: 'How it thinks' }).getAttribute('href')).toBe('#thinking');
  fireEvent.click(screen.getByRole('radio', { name: /deep thinker/ }));
  await waitFor(() => expect(saveBox().textContent).toContain('Everything is saved.'));
});

it('folds each part under its choice on a small screen, opened from the links, with the talk first', async () => {
  show(390);
  await screen.findByRole('list', { name: 'Voices of First speech' });
  const part = (id: string) => document.getElementById(id) as HTMLDetailsElement;
  expect([...document.querySelectorAll<HTMLDetailsElement>('.custom-fold')].map((one) => one.open)).not.toContain(true);
  expect(part('voice').querySelector('summary')?.textContent).toBe('Voice: its usual voice');
  expect(part('persona').querySelector('summary')?.textContent).toBe('Manner: your own words');
  expect(part('who').querySelector('summary')?.textContent).toBe('Who answers: Ada');
  await waitFor(() =>
    expect(part('words').querySelector('summary')?.textContent).toContain('First words: Hello, this'),
  );
  const follows = (a: Element, b: Element) => a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING;
  expect(follows(document.getElementById('try') as Element, part('voice'))).toBeTruthy();
  expect(follows(part('who'), saveBox())).toBeTruthy();
  fireEvent.click(screen.getByRole('link', { name: 'Voice' }));
  expect(part('voice').open).toBe(true);
  expect(part('persona').open).toBe(false);
  expect(screen.getByText('Find a voice').className).toBe('');
});

it('keeps every part open on a wide screen', async () => {
  show(1280);
  await screen.findByRole('list', { name: 'Voices of First speech' });
  expect([...document.querySelectorAll<HTMLDetailsElement>('.custom-fold')].map((one) => one.open)).not.toContain(
    false,
  );
});

it('shows three personas with the chosen one among them, then all', async () => {
  const words = (i: number) => ({ title: `Persona ${i}`, tone: `Tone ${i}`, bio: `Bio ${i}`, line: 'Hi.', suits: '' });
  const stored = handlers()['assistants.list'] as unknown as () => { untrusted: object };
  show(1280, {
    'assistants.list': (() => {
      const answer = stored();
      return {
        ...answer,
        untrusted: {
          ...answer.untrusted,
          'assistants[0].tone': operator('Tone 7'),
          'assistants[0].bio': operator('Bio 7'),
        },
      };
    }) as unknown as Handlers['assistants.list'],
    'assistants.starters': () => ({
      kind: 'done',
      data: {
        starters: Array.from({ length: 10 }, (_, i) => ({ id: `p${i}`, voice_words: [] })),
        skipped: [],
      } as unknown as OperationOutput<'assistants.starters'>,
      untrusted: Object.fromEntries(
        Array.from({ length: 10 }, (_, i) =>
          Object.entries(words(i)).map(([key, text]) => [`starters[${i}].${key}`, operator(text)] as const),
        ).flat(),
      ),
    }),
  });
  const shown = () =>
    screen
      .getAllByRole('button', { name: /^Use Persona/ })
      .map((one) => one.ariaLabel ?? one.getAttribute('aria-label'));
  const all = await screen.findByRole('button', { name: 'Show all 10 manners' });
  expect(shown()).toEqual(['Use Persona 0', 'Use Persona 1', 'Use Persona 7']);
  fireEvent.click(all);
  expect(shown()).toHaveLength(10);
});

// PANT-3614: who does a role is set on the Assistants page only; Customize says it in one line and leads there.
const setsNothing = (part: HTMLElement) => {
  expect(within(part).queryAllByRole('checkbox')).toEqual([]);
  expect(within(part).queryAllByRole('radio')).toEqual([]);
  expect(
    within(part)
      .getAllByRole('button')
      .map((one) => one.textContent),
  ).toEqual(['Make a copy with another voice']);
};

it('says who answers in one line with a link to the Assistants page and sets nothing there', async () => {
  show(1280);
  const part = await screen.findByRole('region', { name: 'Who answers' });
  const line = part.querySelector('[data-who-line]') as HTMLElement;
  await waitFor(() => expect(line.textContent).toBe('For studio, Ada answers. Change who answers under Assistants'));
  expect(within(line).getByRole('link').getAttribute('href')).toBe('/roles?role=studio');
  setsNothing(part);
});

it('says the weekly turns in the same one line and still sets nothing, also with several assistants', async () => {
  show(1280, {
    'roles.show': () => ({
      roles: [{ ...role, pick: 'mix', mix: { weights: { ada: 1, cy: 1 }, keep_per_contact: false, turn: 'week' } }],
    }),
  });
  const part = await screen.findByRole('region', { name: 'Who answers' });
  await waitFor(() =>
    expect(part.querySelector('[data-who-line]')?.textContent).toBe(
      'For studio, Ada and cy take turns, a week each. Change who answers under Assistants',
    ),
  );
  expect(document.querySelector('#who summary')?.textContent).toBe('Who answers: Ada and cy, a week each');
  setsNothing(part);
});

it('"Customize it" opens on the spot to its three parts and is marked optional', () => {
  renderScreen(<CustomizeIt slug="studio" />);
  expect(screen.queryByRole('link')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Customize' }));
  expect(screen.getAllByRole('link').map((one) => one.querySelector('strong')?.textContent)).toEqual([
    'Voice',
    'Manner',
    'Face',
  ]);
  expect(document.querySelector('[data-optional="yes"]')?.textContent).toContain('Optional');
});

it('finds voices by everyday words, offers useful filter words and says the cost only when there is one', () => {
  const voices = ['Warm', 'Warm', 'Youthful', 'Soft', 'Bright', 'Firm and clear'].map((note, i) => ({
    name: `v${i}`,
    note,
  }));
  expect(voices.filter((one) => matches(one, 'young')).map((one) => one.name)).toEqual(['v2']);
  expect(voices.filter((one) => matches(one, 'calm')).map((one) => one.name)).toEqual(['v3']);
  expect(filterWords(voices)[0]).toBe('warm');
  expect(filterWords(voices)).not.toContain('and');
  expect(fittingVoice(voices, ['velvety', 'bright'])?.name).toBe('v4');
  expect(costLine(provider('a', 'A', { usd_per_minute: 0 }) as never, 'Hi')).toBeUndefined();
  expect(costLine(provider('a', 'A') as never, 'Hi')).toMatch(/less than 1 cent/);
  expect(costLine(provider('a', 'A', { usd_per_minute: null }) as never, 'Hi')).toMatch(/billed to your own A account/);
  expect(slugOf('Zoë Ann', ['zoe-ann'])).toBe('zoe-ann-2');
});
