// PANT-3411: on the finished page the test talk waits for the model key, and each reply is labelled with the
// assistant's name instead of "Receptionist reply, untrusted data". The reply is still drawn as text, and other
// screens keep the generic label. Invented receptionist, assistant and text only.
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it } from 'vitest';
import { UNTRUSTED_LABELS } from '../../src/components/UntrustedText';
import { SAVE_KEY } from '../../src/setup/ModelKeyForm';
import { Finished, TALK_LABEL, TALK_NEEDS_KEY } from '../../src/wizard/Finished';
import { TRY_TITLE, TryIt } from '../../src/wizard/TryIt';
import { fakeServices, renderWithServices } from '../support/render';
import { renderScreen } from '../support/screens';
import { clientOver, type Reply } from '../support/wizard';

const SESSION = 'try-0002';
const SOUND = { fillers: true, chattiness: 'normal' };
const MARKUP = '<img src=x onerror=alert(1)><b>Hello</b>, this is Nora at Example Studio.';

const withUntrusted = (data: unknown, untrusted: Record<string, string>): Reply => ({
  status: 200,
  body: {
    data,
    untrusted: Object.fromEntries(
      Object.entries(untrusted).map(([path, text]) => [path, { text, source: 'assistant', truncated: false }]),
    ),
  },
});

const talkClient = () =>
  clientOver({
    'try.start': () =>
      withUntrusted(
        { session_id: SESSION, opening_line: '', suggested_line: 'what can you do?', sound: SOUND },
        { opening_line: MARKUP },
      ),
  }).client;

it('offers the test talk only once the model key is given', async () => {
  const user = userEvent.setup();
  const keys = [{ adapter: 'llm.example', command: 'cardea settings wizard studio llm' }];
  renderWithServices(<Finished slug="studio" browserVoice={false} next={null} keys={keys} />);
  // Disabled at once, before the provider list has even come back, and still after it names the model's key.
  const talk = screen.getByRole('button', { name: TALK_LABEL }) as HTMLButtonElement;
  expect(talk.disabled).toBe(true);
  expect(screen.getByText(TALK_NEEDS_KEY)).toBeTruthy();

  await user.type(await screen.findByLabelText('Example API key'), 'invented-key');
  await user.click(screen.getByRole('button', { name: SAVE_KEY }));
  await waitFor(() =>
    expect((screen.getByRole('button', { name: TALK_LABEL }) as HTMLButtonElement).disabled).toBe(false),
  );
  expect(screen.queryByText(TALK_NEEDS_KEY)).toBeNull();
});

it('is enabled once the provider list shows no model key is missing', async () => {
  const keys = [{ adapter: 'numbers.example', command: 'cardea settings wizard studio numbers' }];
  renderWithServices(<Finished slug="studio" browserVoice={false} next={null} keys={keys} />);
  await waitFor(() =>
    expect((screen.getByRole('button', { name: TALK_LABEL }) as HTMLButtonElement).disabled).toBe(false),
  );
  expect(screen.queryByText(TALK_NEEDS_KEY)).toBeNull();
});

it("labels each reply with the assistant's name on the finished page, still as text", async () => {
  const user = userEvent.setup();
  const made = [{ slug: 'studio', role: 'Front desk', assistants: ['Nora'], key_commands: [] }];
  renderWithServices(
    <Finished slug="studio" browserVoice={false} next={null} made={made} />,
    fakeServices({ client: talkClient() }),
  );
  await user.click(screen.getByRole('button', { name: TALK_LABEL }));
  const conversation = await screen.findByRole('list', { name: 'Conversation' });
  const reply = await within(conversation).findByText(MARKUP, { exact: false });
  expect(reply.querySelector('.tag')?.textContent).toBe('Nora');
  expect(conversation.textContent).not.toContain(UNTRUSTED_LABELS.assistant);
  // Drawn as text: the markup shows as typed and makes no element.
  expect(conversation.querySelector('img')).toBeNull();
  expect(conversation.querySelector('b')).toBeNull();
  expect(reply.closest('[data-source="assistant"]')).toBeTruthy();
});

it('takes the name from the answers for a plain setup', async () => {
  const user = userEvent.setup();
  renderWithServices(
    <Finished slug="studio" browserVoice={false} next={null} assistant="Ada" />,
    fakeServices({ client: talkClient() }),
  );
  await user.click(screen.getByRole('button', { name: TALK_LABEL }));
  const conversation = await screen.findByRole('list', { name: 'Conversation' });
  expect((await within(conversation).findByText('Ada')).className).toBe('tag');
});

it('keeps the generic reply label where no name is given', async () => {
  const user = userEvent.setup();
  renderScreen(<TryIt slug="front-desk" />, { services: fakeServices({ client: talkClient() }) });
  await user.click(screen.getByRole('button', { name: TRY_TITLE }));
  const conversation = await screen.findByRole('list', { name: 'Conversation' });
  expect(await within(conversation).findByText(UNTRUSTED_LABELS.assistant)).toBeTruthy();
});

it('does not wait on a key where none can be given, as in the demo', async () => {
  const keys = [{ adapter: 'llm.example', command: 'cardea settings wizard studio llm' }];
  const refuse = () => Promise.reject(new Error('The demo takes no approvals and no keys.'));
  renderWithServices(
    <Finished slug="studio" browserVoice={false} next={null} keys={keys} />,
    fakeServices({ person: { providers: refuse } }),
  );
  await waitFor(() =>
    expect((screen.getByRole('button', { name: TALK_LABEL }) as HTMLButtonElement).disabled).toBe(false),
  );
});
