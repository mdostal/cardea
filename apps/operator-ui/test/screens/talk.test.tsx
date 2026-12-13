import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import INDEX from '../../../receptionist/src/operations/index.ts?raw';
import {
  talkEndOperation,
  talkSayOperation,
  talkStartOperation,
  talkVoiceOperation,
} from '../../../receptionist/src/operations/ops/talk.ts';
import type { StreamEvent } from '../../src/api/events';
import type { TalkOutcome } from '../../src/api/operations';
import { CALLER_NOTE, Talk, VOICE_NOTE } from '../../src/screens/Talk';
import { createFakeClient } from '../support/fake-client';
import { asSession, FIT_FORWARD } from '../support/recorded';
import { fakeServices } from '../support/render';
import { renderScreen, SLUG } from '../support/screens';

const SESSION = 'local-test-1';
/** The recorded forward, moved to the talk session: three party lines, three replies, then the forward. */
const EVENTS = asSession(FIT_FORWARD, SESSION, 100);
const byTurn = (turn: number) =>
  EVENTS.filter((e) => (e.type === 'turn.heard' || e.type === 'reply.spoken') && e.data.turn === turn);
const SAYS = [1, 2, 3].map((turn) => byTurn(turn).find((e) => e.type === 'turn.heard')?.untrusted.text?.text ?? '');
const REPLIES = [1, 2, 3].map(
  (turn) => byTurn(turn).find((e) => e.type === 'reply.spoken')?.untrusted.text?.text ?? '',
);
/** What `talk.say` returns in the envelope; the page must draw the reply from the stream, not from here. */
const ENVELOPE_ONLY = 'Envelope reply that the page must not draw.';

const FORWARD: TalkOutcome = {
  kind: 'forwarded',
  target_id: 'front-desk',
  target_label: 'Studio desk',
  mode: 'simulated',
  reached: 'unknown',
};

function setup(voice: boolean) {
  const { client, calls } = createFakeClient({
    'talk.voice': () => ({ configured: voice }),
    'talk.start': () => ({ session_id: SESSION }),
    'talk.say': ({ session_id }) => ({
      kind: 'done',
      data: { session_id, outcome: null },
      untrusted: { '$.replies': { text: ENVELOPE_ONLY, source: 'assistant', truncated: false } },
    }),
    'talk.end': ({ session_id }) => ({ session_id, outcome: FORWARD }),
  });
  const services = fakeServices({ client });
  return { calls, ...renderScreen(<Talk />, { services }) };
}

function push(services: ReturnType<typeof setup>['services'], events: readonly StreamEvent[]) {
  act(() => {
    for (const event of events) services.stream.push(event);
  });
}

describe('talk page', () => {
  it('UI.72 a typed conversation from start to outcome', async () => {
    const { calls, services } = setup(false);
    // Every key event still fires; only the timer yield between keys is skipped.
    const user = userEvent.setup({ delay: null });
    expect(screen.getByText(CALLER_NOTE)).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Start' }));
    await waitFor(() => expect(services.stream.open()).toBe(1));
    push(
      services,
      EVENTS.filter((e) => e.seq <= 102),
    );
    // Another conversation on the same receptionist never reaches this page.
    push(
      services,
      asSession(FIT_FORWARD, 'someone-else', 500).filter((e) => e.type === 'turn.heard'),
    );

    for (const [i, text] of SAYS.entries()) {
      await user.type(screen.getByLabelText('What you say'), text);
      await user.click(screen.getByRole('button', { name: 'Say' }));
      push(services, byTurn(i + 1));
      expect(await screen.findByText(REPLIES[i] as string)).toBeTruthy();
    }
    expect(screen.queryByText(ENVELOPE_ONLY)).toBeNull();
    expect(screen.getAllByText(SAYS[0] as string)).toHaveLength(1);

    push(
      services,
      EVENTS.filter((e) => e.seq > 106),
    );
    await user.click(screen.getByRole('button', { name: 'End' }));
    expect(await screen.findByText('Would forward to Studio desk (simulated).')).toBeTruthy();

    const talk = calls.filter((c) => c.name.startsWith('talk.') && c.name !== 'talk.voice');
    expect(talk.map((c) => c.name)).toEqual(['talk.start', 'talk.say', 'talk.say', 'talk.say', 'talk.end']);
    expect(talk[0]?.input).toEqual({ slug: SLUG });
    expect(talk.slice(1, 4).map((c) => c.input)).toEqual(SAYS.map((text) => ({ session_id: SESSION, text })));
    expect(talk[4]?.input).toEqual({ session_id: SESSION });
    expect(screen.queryByRole('button', { name: 'Say' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Start another' })).toBeTruthy();
  });

  it('UI.73 voice note without a link', async () => {
    const configured = setup(true);
    expect(await screen.findByText(VOICE_NOTE)).toBeTruthy();
    expect(VOICE_NOTE).toContain('`cardea start` prints on this computer');
    const html = configured.container.innerHTML;
    expect(configured.container.querySelectorAll('a, [href]')).toHaveLength(0);
    expect(html).not.toMatch(/https?:|token|[?&]t=/i);
    configured.unmount();

    const { container, calls } = setup(false);
    await waitFor(() => expect(calls.map((c) => c.name)).toContain('talk.voice'));
    await act(async () => {});
    expect(container.textContent).not.toMatch(/voice/i);
    expect(container.querySelectorAll('a, [href]')).toHaveLength(0);
  });

  it('sends what the talk operations accept and reads what they return', async () => {
    const ops = { talkStartOperation, talkSayOperation, talkEndOperation, talkVoiceOperation };
    const listed = INDEX.slice(INDEX.indexOf('ALL_OPERATIONS'));
    for (const id of Object.keys(ops)) expect(listed, `${id} is in the registry index`).toContain(`  ${id},`);
    const byName = new Map(Object.values(ops).map((op) => [op.name, op]));

    const { calls, services } = setup(true);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Start' }));
    await waitFor(() => expect(services.stream.open()).toBe(1));
    await user.type(screen.getByLabelText('What you say'), SAYS[0] as string);
    await user.click(screen.getByRole('button', { name: 'Say' }));
    await user.click(screen.getByRole('button', { name: 'End' }));
    await screen.findByText('Would forward to Studio desk (simulated).');

    const used = calls.filter((c) => c.name.startsWith('talk.'));
    expect(new Set(used.map((c) => c.name))).toEqual(new Set(byName.keys()));
    for (const { name, input } of used) {
      const parsed = byName.get(name)?.input.safeParse(input);
      expect(parsed?.success, `${name} input: ${JSON.stringify(parsed?.error?.issues)}`).toBe(true);
    }
    // The answers the fakes give, with the marked fields put back as the server builds them.
    const answers = {
      'talk.voice': { configured: true },
      'talk.start': { session_id: SESSION, opening_line: null },
      'talk.say': { session_id: SESSION, replies: [ENVELOPE_ONLY], outcome: null },
      'talk.end': { session_id: SESSION, outcome: FORWARD },
    };
    for (const [name, answer] of Object.entries(answers)) {
      const parsed = byName.get(name)?.output.safeParse(answer);
      expect(parsed?.success, `${name} output: ${JSON.stringify(parsed?.error?.issues)}`).toBe(true);
    }
  });
});
