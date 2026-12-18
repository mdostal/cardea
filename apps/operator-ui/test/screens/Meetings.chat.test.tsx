// PANT-2758: importing a saved meeting chat from the Meetings screen, and reading it under a meeting's
// details. What people wrote in the chat is shown as marked text only: never markup, never a link.
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { actions, HOSTILE, meeting, meetingsServer } from '../support/meetings';
import { card, pressed, renderMeetings, rowsOf } from '../support/meetings-screen';
import { SLUG } from '../support/screens';

const CHAT = 'Ada Example\n6:01 PM\nHello, ada@example.com\nBo Example\n6:02 PM\nHi!';
const form = () => screen.getByRole('form', { name: 'Import a meeting chat' });
const inForm = () => within(form());

function expectInert(root: HTMLElement) {
  expect(root.querySelector('img, script, a[href*="evil"]')).toBeNull();
  for (const shown of root.querySelectorAll('.untrusted')) expect(shown.querySelector('.tag')).not.toBeNull();
}

async function fillNew(title = 'Founders speed networking', day = '2026-12-10') {
  fireEvent.change(inForm().getByLabelText('The chat'), { target: { value: CHAT } });
  await userEvent.type(inForm().getByLabelText('Title of the new meeting'), title);
  fireEvent.change(inForm().getByLabelText('Its day'), { target: { value: day } });
}

describe('importing a meeting chat (PANT-2758)', () => {
  it('reads it first, then imports it into a new meeting after asking', async () => {
    const server = meetingsServer();
    await renderMeetings(server);
    await fillNew();
    fireEvent.change(inForm().getByLabelText('Its start (optional; the first message otherwise)'), {
      target: { value: '18:00' },
    });
    fireEvent.change(inForm().getByLabelText('From'), { target: { value: 'meet' } });

    await userEvent.click(inForm().getByRole('button', { name: 'Read it' }));
    expect(
      await inForm().findByText(/3 messages from 2 people, copied from the chat panel: 2 would be stored/),
    ).toBeTruthy();
    // The preview is outside text, shown as text.
    expect(form().textContent).toContain(HOSTILE.title);
    expectInert(form());
    expect(actions(server)).toEqual([
      {
        name: 'meetings.chat.import',
        input: {
          slug: SLUG,
          chat: { name: 'pasted.txt', text: CHAT },
          format: 'meet',
          time_zone: expect.any(String),
          title: 'Founders speed networking',
          date: '2026-12-10T18:00',
          dry_run: true,
        },
      },
    ]);
    expect(rowsOf('Past and not joined')).toEqual([]);

    await userEvent.click(inForm().getByRole('button', { name: 'Import' }));
    const sheet = await screen.findByRole('alertdialog', { name: 'Import this chat?' });
    const confirm = sheet.querySelector('.dialog-text')?.textContent ?? '';
    expect(confirm).toBe(`Import the meeting chat in pasted.txt into ${SLUG}, as a new meeting.`);
    await userEvent.click(within(sheet).getByRole('button', { name: 'Import' }));

    await waitFor(() => expect(rowsOf('Past and not joined')).toEqual(['m-chat']));
    expect(actions(server).at(-1)).toMatchObject({ name: 'meetings.chat.import', input: { dry_run: false, confirm } });
    expect(inForm().getByLabelText<HTMLTextAreaElement>('The chat').value).toBe('');
    expect(within(card('m-chat')).getByText('Over: its chat was imported')).toBeTruthy();
    expect(within(card('m-chat')).getByText(/You made it for a chat you imported/)).toBeTruthy();

    // Its details show the chat, message by message, as marked text.
    await userEvent.click(pressed('m-chat', 'Details'));
    const chat = await within(card('m-chat')).findByRole('region', { name: 'Meeting chat' });
    expect(within(chat).getByText(/Chat, 2 messages/)).toBeTruthy();
    expect(chat.querySelectorAll('li')).toHaveLength(2);
    expect(chat.textContent).toContain(HOSTILE.organiser);
    expect(chat.textContent).toContain('https://ada.example.org');
    expectInert(chat);
  });

  it('adds to a meeting on the screen, and refuses what is missing before asking', async () => {
    const server = meetingsServer([meeting('m-1', -60, { state: 'ended', reason: 'outcome' })]);
    await renderMeetings(server);

    await userEvent.click(inForm().getByRole('button', { name: 'Import' }));
    expect(await inForm().findByText('Paste the chat, or choose the file it was saved in.')).toBeTruthy();
    fireEvent.change(inForm().getByLabelText('The chat'), { target: { value: CHAT } });
    await userEvent.click(inForm().getByRole('button', { name: 'Import' }));
    expect(await inForm().findByText('Give the new meeting a title and its day.')).toBeTruthy();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(actions(server)).toEqual([]);

    fireEvent.change(inForm().getByLabelText('Meeting'), { target: { value: 'm-1' } });
    expect(inForm().queryByLabelText('Title of the new meeting')).toBeNull();
    await userEvent.click(inForm().getByRole('button', { name: 'Import' }));
    const sheet = await screen.findByRole('alertdialog', { name: 'Import this chat?' });
    await userEvent.click(within(sheet).getByRole('button', { name: 'Import' }));
    await waitFor(() => expect(actions(server)).toHaveLength(1));
    expect(actions(server)[0]?.input).toMatchObject({ slug: SLUG, meeting: 'm-1', dry_run: false });
    expect(actions(server)[0]?.input).not.toHaveProperty('title');
    expect(server.chats['m-1']).toHaveLength(2);
  });

  it('not confirmed: nothing is imported and the chat is still there', async () => {
    const server = meetingsServer();
    await renderMeetings(server);
    await fillNew();
    await userEvent.click(inForm().getByRole('button', { name: 'Import' }));
    const sheet = await screen.findByRole('alertdialog', { name: 'Import this chat?' });
    await userEvent.click(within(sheet).getByRole('button', { name: 'Cancel' }));
    expect(actions(server)).toEqual([]);
    expect(inForm().getByLabelText<HTMLTextAreaElement>('The chat').value).toBe(CHAT);
  });

  it('a refusal is the server sentence, and nothing changes', async () => {
    const server = meetingsServer();
    await renderMeetings(server);
    await fillNew();
    server.refuse('meetings.chat.import', 'No chat messages were found.');
    await userEvent.click(inForm().getByRole('button', { name: 'Read it' }));
    expect(await inForm().findByText('No chat messages were found.')).toBeTruthy();
    expect(server.meetings).toEqual([]);
  });

  it('a long chat is read a page at a time', async () => {
    const server = meetingsServer([meeting('m-1', -60, { state: 'ended', reason: 'outcome' })]);
    server.chats['m-1'] = Array.from({ length: 205 }, (_, i) => ({
      author: `Person ${i + 1}`,
      at: new Date(Date.now() - 3_600_000 + i * 1000).toISOString(),
      text: `Message ${i + 1}`,
    }));
    await renderMeetings(server);
    await userEvent.click(pressed('m-1', 'Details'));
    const chat = await within(card('m-1')).findByRole('region', { name: 'Meeting chat' });
    expect(chat.querySelectorAll('li')).toHaveLength(200);
    await userEvent.click(within(chat).getByRole('button', { name: 'Show more of the chat' }));
    await waitFor(() => expect(chat.querySelectorAll('li')).toHaveLength(205));
    expect(chat.textContent).toContain('Message 205');
    expect(within(chat).queryByRole('button', { name: 'Show more of the chat' })).toBeNull();
  });
});
