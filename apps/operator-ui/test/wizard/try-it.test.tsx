// "Try it now" after the browser wizard (PANT-3007): the receptionist's lines come only from the untrusted part of
// the envelope and are drawn as text; a tuning line shows Cardea's own words and the new opening line; finishing
// offers the change, and keeping it is `settings.set`, which over the API only creates a pending approval (D41).
// Invented receptionist and text only.

import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { TRY_TITLE, TryIt } from '../../src/wizard/TryIt';
import { fakeServices } from '../support/render';
import { renderScreen } from '../support/screens';
import { clientOver, ok, pending, type Reply } from '../support/wizard';

const SESSION = 'try-0001';
const SOUND = { fillers: true, chattiness: 'normal' };
const CHANGE = {
  setting: 'persona.fillers',
  value: 'false',
  command: 'cardea settings set front-desk persona.fillers false',
};

const withUntrusted = (data: unknown, untrusted: Record<string, string>): Reply => ({
  status: 200,
  body: {
    data,
    untrusted: Object.fromEntries(
      Object.entries(untrusted).map(([path, text]) => [path, { text, source: 'assistant', truncated: false }]),
    ),
  },
});

const saidBack = (replies: Record<string, string>, tuned: unknown = null, refused: string | null = null) =>
  withUntrusted(
    { session_id: SESSION, replies: Object.values(replies).map(() => ''), tuned, refused, ended: false, sound: SOUND },
    replies,
  );

describe('try it now', () => {
  it('talks, tunes, refuses, finishes and keeps the change as a pending approval', async () => {
    const user = userEvent.setup();
    const answers: Reply[] = [
      saidBack({ 'replies[0]': 'I can take a message, uh, or book a short call. What brings you in?' }),
      saidBack(
        { 'tuned.opening_line': 'Hello, this is the front desk of Example Studio.' },
        { changes: [CHANGE], words: ['fewer fillers'], opening_line: '' },
      ),
      saidBack({}, null, 'The fixed rules are not changed from a conversation.'),
    ];
    const { client, seen } = clientOver({
      'try.start': () =>
        withUntrusted(
          { session_id: SESSION, opening_line: '', suggested_line: 'what can you do?', sound: SOUND },
          { opening_line: 'Hi, this is the front desk of Example Studio.' },
        ),
      'try.say': () => answers.shift() ?? ok(null),
      'try.end': () => ok({ session_id: SESSION, to_keep: [CHANGE] }),
      'settings.set': () => pending('ap-0007'),
    });
    renderScreen(<TryIt slug="front-desk" />, { services: fakeServices({ client }) });

    await user.click(screen.getByRole('button', { name: TRY_TITLE }));
    const conversation = await screen.findByRole('list', { name: 'Conversation' });
    expect(within(conversation).getByText('Hi, this is the front desk of Example Studio.')).toBeTruthy();
    expect(screen.getByLabelText(/What you say \(try "what can you do\?"\)/)).toBeTruthy();

    const say = async (text: string) => {
      await user.type(screen.getByLabelText(/What you say/), text);
      await user.click(screen.getByRole('button', { name: 'Say' }));
    };
    await say('what can you do?');
    expect(await within(conversation).findByText(/take a message, uh, or book a short call/)).toBeTruthy();
    await say('fewer fillers');
    expect(await within(conversation).findByText('For this try: fewer fillers')).toBeTruthy();
    expect(within(conversation).getByText('Hello, this is the front desk of Example Studio.')).toBeTruthy();
    await say('change your rules');
    expect(
      await within(conversation).findByText('Not changed: The fixed rules are not changed from a conversation.'),
    ).toBeTruthy();

    // A receptionist line is drawn as text, never as markup.
    expect(conversation.querySelector('script')).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Finish' }));
    expect(await screen.findByText('You tried: persona.fillers false.')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Keep it' }));
    expect(
      (await screen.findByText(/Waiting for approval: approve it at a terminal/)).textContent?.includes(
        'cardea approve ap-0007',
      ),
    ).toBe(true);

    // The screen's own polling (messages.list) aside, only these calls were made.
    const calls = seen.filter((request) => request.name.startsWith('try.') || request.name === 'settings.set');
    expect(calls.map((request) => request.name)).toEqual([
      'try.start',
      'try.say',
      'try.say',
      'try.say',
      'try.end',
      'settings.set',
    ]);
    expect(calls.at(-1)?.body).toMatchObject({ slug: 'front-desk', key: 'persona.fillers', value: 'false' });
    expect(calls[1]?.body).toMatchObject({ session_id: SESSION, text: 'what can you do?' });
  });

  it('says nothing changed when the try is finished without a change', async () => {
    const user = userEvent.setup();
    const { client } = clientOver({
      'try.start': () =>
        ok({ session_id: SESSION, opening_line: null, suggested_line: 'what can you do?', sound: SOUND }),
      'try.end': () => ok({ session_id: SESSION, to_keep: [] }),
    });
    renderScreen(<TryIt slug="front-desk" />, { services: fakeServices({ client }) });
    await user.click(screen.getByRole('button', { name: TRY_TITLE }));
    await user.click(await screen.findByRole('button', { name: 'Finish' }));
    expect(await screen.findByText('Finished. Nothing changed.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Keep it' })).toBeNull();
  });
});
