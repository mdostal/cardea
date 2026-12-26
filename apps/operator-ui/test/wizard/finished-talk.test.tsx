// PANT-3411, PANT-3518: on the finished page each assistant made is somebody to call, by name, once the model key is
// given; until then the one large button says the key comes first. Typing is a small link on each card. Invented
// receptionist, assistant and text only.
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it } from 'vitest';
import { UNTRUSTED_LABELS } from '../../src/components/UntrustedText';
import { TALK_BY_TYPING } from '../../src/screens/Talk';
import { SAVE_KEY } from '../../src/setup/ModelKeyForm';
import { Finished, TALK_NEEDS_KEY } from '../../src/wizard/Finished';
import { TRY_TITLE, TryIt } from '../../src/wizard/TryIt';
import { fakeServices, renderWithServices } from '../support/render';
import { renderScreen } from '../support/screens';
import { clientOver, ok, type Reply } from '../support/wizard';

const SESSION = 'try-0002';
const SOUND = { fillers: true, chattiness: 'normal' };

const withUntrusted = (data: unknown, untrusted: Record<string, string>): Reply => ({
  status: 200,
  body: {
    data,
    untrusted: Object.fromEntries(
      Object.entries(untrusted).map(([path, text]) => [path, { text, source: 'assistant', truncated: false }]),
    ),
  },
});

const callClient = () =>
  clientOver({
    'talk.voice': () => ok({ configured: true }),
    'knowledge.list': () => ok({ entries: [{ id: 'k1', public: true }] }),
  });

it('offers the call only once the model key is given', async () => {
  const user = userEvent.setup();
  const keys = [{ adapter: 'llm.example', command: 'cardea settings wizard studio llm' }];
  renderWithServices(<Finished slug="studio" browserVoice={false} next={null} keys={keys} assistant="Ada" />);
  // Disabled at once, before the provider list has even come back, and still after it names the model's key.
  const waiting = screen.getByRole('button', { name: TALK_NEEDS_KEY }) as HTMLButtonElement;
  expect(waiting.disabled).toBe(true);
  expect(screen.queryByRole('article', { name: 'Ada' })).toBeNull();

  await user.type(await screen.findByLabelText('Example API key'), 'invented-key');
  await user.click(screen.getByRole('button', { name: SAVE_KEY }));
  expect(await screen.findByRole('article', { name: 'Ada' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: TALK_NEEDS_KEY })).toBeNull();
});

it('shows the call once the provider list shows no model key is missing', async () => {
  const keys = [{ adapter: 'numbers.example', command: 'cardea settings wizard studio numbers' }];
  renderWithServices(<Finished slug="studio" browserVoice={false} next={null} keys={keys} assistant="Ada" />);
  expect(await screen.findByRole('article', { name: 'Ada' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: TALK_NEEDS_KEY })).toBeNull();
});

it('makes every assistant made a card to call by name, typing a small link', async () => {
  const made = [
    { slug: 'studio', role: 'Front desk', assistants: ['Nora'], key_commands: [] },
    { slug: 'studio-sales', role: 'Sales', assistants: ['Ivo'], key_commands: [] },
  ];
  const { client, seen } = callClient();
  renderWithServices(<Finished slug="studio" browserVoice={false} next={null} made={made} />, fakeServices({ client }));
  const cards = screen.getByRole('region', { name: 'Call your assistants' });
  const nora = within(cards).getByRole('article', { name: 'Nora' });
  expect(within(nora).getByText('Front desk')).toBeTruthy();
  expect((await within(nora).findByRole('button', { name: 'Call Nora' })).className).toContain('btn-call');
  expect(within(nora).getByRole('button', { name: TALK_BY_TYPING }).className).toContain('btn-quiet');
  expect(within(cards).getByRole('article', { name: 'Ivo' })).toBeTruthy();
  // No radio list to pick from: each one is called from its own card.
  expect(screen.queryByRole('group', { name: 'Who do you want to talk to?' })).toBeNull();
  await waitFor(() =>
    expect(seen.filter((one) => one.name === 'talk.voice').map((one) => one.body)).toEqual(
      expect.arrayContaining([{ slug: 'studio' }, { slug: 'studio-sales' }]),
    ),
  );
});

it('keeps the generic reply label where no name is given', async () => {
  const user = userEvent.setup();
  const { client } = clientOver({
    'try.start': () =>
      withUntrusted(
        { session_id: SESSION, opening_line: '', suggested_line: 'what can you do?', sound: SOUND },
        { opening_line: 'Hello, this is Example Studio.' },
      ),
  });
  renderScreen(<TryIt slug="front-desk" />, { services: fakeServices({ client }) });
  await user.click(screen.getByRole('button', { name: TRY_TITLE }));
  const conversation = await screen.findByRole('list', { name: 'Conversation' });
  expect(await within(conversation).findByText(UNTRUSTED_LABELS.assistant)).toBeTruthy();
});

it('does not wait on a key where none can be given, as in the demo', async () => {
  const keys = [{ adapter: 'llm.example', command: 'cardea settings wizard studio llm' }];
  const refuse = () => Promise.reject(new Error('The demo takes no approvals and no keys.'));
  renderWithServices(
    <Finished slug="studio" browserVoice={false} next={null} keys={keys} assistant="Ada" />,
    fakeServices({ person: { providers: refuse } }),
  );
  expect(await screen.findByRole('article', { name: 'Ada' })).toBeTruthy();
});
