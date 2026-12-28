import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import INDEX from '../../../receptionist/src/operations/index.ts?raw';
import {
  talkEndOperation,
  talkSayOperation,
  talkStartOperation,
  talkVoiceOperation,
} from '../../../receptionist/src/operations/ops/talk.ts';
import type { StreamEvent } from '../../src/api/events';
import type { TalkOutcome, VoiceMissing } from '../../src/api/operations';
import {
  CALLER_NOTE,
  PLAIN_HTTP_NOTE,
  speakerLine,
  TALK_BY_VOICE,
  Talk,
  TalkWith,
  VOICE_ADAPTER,
  VOICE_HEARD_BY,
  VOICE_LISTENING,
  VOICE_MISSING_LINE,
  VOICE_OFF,
  VOICE_OFF_LINE,
  VOICE_STOPPED,
  VOICE_UNCHECKED,
  voiceFixLabel,
} from '../../src/screens/Talk';
import { knowsNothingLine } from '../../src/talk/knows';
import type { VoiceOptions } from '../../src/talk/voice';
import { createFakeClient } from '../support/fake-client';
import { asSession, FIT_FORWARD } from '../support/recorded';
import { fakeServices } from '../support/render';
import { renderScreen, SLUG } from '../support/screens';

// The microphone, the socket and the speaker are the voice module's; here it is a fake the test drives.
const voice = vi.hoisted(() => ({
  allowed: true,
  started: [] as { slug: string; token: string; onNotice: (notice: unknown) => void }[],
  ended: 0,
  talking: false,
}));
vi.mock('../../src/talk/voice', () => ({
  microphoneAllowedHere: () => voice.allowed,
  startVoice: (options: VoiceOptions) => {
    voice.started.push(options as never);
    return { end: () => voice.ended++, level: () => 0, talking: () => voice.talking };
  },
}));
beforeEach(() => {
  voice.allowed = true;
  voice.started.length = 0;
  voice.ended = 0;
  voice.talking = false;
});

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

function setup(configured: boolean, missing?: VoiceMissing) {
  const { client, calls } = createFakeClient({
    'talk.voice': () => (configured ? { configured } : { configured, ...(missing ? { missing } : {}) }),
    'talk.start': () => ({ session_id: SESSION }),
    'talk.say': ({ session_id }) => ({
      kind: 'done',
      data: { session_id, outcome: null },
      untrusted: { '$.replies': { text: ENVELOPE_ONLY, source: 'assistant', truncated: false } },
    }),
    'talk.end': ({ session_id }) => ({ session_id, outcome: FORWARD }),
  });
  const services = fakeServices({ client, person: { restart: async () => false } });
  return { calls, ...renderScreen(<Talk />, { services }) };
}

function push(services: ReturnType<typeof setup>['services'], events: readonly StreamEvent[]) {
  act(() => {
    for (const event of events) services.stream.push(event);
  });
}

describe('talk page', () => {
  it('the typed line has the same Speak button beside it (PANT-3517)', async () => {
    setup(true);
    const user = userEvent.setup({ delay: null });
    await user.click(await screen.findByRole('button', { name: 'Talk by typing' }));
    const line = await screen.findByLabelText('What you say');
    const speak = await screen.findByRole('button', { name: 'Speak' });
    expect(speak.closest('form')).toBe(line.closest('form'));
  });

  it('UI.72 a typed conversation from start to outcome', async () => {
    const { calls, services } = setup(false);
    // Every key event still fires; only the timer yield between keys is skipped.
    const user = userEvent.setup({ delay: null });
    expect(screen.getByText(CALLER_NOTE)).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Talk by typing' }));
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
    expect(screen.getByRole('button', { name: 'Talk again' })).toBeTruthy();
  });

  it('talks by voice in the page: the transcript and character follow, End ends it, no token shown', async () => {
    const { services, container } = setup(true);
    const user = userEvent.setup({ delay: null });
    await user.click(await screen.findByRole('button', { name: TALK_BY_VOICE }));
    expect(voice.started).toHaveLength(1);
    expect(voice.started[0]).toMatchObject({ slug: SLUG, token: 'test-token' });
    expect(screen.getByText('Connecting...')).toBeTruthy();

    act(() => voice.started[0]?.onNotice({ t: 'session', id: SESSION }));
    expect(await screen.findByText(VOICE_LISTENING)).toBeTruthy();
    await waitFor(() => expect(services.stream.open()).toBe(1));
    push(services, byTurn(1));
    expect(await screen.findByText(REPLIES[0] as string)).toBeTruthy();
    expect(container.querySelector(`[data-session="${SESSION}"]`)).toBeTruthy();
    expect(screen.queryByLabelText('What you say')).toBeNull();
    expect(container.innerHTML).not.toContain('test-token');

    await user.click(screen.getByRole('button', { name: 'End' }));
    expect(voice.ended).toBe(1);
    act(() => voice.started[0]?.onNotice({ t: 'ended' }));
    expect(await screen.findByText(VOICE_STOPPED.ended as string)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Talk by typing' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Talk again' })).toBeTruthy();
    // The conversation stays on the page after it ended.
    expect(screen.getByText(REPLIES[0] as string)).toBeTruthy();
  });

  it('says it is your turn once the last word was heard, though the stream still says speaking', async () => {
    const { services } = setup(true);
    const user = userEvent.setup({ delay: null });
    await user.click(await screen.findByRole('button', { name: TALK_BY_VOICE }));
    act(() => voice.started[0]?.onNotice({ t: 'session', id: SESSION }));
    await waitFor(() => expect(services.stream.open()).toBe(1));
    const turned = (seq: number, state: string): StreamEvent => ({
      seq,
      at: new Date().toISOString(),
      sessionId: SESSION,
      type: 'character.state',
      data: { state },
      untrusted: {},
    });
    voice.talking = true;
    push(services, [turned(300, 'speaking')]);
    expect(await screen.findByText(/ is speaking\./)).toBeTruthy();
    await new Promise((done) => setTimeout(done, 400));
    expect(screen.getByText(/ is speaking\./)).toBeTruthy();
    voice.talking = false;
    expect(await screen.findByText(/Your turn\./, undefined, { timeout: 3_000 })).toBeTruthy();
    // The next reply is announced as before.
    push(services, [turned(301, 'thinking')]);
    expect(await screen.findByText(/ is thinking\./)).toBeTruthy();
    push(services, [turned(302, 'speaking')]);
    expect(await screen.findByText(/ is speaking\./)).toBeTruthy();
  });

  it('explains a remote no-fit ending and restarts voice', async () => {
    const { services } = setup(true);
    const user = userEvent.setup({ delay: null });
    await user.click(await screen.findByRole('button', { name: TALK_BY_VOICE }));
    act(() => voice.started[0]?.onNotice({ t: 'session', id: SESSION }));
    await waitFor(() => expect(services.stream.open()).toBe(1));
    push(services, [
      {
        seq: 199,
        at: new Date().toISOString(),
        sessionId: SESSION,
        type: 'action.decided',
        data: { action: 'end', endReason: 'no_fit', cause: 'decision' },
        untrusted: {},
      },
      {
        seq: 200,
        at: new Date().toISOString(),
        sessionId: SESSION,
        type: 'session.ended',
        data: { outcome: 'ended', why: 'completed' },
        untrusted: {},
      },
    ]);
    act(() => voice.started[0]?.onNotice({ t: 'ended' }));
    expect(await screen.findByText(/receptionist ended.*outside its scope/)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Talk again' }));
    expect(voice.started).toHaveLength(2);
  });

  it('says who hears the voice before the microphone is asked for (PANT-3420)', async () => {
    const { client } = createFakeClient({ 'talk.voice': () => ({ configured: true, heard_by: 'google' }) });
    renderScreen(<Talk />, { services: fakeServices({ client }) });
    expect(await screen.findByText(VOICE_HEARD_BY.google)).toBeTruthy();
    expect(screen.getByRole('button', { name: TALK_BY_VOICE })).toBeTruthy();
    expect(voice.started).toHaveLength(0);
  });

  it('a speech server of your own: says the audio stays home, and when it cannot be reached (PANT-3460)', async () => {
    const { client } = createFakeClient({ 'talk.voice': () => ({ configured: true, heard_by: 'own_server' }) });
    const own = renderScreen(<Talk />, { services: fakeServices({ client }) });
    expect(await screen.findByText(VOICE_HEARD_BY.own_server)).toBeTruthy();
    expect(screen.queryByText(VOICE_HEARD_BY.openai)).toBeNull();
    own.unmount();

    setup(false, 'speech_server');
    expect(await screen.findByText(VOICE_MISSING_LINE.speech_server)).toBeTruthy();
    expect(VOICE_MISSING_LINE.speech_server).toContain('Cardea does not send the audio anywhere else.');
    expect(screen.getByRole('link', { name: 'Choose a speech provider' }).getAttribute('href')).toMatch(
      /\/settings\/reconfigure\/voice_runtime$/,
    );
    expect(screen.queryByRole('button', { name: TALK_BY_VOICE })).toBeNull();
  });

  it('says why voice stopped before it started', async () => {
    setup(true);
    const user = userEvent.setup({ delay: null });
    for (const [notice, line] of [
      [{ t: 'refused' }, VOICE_STOPPED.refused],
      [{ t: 'busy' }, VOICE_STOPPED.busy],
      [{ t: 'failed', why: 'microphone' }, VOICE_STOPPED.microphone],
    ] as const) {
      await user.click(await screen.findByRole('button', { name: TALK_BY_VOICE }));
      act(() => voice.started.at(-1)?.onNotice(notice));
      expect(await screen.findByText(line as string)).toBeTruthy();
    }
  });

  it('on plain http from another device it says why the microphone is not offered', async () => {
    voice.allowed = false;
    setup(true);
    expect(await screen.findByText(PLAIN_HTTP_NOTE)).toBeTruthy();
    expect((screen.getByRole('button', { name: TALK_BY_VOICE }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('when voice is not set up it says what is missing and leads to the setting or the key box', async () => {
    const user = userEvent.setup();
    const runtime = setup(false, 'voice_runtime');
    expect(await screen.findByText(VOICE_MISSING_LINE.voice_runtime)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Set up voice' }).getAttribute('href')).toMatch(
      /\/settings\/reconfigure\/voice_runtime$/,
    );
    expect(screen.queryByRole('button', { name: TALK_BY_VOICE })).toBeNull();
    runtime.unmount();

    const key = setup(false, 'speech_key');
    expect(await screen.findByText(VOICE_MISSING_LINE.speech_key)).toBeTruthy();
    const box = await waitFor(() => {
      const form = key.container.querySelector(`form[data-adapter="${VOICE_ADAPTER}"]`);
      expect(form).toBeTruthy();
      return form;
    });
    expect(box?.querySelector('input[type=password]')).toBeTruthy();
    key.unmount();

    setup(false, 'not_running');
    expect(await screen.findByText(VOICE_MISSING_LINE.not_running)).toBeTruthy();
    // One press restarts Cardea; where it cannot restart itself the page says what to do by hand.
    await user.click(screen.getByRole('button', { name: /^Restart Cardea/ }));
    expect(await screen.findByText(/start it again, then load this page again/)).toBeTruthy();
  });

  it('says voice is off when the server does not say what is missing, never only typing (PANT-3518)', async () => {
    const { calls } = setup(false);
    await waitFor(() => expect(calls.map((c) => c.name)).toContain('talk.voice'));
    const off = await screen.findByRole('button', { name: VOICE_OFF });
    expect((off as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(VOICE_OFF_LINE)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Talk by typing' }).className).toContain('btn-quiet');
  });

  it('says when voice could not be checked and checks again on the button (PANT-3518)', async () => {
    let asked = 0;
    const { client } = createFakeClient({
      'talk.voice': () => {
        asked += 1;
        if (asked === 1) throw new Error('unreachable');
        return { configured: true };
      },
    });
    renderScreen(<Talk />, { services: fakeServices({ client }) });
    await userEvent.click(await screen.findByRole('button', { name: VOICE_UNCHECKED }));
    expect(await screen.findByRole('button', { name: TALK_BY_VOICE })).toBeTruthy();
  });

  it('with a name the large button calls that assistant and the fix names it too (PANT-3518)', async () => {
    const ready = createFakeClient({ 'talk.voice': () => ({ configured: true }) });
    const one = renderScreen(<TalkWith slug="desk" name="Emily" embedded />, {
      services: fakeServices({ client: ready.client }),
    });
    const call = await screen.findByRole('button', { name: 'Call Emily' });
    expect(call.className).toContain('btn-call');
    expect(screen.queryByRole('heading', { name: 'Talk' })).toBeNull();
    expect(screen.queryByText('Things to try')).toBeNull();
    one.unmount();

    const missing = createFakeClient({ 'talk.voice': () => ({ configured: false, missing: 'voice_runtime' }) });
    renderScreen(<TalkWith slug="desk" name="Emily" embedded />, {
      services: fakeServices({ client: missing.client }),
    });
    expect((await screen.findByRole('link', { name: 'Set up voice to call Emily' })).getAttribute('href')).toMatch(
      /\/settings\/reconfigure\/voice_runtime$/,
    );
    expect(voiceFixLabel('speech_key', 'Emily')).toBe('Paste the speech key to call Emily');
  });

  it('says who is speaking from the character state (PANT-3518)', () => {
    expect(speakerLine('speaking', 'Emily')).toBe('Emily is speaking.');
    expect(speakerLine('thinking', 'Emily')).toBe('Emily is thinking.');
    expect(speakerLine('listening', 'Emily')).toBe('Emily is listening. Your turn.');
    expect(speakerLine(undefined, 'Emily')).toBe('Emily is listening. Your turn.');
  });

  it('sends what the talk operations accept and reads what they return', async () => {
    const ops = { talkStartOperation, talkSayOperation, talkEndOperation, talkVoiceOperation };
    const listed = INDEX.slice(INDEX.indexOf('ALL_OPERATIONS'));
    for (const id of Object.keys(ops)) expect(listed, `${id} is in the registry index`).toContain(`  ${id},`);
    const byName = new Map(Object.values(ops).map((op) => [op.name, op]));

    const { calls, services } = setup(true);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Talk by typing' }));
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
      'talk.voice': { configured: false, missing: 'speech_key' },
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

describe('talk page with a named assistant (PANT-3518)', () => {
  it('calls the assistant by name and says when it knows nothing about the company', async () => {
    const { client } = createFakeClient({
      'talk.voice': () => ({ configured: true }),
      'knowledge.list': () => ({ count: 0 }),
      'assistants.list': () => ({
        kind: 'done',
        data: {
          assistants: [
            {
              slug: 'other',
              character: null,
              voice: null,
              derived: false,
              roles: [{ role: 'elsewhere', audience: 'outside', default: true }],
            },
            {
              slug: 'emily',
              character: null,
              voice: null,
              derived: false,
              roles: [{ role: SLUG, audience: 'outside', default: true }],
            },
          ],
        },
        untrusted: {
          'assistants[0].name': { text: 'Otto', source: 'operator', truncated: false },
          'assistants[1].name': { text: 'Emily', source: 'operator', truncated: false },
        },
      }),
    });
    renderScreen(<Talk />, { services: fakeServices({ client }) });
    expect(await screen.findByRole('button', { name: 'Call Emily' })).toBeTruthy();
    expect(await screen.findByText(knowsNothingLine('Emily'))).toBeTruthy();
  });
});

it('starts a typed talk and sends the chosen sentence once', async () => {
  const { calls } = setup(false);
  const text = 'Could we meet this week?';
  await userEvent.click(screen.getByRole('button', { name: text }));
  await screen.findByRole('textbox');
  expect(calls.filter((c) => ['talk.start', 'talk.say'].includes(c.name)).map((c) => c.input)).toEqual([
    { slug: SLUG },
    { session_id: SESSION, text },
  ]);
});
