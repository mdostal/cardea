// S16-09 (PANT-3289): the setup interview held in a meeting, joined by hand over the operator API of a
// running service. The people there hear what it is and that it takes notes, then the first question; two
// voices are both interviewed; its own goodbye ends it; and the draft is there afterwards, over the API and MCP.
import type { LlmAdapter, LlmRequest, LlmResponse } from '@cardea/conversation';
import { afterEach, describe, expect, it } from 'vitest';
import { PAUSED_LINE, SECRET_LINE } from '../../src/intake/lines.js';
import type { IntakeDecision } from '../../src/intake/session.js';
import { LINK, type MeetingsHome, meetingsHome } from '../operations/meetings-home.js';
import { SLUG } from '../support/fake-providers.js';
import type { ScriptedTextMedia } from '../support/scripted-joiner.js';

let h: MeetingsHome | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const none: IntakeDecision = { notes: [], drop: [], agrees: false, asks: null, end: false, say: 'Thanks.' };
const answers: IntakeDecision[] = [
  {
    ...none,
    notes: [
      {
        item: 'business',
        about: 'company',
        value: 'garden care',
        quote: 'We look after gardens',
        sure: true,
        choice: null,
      },
    ],
    say: 'Gardens, lovely.',
  },
  {
    ...none,
    notes: [
      {
        item: 'company_name',
        about: 'company',
        value: 'Sample Gardens',
        quote: 'Sample Gardens',
        sure: true,
        choice: null,
      },
    ],
    say: 'Nice.',
  },
  {
    ...none,
    notes: [{ item: 'callers', about: 'company', value: 'homeowners', quote: 'Homeowners', sure: true, choice: null }],
    say: 'Clear.',
  },
  none,
  { ...none, end: true, say: 'Bye.' },
];

describe('a setup interview in a meeting', () => {
  it('announces itself, interviews everybody there, ends with its own goodbye and leaves a draft', async () => {
    h = await meetingsHome();
    const queue = [...answers];
    const llm: LlmAdapter = {
      id: 'llm.openai',
      async generate<T>(_request: LlmRequest<T>): Promise<LlmResponse<T>> {
        const value = (queue.shift() ?? none) as T;
        return { value, usage: { inputTokens: 1, outputTokens: 1 }, finishReason: 'stop', model: 'fake' };
      },
    };
    h.script(llm);
    const service = await h.start();
    await h.addJoiner();
    const bad = await service.call('meetings.join', { slug: SLUG, way_in: LINK, intake: 'Not A Name' });
    expect(bad.status).toBe(400);
    const joined = await service.confirmed('meetings.join', { slug: SLUG, way_in: LINK, intake: 'garden-team' });
    expect(joined.status).toBe(200);
    await expect.poll(() => h?.link.media.length).toBe(1);
    const room = h.link.media[0] as ScriptedTextMedia;
    const said = () => room.spoken.join('\n');
    await expect.poll(said).toContain('what does your company do?');
    expect(said()).toContain('Hello, this is ');
    expect(said()).toContain('I take notes.');
    expect(said()).toContain('This is the setup call');

    room.hear('We look after gardens for people.', 'Sam');
    await expect.poll(said).toContain('Gardens, lovely. What is your company called?');
    room.hear('Sample Gardens.', 'Sam');
    await expect.poll(said).toContain('Nice. Who usually gets in touch with you');
    // A second voice, in one word: still part of the interview.
    room.hear('Homeowners.', 'Riley');
    await expect.poll(said).toContain('Clear. Would one receptionist cover all of that');
    room.hear('The password for the diary is green-door-9.', 'Sam');
    await expect.poll(said).toContain(SECRET_LINE);
    room.hear('We have to stop here for today, thank you.', 'Sam');
    await expect.poll(said).toContain(PAUSED_LINE);
    await expect.poll(() => h?.states()).toMatchObject([['ended', expect.anything()]]);

    const listed = await service.call('intake.list', { slug: SLUG });
    expect(listed.body.data.interviews).toMatchObject([{ name: 'garden-team', state: 'open', sessions: 1 }]);
    const shown = await service.call('intake.show', { slug: SLUG, name: 'garden-team' });
    expect(shown.status).toBe(200);
    // What they said is marked as outside text, and is nowhere else in the answer.
    expect(JSON.stringify(shown.body.untrusted)).toContain('garden care');
    expect(JSON.stringify(shown.body.data)).not.toContain('garden care');
    expect(JSON.stringify(shown.body)).not.toContain('green-door');
    const file = await service.call('intake.draft', {
      slug: SLUG,
      name: 'garden-team',
      receptionist: 'r1',
      to: 'x.yaml',
    });
    expect(file.status).toBe(400);
    expect(JSON.stringify(file.body)).toContain('only from the command line');
    const { calls } = (await service.call('calls.list', { slug: SLUG })).body.data;
    const record = await service.call('calls.show', { slug: SLUG, id: calls[0].id });
    expect(JSON.stringify(record.body)).toContain('We look after gardens');
    expect(JSON.stringify(record.body)).not.toContain('green-door');
    const events = await service.call('calls.events', { slug: SLUG, session_id: calls[0].id, limit: 500 });
    expect(JSON.stringify(events.body)).not.toContain('green-door');
  }, 60_000);
});
