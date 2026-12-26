// The offline demo's call card (PANT-3518): voice needs Cardea installed, so the card says voice is off and the
// small typing link runs a scripted talk through the same transcript, each reply under the assistant's name.
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it } from 'vitest';
import { createMemorySession } from '../../src/api/session';
import { createDemoClient, createDemoPerson } from '../../src/demo/client';
import { TALK_BY_TYPING, VOICE_OFF } from '../../src/screens/Talk';
import { CallCard } from '../../src/talk/CallCard';
import { knowsNothingLine } from '../../src/talk/knows';
<<<<<<< HEAD
import { createFakeOpenStream } from '../support/fake-stream';
=======
import { fakeServices } from '../support/render';
>>>>>>> origin/pant-3518-voice-first-setup
import { renderScreen } from '../support/screens';

it('talks by typing on a call card in the demo, the replies under the name', async () => {
  const user = userEvent.setup();
  const client = createDemoClient();
  renderScreen(<CallCard slug="front-desk" name="Nora" />, {
    services: {
      ...fakeServices(),
      session: createMemorySession('demo'),
      client,
      person: createDemoPerson(),
      openStream: (options) => client.stream(options),
      stream: createFakeOpenStream(),
    },
  });
  const card = screen.getByRole('article', { name: 'Nora' });
  expect(((await within(card).findByRole('button', { name: VOICE_OFF })) as HTMLButtonElement).disabled).toBe(true);
  expect(within(card).queryByText(knowsNothingLine('Nora'))).toBeNull();

  await user.click(within(card).getByRole('button', { name: TALK_BY_TYPING }));
  const transcript = await within(card).findByLabelText('Transcript');
  expect(await within(transcript).findByText('Hello, Example Studio, how can I help?')).toBeTruthy();
  expect(within(transcript).getByText('Nora')).toBeTruthy();

  await user.type(within(card).getByLabelText('What you say'), 'Thanks, bye');
  await user.click(within(card).getByRole('button', { name: 'Say' }));
  expect(await within(transcript).findByText('Thank you for calling. Goodbye!')).toBeTruthy();
  expect(within(transcript).getByText('Thanks, bye')).toBeTruthy();
});
