// J3.34: a link joiner hears a meeting and holds a secret, so a person adds it at the terminal (D41).
// Over the API and MCP the call only creates a pending approval. Removing one is confirmed.
import { afterEach, describe, expect, it } from 'vitest';
import { meetingsOf, type SettingsDocument } from '../../src/settings/schema.js';
import { receptionistSettings } from '../../src/settings/service.js';
import { slug } from '../store/fixtures.js';
import { readSecretsEnv } from '../support/adapter-home.js';
import { SLUG } from '../support/fake-providers.js';
import {
  LINK_JOINER,
  type MeetingsHome,
  meetingsHome,
  OTHER_SLUG,
  person,
  SPARE_JOINER,
  TYPED_KEY,
} from './meetings-home.js';

let h: MeetingsHome | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const joiners = async (home: MeetingsHome, name = SLUG) => {
  const stored = await receptionistSettings(home.home, slug(name));
  if (!stored.ok) throw new Error(stored.reason);
  return meetingsOf(stored.settings.document as SettingsDocument).joiners;
};
const keysHeld = (home: MeetingsHome) => readSecretsEnv(home.home).split(TYPED_KEY).length - 1;

describe('meetings.joiners (J3.34)', () => {
  it('reads status on all surfaces and requires human approval for sign-in', async () => {
    h = await meetingsHome({ realJoiners: true });
    const input = { slug: SLUG };
    expect((await h.api('meetings.joiners.status', input)).body.data.status).toBe('unknown');
    expect((await h.mcp.callTool('meetings.joiners.status', input)).content[0]?.text).toContain('unknown');
    expect((await h.run(['meetings', 'joiners', 'status', SLUG])).out).toContain('unknown');
    const pending = await h.api('meetings.joiners.sign_in', input);
    expect(pending.status).toBe(202);
    expect((await h.mcp.callTool('meetings.joiners.sign_in', input)).content[0]?.text).toContain(
      pending.body.data.pending_approval.id,
    );
    expect((await h.run(['meetings', 'joiners', 'sign_in', SLUG, '--yes'])).exitCode).toBe(1);
  });
  it('stores the receptionist password only at terminal approval and keeps it out of settings, replies and doctor', async () => {
    h = await meetingsHome({ realJoiners: true });
    const input = {
      slug: SLUG,
      adapter: 'channel.meet-browser',
      settings: { google_meet_chrome: 'attach', google_account: 'desk@example.invalid' },
    };
    const pending = await h.api('meetings.joiners.add', input);
    expect(pending.status).toBe(202);
    const approval = await h.run(['approve', pending.body.data.pending_approval.id], {
      ...person,
      ask: async (question: string) => /Type "([A-Z0-9]+)" to apply this change/.exec(question)?.[1] ?? '',
    });
    expect(approval.err).toBe('');
    expect(keysHeld(h)).toBe(1);
    const status = await h.api('meetings.joiners.status', { slug: SLUG });
    const doctor = await h.run(['doctor']);
    expect(doctor.out + doctor.err).toContain('Google Meet sign-in: unknown');
    expect(JSON.stringify([approval, await joiners(h), status.body, doctor])).not.toContain(TYPED_KEY);
  });
  it('joiners are added only through an approval', async () => {
    h = await meetingsHome();
    const input = { slug: SLUG, adapter: LINK_JOINER, settings: { region: 'eu' } };

    // Both surfaces get the same pending approval, and a secret is refused before one is recorded.
    const asked = await h.api('meetings.joiners.add', input);
    expect(asked.status, JSON.stringify(asked.body)).toBe(202);
    const id = asked.body.data.pending_approval.id as string;
    const viaMcp = await h.mcp.callTool('meetings.joiners.add', input);
    expect(viaMcp.isError).toBeFalsy();
    expect(viaMcp.content[0]?.text).toContain(id);
    const secret = await h.api('meetings.joiners.add', { ...input, settings: { joiner_key: 'x', api_token: 'no' } });
    expect(secret.status).toBe(400);
    expect(await h.approvals.list()).toHaveLength(1);
    expect(await joiners(h)).toEqual([]);
    expect(keysHeld(h)).toBe(0);

    // A script is refused at the terminal too.
    expect((await h.run(['meetings', 'joiners', 'add', SLUG, LINK_JOINER, '--yes'])).exitCode).toBe(1);
    expect(await joiners(h)).toEqual([]);

    const approved = await h.run(['approve', id], person);
    expect(approved.err).toBe('');
    expect(await joiners(h)).toEqual([{ id: LINK_JOINER, settings: { region: 'eu' } }]);
    expect(keysHeld(h)).toBe(1);
    expect(approved.out).not.toContain(TYPED_KEY);
  });

  it('refuses what joins no meeting, and keeps the key of one that is already there', async () => {
    h = await meetingsHome();
    const add = (adapter: string) => h?.run(['meetings', 'joiners', 'add', SLUG, adapter], person);
    expect((await add('channel.phone-twilio'))?.err).toContain('not a way to join a meeting by its link');
    expect((await add('channel.test-phone'))?.err).toContain('not a way to join a meeting by its link');
    await h.addJoiner();
    expect((await add(LINK_JOINER))?.err).toContain('is already a joiner');
    expect(keysHeld(h)).toBe(1);
    // Two on one receptionist, and one of them on another: removing takes one key of one receptionist.
    await h.addJoiner(SPARE_JOINER);
    await h.addJoiner(LINK_JOINER, OTHER_SLUG);
    expect((await h.run(['meetings', 'joiners', 'remove', SLUG, LINK_JOINER])).exitCode).toBe(1);
    await h.must(['meetings', 'joiners', 'remove', SLUG, LINK_JOINER, '--yes']);
    expect((await joiners(h)).map(({ id }) => id)).toEqual([SPARE_JOINER]);
    expect((await joiners(h, OTHER_SLUG)).map(({ id }) => id)).toEqual([LINK_JOINER]);
    expect(keysHeld(h)).toBe(2);
  });

  it('takes a display on the desktop only from the terminal (PANT-3218)', async () => {
    h = await meetingsHome();
    const input = { slug: SLUG, adapter: LINK_JOINER, settings: { display: 'desktop' } };
    const asked = await h.api('meetings.joiners.add', input);
    expect(asked.status, JSON.stringify(asked.body)).toBe(202);
    const id = asked.body.data.pending_approval.id as string;
    // Approved at the terminal, it is still refused: the request came over the API.
    const approved = await h.run(['approve', id], person);
    expect(approved.err).toContain('chosen at the terminal only');
    expect(await joiners(h)).toEqual([]);
    expect(keysHeld(h)).toBe(0);
  });
});
