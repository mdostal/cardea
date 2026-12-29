// PANT-3736: a recorded call plays from its row in the list, one at a time; and the settings page says
// what callers hear, asks for approval before calls are recorded, and keeps the sound as long as asked.
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Route } from 'wouter';
import { OperationError } from '../src/api/client';
import type { SettingsView } from '../src/api/operations';
import { Calls } from '../src/screens/Calls';
import { RECORDING_PATH, Settings } from '../src/screens/Settings';
import { conversations } from './support/conversations';
import { createFakeClient, defaultHandlers } from './support/fake-client';
import { callRow, ENDED, NOW } from './support/records';
import { fakeServices } from './support/render';
import { renderScreen, SLUG } from './support/screens';
import { clientOver, ok, pending } from './support/wizard';

const ANNOUNCEMENT = 'This call is being recorded, says the service.';
const pause = vi.fn();
const PLAY = /^Play the recording/;
const STOP = /^Stop the recording/;

beforeEach(() => {
  pause.mockClear();
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(async () => undefined);
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(pause);
  URL.createObjectURL = vi.fn(() => 'blob:sound');
  URL.revokeObjectURL = vi.fn();
});
afterEach(() => vi.restoreAllMocks());

function list(recording: (slug: string, id: string) => Blob) {
  const rows = [
    { ...callRow(1, ENDED, 5), has_audio: true },
    { ...callRow(2, ENDED, 10), has_audio: true },
    callRow(3, ENDED, 15),
  ];
  const { client } = createFakeClient(
    { ...defaultHandlers(), 'conversations.list': conversations(rows) },
    { recording },
  );
  return renderScreen(<Calls now={() => NOW} />, { services: fakeServices({ client }) });
}

describe('play from the list', () => {
  it('only a recorded call has Play; starting a second stops the first', async () => {
    const fetched: string[] = [];
    list((_slug, id) => {
      fetched.push(id);
      return new Blob([new Uint8Array(8)], { type: 'audio/mpeg' });
    });
    const buttons = await screen.findAllByRole('button', { name: PLAY });
    expect(buttons).toHaveLength(2);
    expect(fetched).toEqual([]);

    await userEvent.click(buttons[0] as HTMLElement);
    await screen.findByRole('button', { name: STOP });
    expect(fetched).toHaveLength(1);

    await userEvent.click(screen.getByRole('button', { name: PLAY }));
    await waitFor(() => expect(fetched).toHaveLength(2));
    expect(fetched[1]).not.toBe(fetched[0]);
    expect(pause).toHaveBeenCalled();
    await waitFor(() => expect(screen.getAllByRole('button', { name: STOP })).toHaveLength(1));

    await userEvent.click(screen.getByRole('button', { name: STOP }));
    await waitFor(() => expect(screen.getAllByRole('button', { name: PLAY })).toHaveLength(2));
    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(2);
  });

  it('says why a recording cannot be played yet', async () => {
    list(() => {
      throw new OperationError('recording_not_ready', 'The phone company has not sent the recording yet.', 409);
    });
    await userEvent.click((await screen.findAllByRole('button', { name: PLAY }))[0] as HTMLElement);
    expect(await screen.findByText('The phone company has not sent the recording yet.')).toBeTruthy();
    expect(screen.getAllByRole('button', { name: PLAY })).toHaveLength(2);
  });
});

type Recorded = NonNullable<SettingsView['call_recording']>;
function settings(over: Partial<Recorded> & { days?: string; refused?: boolean } = {}) {
  const values: Record<string, string> = {
    'recording.audio_default': 'false',
    'retention.recordings_days': over.days ?? '30',
  };
  const { client } = clientOver({
    'settings.show': () =>
      ok({
        receptionist: SLUG,
        revision: 1,
        knowledge_entries: [],
        settings: Object.entries(values).map(([setting, value]) => ({ setting, value })),
        adapters: [],
        call_recording: {
          possible: over.possible ?? 'yes',
          kept: over.kept ?? 'this_computer',
          announcement: ANNOUNCEMENT,
        },
      }),
    'settings.install.show': () => ok({}),
    'settings.set': () => {
      if (over.refused) return { status: 409, body: { error: { code: 'refused', message: 'Not possible just now.' } } };
      return pending('ap-0009');
    },
  });
  renderScreen(
    <Route path="/settings/:page?/:capability?">
      <Settings />
    </Route>,
    { services: fakeServices({ client }), path: RECORDING_PATH },
  );
}

describe('the call recording page', () => {
  it('says what callers hear, and recording waits for approval', async () => {
    settings();
    const part = await screen.findByRole('region', { name: 'Record phone calls' });
    expect(part.textContent).toContain(ANNOUNCEMENT);
    expect(part.textContent).toContain('Now: not recorded.');
    expect(part.textContent).toContain('On the computer that runs Cardea.');
    expect(within(part).queryByRole('button', { name: 'Ask for approval' })).toBeNull();
    await userEvent.click(within(part).getByRole('radio', { name: /^Record\b/ }));
    await userEvent.click(within(part).getByRole('button', { name: 'Ask for approval' }));
    await waitFor(() => expect(part.querySelector('[data-approval="ap-0009"]')).toBeTruthy());
    expect(part.textContent).toContain('Nothing changed yet.');
  });

  it('says so when these calls cannot be recorded', async () => {
    settings({ possible: 'not_this_way' });
    expect(await screen.findByText(/The way your calls run now cannot be recorded/)).toBeTruthy();
  });

  it('a refusal is said beside the button that was pressed', async () => {
    settings({ refused: true });
    const part = await screen.findByRole('region', { name: 'Record phone calls' });
    await userEvent.click(within(part).getByRole('radio', { name: /^Record\b/ }));
    await userEvent.click(within(part).getByRole('button', { name: 'Ask for approval' }));
    expect(await within(part).findByText('Not possible just now.')).toBeTruthy();
  });

  it('says when the phone company keeps it', async () => {
    settings({ kept: 'phone_company' });
    expect(await screen.findByText('In your account at the phone company.')).toBeTruthy();
  });

  it('a period of its own is shown among the choices', async () => {
    settings({ days: '45' });
    const field = (await screen.findByLabelText('Delete the sound of a call after')) as HTMLSelectElement;
    expect(field.value).toBe('45');
    expect([...field.options].map((option) => option.textContent)).toContain('45 days');
  });
});
