// S18.20 (s18-private-notes, PANT-3349, D27, D41): the Slack destination of private notes is set and verified
// through operations. Over the API and MCP setting it only creates a pending approval, so no client makes Cardea
// write to somebody in Slack; the code is typed at the terminal, never sent in a request. Stand-in Slack.
import { Secret } from '@cardea/conversation';
import { afterEach, describe, expect, it } from 'vitest';
import { type MeetingsHome, meetingsHome, person } from '../operations/meetings-home.js';
import { SLUG } from '../support/fake-providers.js';
import { CHANNEL, fakeSlack, OPERATOR, OPERATOR_DM } from './fake-slack.js';

let h: MeetingsHome | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

/** The code in the message the stand-in Slack was given. */
const codeIn = (text: string | undefined) => /is (\d{6})\./.exec(text ?? '')?.[1] ?? '';

describe('meetings.companion.slack (S18.20)', () => {
  it('sets the DM after a person approves, verifies the code typed at the terminal, and refuses a channel', async () => {
    h = await meetingsHome();
    const slack = fakeSlack();
    h.services.noteSlack = async () => slack;
    const status = async () => (await h?.api('meetings.companion.slack.status', { slug: SLUG }))?.body.data;
    expect(await status()).toEqual({ state: 'none' });

    // Over the API and MCP: a pending approval, and nothing sent.
    const asked = await h.api('meetings.companion.slack.set', { slug: SLUG, destination: OPERATOR });
    expect(asked.status, JSON.stringify(asked.body)).toBe(202);
    const viaMcp = await h.mcp.callTool('meetings.companion.slack.set', { slug: SLUG, destination: OPERATOR });
    expect(viaMcp.content[0]?.text).toContain(asked.body.data.pending_approval.id);
    expect(slack.posted).toEqual([]);

    // A channel is refused at the terminal and gets nothing.
    const channel = await h.run(['meetings', 'companion', 'slack', 'set', SLUG, CHANNEL], person);
    expect(channel.exitCode).toBe(1);
    expect(channel.err).toContain('never to a channel');
    expect(slack.posted).toEqual([]);

    // The person approves: the code goes to the DM, and the destination waits for it.
    const approved = await h.run(['approve', asked.body.data.pending_approval.id], person);
    expect(approved.err).toBe('');
    expect(slack.posted).toHaveLength(1);
    expect(slack.posted[0]?.channel).toBe(OPERATOR_DM);
    expect(await status()).toMatchObject({ state: 'pending', user: OPERATOR });

    // A wrong code changes nothing; the right one, typed at the terminal, verifies the DM.
    const code = codeIn(slack.posted[0]?.text);
    const wrong = await h.run(['meetings', 'companion', 'slack', 'verify', SLUG], {
      ...person,
      askSecret: async () => Secret.of(code === '000000' ? '111111' : '000000'),
    });
    expect(wrong.exitCode).toBe(1);
    expect(await status()).toMatchObject({ state: 'pending' });
    const right = await h.run(['meetings', 'companion', 'slack', 'verify', SLUG], {
      ...person,
      askSecret: async () => Secret.of(code),
    });
    expect(right.exitCode, right.err).toBe(0);
    expect(await status()).toEqual({ state: 'verified', user: OPERATOR, channel: OPERATOR_DM });
    expect(JSON.stringify([right, await status()])).not.toContain(code);

    // Verifying over the API is a pending approval with no code in it.
    const verifyAsked = await h.api('meetings.companion.slack.verify', { slug: SLUG });
    expect(verifyAsked.status).toBe(202);

    // Clearing it leaves notes in the live view only.
    const cleared = await h.run(['meetings', 'companion', 'slack', 'clear', SLUG, '--yes']);
    expect(cleared.exitCode, cleared.err).toBe(0);
    expect(await status()).toEqual({ state: 'none' });
  });
});
