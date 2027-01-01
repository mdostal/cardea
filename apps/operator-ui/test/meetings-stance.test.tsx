// How it is in a meeting, chosen on its card, for a calendar and for the receptionist (PANT-4301): words, not codes,
// only listening goes straight through, and what lets it speak more waits for a yes on the page.
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { StanceView } from '../src/api/operations';
import { MeetingStance, type StanceOf } from '../src/meetings/MeetingStance';
import { createFakeClient, type Handlers } from './support/fake-client';
import { done } from './support/records';
import { fakeServices } from './support/render';
import { renderScreen } from './support/screens';

const USUAL: StanceView = {
  stance: 'auto',
  stance_from: 'receptionist',
  answer_to_name: true,
  answer_to_name_from: 'receptionist',
};
const PENDING = {
  kind: 'pending_approval',
  approval: { id: 'appr-1', operation: 'meetings.stance', summary: '', state: 'pending', expires_at: '' },
  untrusted: {},
};

function choice(of: StanceOf, start: StanceView = USUAL, follow = false) {
  let now = start;
  const asked: [string, unknown][] = [];
  const { client } = createFakeClient({
    'meetings.stance.status': () => done({ meeting: now }),
    'meetings.stance': (input: { stance?: StanceView['stance']; answer_to_name?: string; quiet?: string }) => {
      asked.push(['meetings.stance', input]);
      if (input.stance === 'host') return PENDING;
      if (input.stance !== undefined) now = { ...now, stance: input.stance, stance_from: 'meeting' };
      if (input.quiet === 'rest') now = { ...now, quiet: { kind: 'rest', by: 'page' } };
      if (input.quiet === 'off') {
        const { quiet: _over, ...rest } = now;
        now = rest;
      }
      if (input.answer_to_name !== undefined) now = { ...now, answer_to_name: input.answer_to_name === 'on' };
      return done({ meeting: now, changed: true });
    },
    'meetings.here': (input: unknown) => {
      asked.push(['meetings.here', input]);
      now = { ...now, stance: 'notes', stance_from: 'operator', operator: 'seen' };
      return done({ id: 'm-1', state: 'in_meeting', changed: true });
    },
    'settings.set': (input: { key: string; value: string }) => {
      asked.push(['settings.set', input]);
      if (input.value === 'notes') now = { ...now, stance: 'notes' };
      else if (input.value === 'false') now = { ...now, answer_to_name: false };
      else return PENDING;
      return done({ receptionist: 'studio', setting: input.key, changed: true, revision: 2, next: '' });
    },
  } as unknown as Handlers);
  renderScreen(<MeetingStance slug="studio" of={of} label="In this meeting" follow={follow} />, {
    services: fakeServices({ client }),
  });
  return asked;
}

describe('how it is in a meeting', () => {
  it('says what is usual, and listens only at once when that is chosen', async () => {
    const asked = choice({ id: 'm-1' });
    const user = userEvent.setup();
    const pick = await screen.findByRole('combobox', { name: 'In this meeting' });
    expect([...pick.querySelectorAll('option')].map((one) => one.textContent)).toEqual([
      'As usual: decide for me',
      'Listen only',
      'Take part',
      'Run the meeting',
      'Decide for me',
    ]);
    expect(screen.getByText(/Decide for me, as in all its meetings\./)).toBeTruthy();
    expect(screen.queryByRole('checkbox')).toBeNull();

    await user.selectOptions(pick, 'Listen only');
    const byName = await screen.findByRole('checkbox', { name: 'Answers when spoken to by name' });
    expect(screen.getByText(/It speaks only when somebody calls it by name\./)).toBeTruthy();
    await user.click(byName);
    expect(await screen.findByText(/After its first line it says nothing at all\./)).toBeTruthy();
    expect(asked).toEqual([
      ['meetings.stance', { slug: 'studio', id: 'm-1', stance: 'notes' }],
      ['meetings.stance', { slug: 'studio', id: 'm-1', answer_to_name: 'off' }],
    ]);
  });

  it('one tap makes it quiet, and one tap lets it speak again, both without a question (PANT-4524)', async () => {
    const asked = choice({ id: 'm-1' }, { ...USUAL, stance: 'meeting', stance_from: 'meeting' }, true);
    const user = userEvent.setup();
    const quiet = await screen.findByRole('button', { name: 'Quiet' });
    expect(screen.getByRole('button', { name: 'Speak again' }).getAttribute('aria-disabled')).toBe('true');
    await user.click(quiet);
    expect(await screen.findByText(/It is quiet for the rest of the meeting\./)).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Speak again' }));
    await waitFor(() => expect(screen.queryByText(/It is quiet for the rest/)).toBeNull());
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByText(/after your yes/)).toBeNull();
    expect(asked).toEqual([
      ['meetings.stance', { slug: 'studio', id: 'm-1', quiet: 'rest' }],
      ['meetings.stance', { slug: 'studio', id: 'm-1', quiet: 'off' }],
    ]);
  });

  it('with the operator there it says that it holds back, and why (PANT-4528)', async () => {
    choice({ id: 'm-1' }, { ...USUAL, stance: 'meeting', stance_from: 'operator', operator: 'expected' });
    expect(
      await screen.findByText(
        /because you are expected\. It answers when somebody calls it by name, and seldom adds something by itself\./,
      ),
    ).toBeTruthy();
  });

  it('quiet for a few minutes, it says until when', async () => {
    const until = '2031-05-06T10:03:00.000Z';
    choice(
      { id: 'm-1' },
      { ...USUAL, stance: 'meeting', stance_from: 'meeting', quiet: { kind: 'now', until, by: 'voice' } },
    );
    expect(await screen.findByText(/It is quiet until \d/)).toBeTruthy();
  });

  it('says who let it speak again in the room, and when (PANT-4524)', async () => {
    const at = '2031-05-06T10:03:00.000Z';
    choice({ id: 'm-1' }, { ...USUAL, quiet_lifted: { at, sign: 'likely' } }, true);
    expect(
      await screen.findByText(/Told to speak again in the meeting at \d.*, by a person shown with your name\./),
    ).toBeTruthy();
  });

  it('says that it only listens because of you, and why (PANT-4525)', async () => {
    const start: StanceView = { ...USUAL, stance: 'notes', stance_from: 'operator', operator: 'expected' };
    choice({ id: 'm-1' }, start);
    expect(await screen.findByText(/Listen only, because you are expected\./)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'I am here' })).toBeNull();
  });

  it('while it runs it says that it does not know whether you are there, and one tap tells it', async () => {
    const asked = choice({ id: 'm-1' }, USUAL, true);
    expect(await screen.findByText('I do not know whether you are there.')).toBeTruthy();
    await userEvent.setup().click(screen.getByRole('button', { name: 'I am here' }));
    expect(await screen.findByText(/Listen only, because you are there\./)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'I am here' })).toBeNull();
    expect(asked).toEqual([['meetings.here', { slug: 'studio', id: 'm-1' }]]);
  });

  it('running the meeting waits for a yes, and nothing changed until then', async () => {
    choice({ calendar: 'work@example.com' });
    const pick = (await screen.findByRole('combobox', { name: 'In this meeting' })) as HTMLSelectElement;
    await userEvent.setup().selectOptions(pick, 'Run the meeting');
    expect(
      await screen.findByText('“Run the meeting” starts after your yes. Until then nothing changes.'),
    ).toBeTruthy();
    await waitFor(() => expect(pick.value).toBe('unset'));
  });

  it('the receptionist’s own choice is its setting', async () => {
    const asked = choice(null);
    const pick = await screen.findByRole('combobox', { name: 'In this meeting' });
    expect(pick.querySelectorAll('option')).toHaveLength(4);
    await userEvent.setup().selectOptions(pick, 'Take part');
    await waitFor(() =>
      expect(asked).toEqual([['settings.set', { slug: 'studio', key: 'meetings.stance', value: 'meeting' }]]),
    );
    expect(await screen.findByText(/“Take part” starts after your yes\./)).toBeTruthy();
  });

  it('for all its meetings, only quieter goes through at once and asks nothing', async () => {
    choice(null);
    const user = userEvent.setup();
    await user.selectOptions(await screen.findByRole('combobox', { name: 'In this meeting' }), 'Listen only');
    const byName = await screen.findByRole('checkbox', { name: 'Answers when spoken to by name' });
    await user.click(byName);
    expect(await screen.findByText(/After its first line it says nothing at all\./)).toBeTruthy();
    expect(screen.queryByText(/after your yes/)).toBeNull();
    // Back to answering its name is asked for in those words.
    await user.click(byName);
    expect(await screen.findByText(/It answers to its name again after your yes\./)).toBeTruthy();
  });
});
