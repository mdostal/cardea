// Setting up by talking (PANT-3461): the page gets the talk ready, asks for a model first when there is none, shows
// the notes as text beside the talk, and ends in the draft to change, create and approve. Invented words only.
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { OperationOutput } from '../../src/api/operations';
import { MODEL_TITLE } from '../../src/setup/ModelKeyStep';
import { Start } from '../../src/setup/Start';
import { createFakeClient, type Handlers } from '../support/fake-client';
import { fakeServices } from '../support/render';
import { renderScreen } from '../support/screens';

const READY: OperationOutput<'setup.talk.start'> = {
  slug: 'setup-helper',
  interview: 'setup-1',
  resumed: false,
  finished: false,
  needs_model: false,
  made: true,
};
const HEAD = {
  name: 'setup-1',
  state: 'finished' as const,
  started_at: '2026-12-25T09:00:00Z',
  updated_at: '2026-12-25T09:15:00Z',
  sessions: 1,
  receptionists: 1,
};
const said = (text: string) => ({ text, source: 'party' as const, truncated: false });

function open(more: Handlers, person: Parameters<typeof fakeServices>[0] = {}) {
  const { client, calls } = createFakeClient({
    'setup.talk.start': () => READY,
    'talk.voice': () => ({ configured: true, heard_by: 'google' }),
    'intake.show': () => ({
      kind: 'done',
      data: {
        interview: HEAD,
        answers: [{ item: 'business', state: 'known' }],
        drafts: [{ id: 'r1', confirmed: false, answers: [{ item: 'tone', state: 'assumed' }], open_questions: [] }],
      },
      untrusted: {
        'answers[0].value': said('A <b>bicycle</b> shop'),
        'drafts[0].answers[0].value': said('friendly'),
      },
    }),
    'intake.review': () => ({
      kind: 'done',
      data: {
        interview: HEAD,
        receptionists: [
          {
            id: 'r1',
            slug: 'front-desk',
            type: 'full',
            sound: null,
            booking: 'hold',
            levels: ['public'],
            audience: 'outside',
            answering: false,
            recording: false,
            memory: 'memory.builtin',
            facts: [],
            confirmed: true,
            answers: [],
            edited: [],
            open_questions: [],
          },
        ],
        skipped: [],
        connections: [],
        open_questions: [],
        needs_a_person: [],
      },
      untrusted: { 'receptionists[0].label': said('Front desk'), 'receptionists[0].assistant': said('Sam') },
    }),
    ...more,
  });
  renderScreen(<Start />, { services: fakeServices({ client, ...person }), path: '/start/interview' });
  return calls;
}

describe('setting up by talking', () => {
  it('holds the interview it was given and shows the notes as text beside it', async () => {
    const calls = open({ 'talk.start': () => ({ session_id: 'local-1' }) });
    expect(await screen.findByRole('button', { name: 'Talk by voice' })).toBeTruthy();
    expect(await screen.findByText('A <b>bicycle</b> shop')).toBeTruthy();
    expect(document.querySelector('.talk-notes b')).toBeNull();
    expect(document.querySelector('[data-note="tone"]')?.textContent).toContain('How it sounds (a guess)');
    // It is a talk about their own work, not a test call.
    expect(screen.queryByText('You are the caller in this test.')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Talk by typing' }));
    await waitFor(() =>
      expect(calls.find(({ name }) => name === 'talk.start')?.input).toEqual({
        slug: 'setup-helper',
        interview: 'setup-1',
      }),
    );
  });

  it('asks for a model first when the install has none, and starts nothing', async () => {
    const calls = open({ 'setup.talk.start': () => ({ ...READY, needs_model: true, made: false }) });
    expect(await screen.findByRole('heading', { name: MODEL_TITLE })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Talk by typing' })).toBeNull();
    expect(calls.some(({ name }) => name === 'intake.show')).toBe(false);
  });

  it('a finished talk opens on its draft, and a new talk can be started from there', async () => {
    const calls = open({ 'setup.talk.start': (input) => ({ ...READY, finished: input.fresh !== true }) });
    expect(await screen.findByRole('heading', { name: 'Here is what I understood' })).toBeTruthy();
    expect(await screen.findByRole('button', { name: 'Create 1 receptionist' })).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Start a new talk' }));
    expect(await screen.findByRole('button', { name: 'Talk by typing' })).toBeTruthy();
    expect(calls.filter(({ name }) => name === 'setup.talk.start').at(-1)?.input).toEqual({ fresh: true });
  });

  it('the draft can be read before the talk is over, and creating waits for the approval', async () => {
    const calls = open({
      'intake.apply': () => ({
        kind: 'pending_approval',
        approval: { id: 'ap_example', summary: 'intake.apply', expires_at: '2026-12-25T10:00:00Z' },
        untrusted: {},
      }),
    });
    await userEvent.click(await screen.findByRole('button', { name: /show me the draft/ }));
    await userEvent.click(await screen.findByRole('button', { name: 'Create 1 receptionist' }));
    expect(await screen.findByRole('button', { name: /Approve/ })).toBeTruthy();
    expect(calls.find(({ name }) => name === 'intake.apply')?.input).toEqual({ slug: 'setup-helper', name: 'setup-1' });
    expect(screen.queryByRole('link', { name: /Try it/ })).toBeNull();
  });
});

it('offers a follow-up on the finished setup page for the receptionist just made', async () => {
  const removeSetupHelper = vi.fn().mockResolvedValue({ removed: true });
  open(
    {
      'setup.talk.start': () => ({ ...READY, finished: true }),
      'intake.apply': () => ({
        created: [{ id: 'r1', slug: 'studio' }],
        skipped: [],
        connections: [],
        next: 'calendar',
      }),
      'assistants.list': () => ({
        assistants: [
          {
            slug: 'emily',
            name: 'Emily',
            character: null,
            voice: null,
            meeting_name: null,
            derived: false,
            face: 'picture',
            face_drawn: 'picture',
            faces: [{ face: 'picture', available: true, reason: null }],
            roles: [{ role: 'studio', audience: 'outside', default: true }],
          },
        ],
      }),
      'knowledge.list': () => ({ entries: [{ id: 'k1', public: true }] }),
    },
    {
      person: {
        removeSetupHelper,
        setupFollowUp: async (slug) => ({
          available: slug === 'studio',
          host: 'setup-helper',
          times: ['2030-01-02T10:00:00Z'],
        }),
      },
    },
  );
  await userEvent.click(await screen.findByRole('button', { name: 'Create 1 receptionist' }));
  expect(await screen.findByRole('heading', { name: /Talk again on Google Meet about studio/ })).toBeTruthy();
  expect(screen.getByText('cardea meetings joiners add setup-helper channel.meet-browser')).toBeTruthy();
  // What was made is somebody to call right here, by name (PANT-3518).
  const cards = screen.getByRole('region', { name: 'Call your assistants' });
  expect(within(cards).getByText('Front desk')).toBeTruthy();
  expect(await within(cards).findByRole('button', { name: 'Call Emily' })).toBeTruthy();

  expect((screen.getByRole('radio', { name: /Keep it/ }) as HTMLInputElement).checked).toBe(true);
  await userEvent.click(screen.getByRole('radio', { name: 'Remove it' }));
  expect(removeSetupHelper).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole('button', { name: 'Remove setup helper' }));
  expect(removeSetupHelper).toHaveBeenCalledWith('studio', 'setup-1');
  expect(await screen.findByText(/Setup helper removed/)).toBeTruthy();
});
