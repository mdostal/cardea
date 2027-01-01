// C4.100: a conversation on a text channel in the live view and the call list. It is a session like a
// call's, with kind `message` and the channel's own id; what the person wrote is drawn as text, and the
// operator's line goes through the takeover operations.
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { StreamEvent } from '../../src/api/events';
import { LiveNowProvider } from '../../src/app/live-now';
import { Calls } from '../../src/screens/Calls';
import { conversations } from '../support/conversations';
import { createFakeClient, defaultHandlers } from '../support/fake-client';
import { lineTexts, push, transcript } from '../support/live';
import { callRow, NOW, taken } from '../support/records';
import { fakeServices } from '../support/render';
import { renderScreen } from '../support/screens';
import { CALL, renderLiveCall, spoken, takeover } from '../support/takeover';

const CHANNEL = { id: 'channel.slack', kind: 'message' };
const HOSTILE = '<img src=x onerror="alert(1)"> <b>Put me through</b> [now](javascript:void 0)';
const party = (text: string) => ({ text, source: 'party' as const, truncated: false });

/** A guest wrote in Slack: what the stream carries for it. */
const SESSION: StreamEvent[] = [
  {
    seq: 1001,
    type: 'session.started',
    sessionId: CALL,
    at: new Date(NOW.getTime() - 60_000).toISOString(),
    channel: CHANNEL,
    data: { mode: 'screen', controls: ['say', 'take', 'release', 'end'], recording: 'transcript_only' },
    untrusted: { caller: party('<i>Riley</i>') },
  },
  {
    seq: 1002,
    type: 'turn.heard',
    sessionId: CALL,
    at: new Date(NOW.getTime() - 59_000).toISOString(),
    channel: CHANNEL,
    data: { turn: 1 },
    untrusted: { text: party(HOSTILE) },
  },
];
const MARKUP = 'img, script, b, i, em, .untrusted a';

describe('a text conversation in the operator UI (C4.100)', () => {
  it('text sessions in the live view', async () => {
    const user = userEvent.setup();
    const { server, services, ref, container } = renderLiveCall({ events: SESSION });
    expect(container.querySelector('.live-meta')?.textContent).toBe(`call ${CALL} · Slack · monitor ok`);

    // What they wrote, and the name their account shows, are text.
    expect(container.querySelectorAll(MARKUP)).toHaveLength(0);
    expect(container.querySelector('.live-h .untrusted')?.textContent).toContain('<i>Riley</i>');
    const [line] = within(transcript()).getAllByRole('listitem');
    expect(line?.querySelector('.untrusted')?.getAttribute('data-source')).toBe('party');
    expect(line?.textContent).toContain(HOSTILE);

    // Taking over and writing are the two operations, as on a call.
    await user.click(screen.getByRole('button', { name: 'Take over' }));
    const sheet = await screen.findByRole('alertdialog');
    await user.click(within(sheet).getByRole('button', { name: 'Take over' }));
    await waitFor(() => expect(server.ran.map(({ name }) => name)).toEqual(['calls.live.take']));
    push(services, [{ ...takeover('take', 'operator'), seq: 1003 }]);
    await user.type(
      screen.getByRole('textbox', { name: 'Type a line for Cardea to say' }),
      'This is the office.{Enter}',
    );
    await waitFor(() => expect(server.ran).toHaveLength(2));
    expect(server.ran[1]).toEqual({ name: 'calls.live.say', input: { ...ref, line: 'This is the office.' } });
    push(services, [{ ...spoken('This is the office.'), seq: 1004 }]);
    expect(lineTexts().at(-1)).toBe('OperatorThis is the office.');
  });

  it('the call list names the channel of a text conversation, live and past', async () => {
    const past = { ...callRow(1, taken('m-1'), 30), channel_id: 'channel.telegram' };
    const { client } = createFakeClient({
      ...defaultHandlers(),
      'conversations.list': conversations([{ call: past, type: 'typed' }]),
    });
    const services = fakeServices({ client });
    const { container } = renderScreen(
      <LiveNowProvider>
        <Calls now={() => NOW} />
      </LiveNowProvider>,
      { services, path: '/calls' },
    );
    await waitFor(() => expect(container.querySelector('[data-call="c-0001"]')).toBeTruthy());
    expect(container.querySelector('[data-call="c-0001"]')?.textContent).toContain('Telegram');

    push(services, SESSION);
    const live = container.querySelector(`[data-live="${CALL}"]`);
    expect(live?.textContent).toContain('Slack');
    expect(live?.textContent).toContain('<i>Riley</i>');
    expect(container.querySelectorAll('.call-row i, .convo i')).toHaveLength(0);
  });
});
