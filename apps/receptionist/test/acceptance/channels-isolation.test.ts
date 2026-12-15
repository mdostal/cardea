// C4.98: two receptionists of one install with the same person on the same platform and an agent with the
// same label. They share nothing, and what each listener serves is exactly what it should.
import { afterEach, describe, expect, it } from 'vitest';
import { openSystemStore } from '../../src/store/system-store.js';
import { slug as toSlug } from '../store/fixtures.js';
import {
  A2A,
  type ChannelsInstall,
  channelsInstall,
  memoryText,
  OTHER_SLUG,
  SLACK,
  SLUG,
  slackAccount,
  TELEGRAM,
  telegramAccount,
  thinking,
  until,
} from './channels-rig.js';

const SECRET = { [SLUG]: 'the garden plan', [OTHER_SLUG]: 'the harbour lease' } as const;
const DESKS = [SLUG, OTHER_SLUG] as const;

let c: ChannelsInstall | undefined;
afterEach(async () => {
  await c?.close();
  c = undefined;
});

describe('two receptionists of one install (C4.98)', () => {
  it('receptionists and listeners stay separate', async () => {
    c = await channelsInstall();
    const i = c;
    // Under D58, callers.shared_memory defaults to on; turn it off to test per-receptionist memory isolation.
    const sys = await openSystemStore(i.h.home);
    try {
      await sys.setInstallSetting('callers.shared_memory', 'false', { surface: 'cli' });
    } finally {
      await sys.close();
    }
    const model = thinking((said) => ({ say: `Noted, ${said.slice(0, 12)}. What else?`, action: null }));
    i.h.script(model);
    // The second one was added with no model; the scripted one needs no key.
    const adapter = {
      slug: toSlug(OTHER_SLUG),
      capability: 'llm',
      adapter: 'llm.openai',
      settings: { model: 'gpt-5.4-mini' },
    };
    const chosen = await i.h.services.setAdapter(i.h.home, adapter, {
      actor: 'operator',
      via: 'cli',
      confirmedVia: 'prompt',
    });
    expect(chosen).toMatchObject({ ok: true });
    for (const name of DESKS) {
      for (const id of [SLACK, TELEGRAM, A2A]) {
        await i.connect(id, name);
        await i.serveGuests(id, name);
      }
    }
    const peers = { [SLUG]: await i.peer('Same label', SLUG), [OTHER_SLUG]: await i.peer('Same label', OTHER_SLUG) };

    // Each person and each agent tells each receptionist something, then comes back and asks.
    const people = [slackAccount(), telegramAccount()];
    for (const name of DESKS) {
      for (const who of people) await i.write(who, `Remember ${SECRET[name]}.`, name);
      const { contextId } = await i.ask(peers[name], `Remember ${SECRET[name]}.`, undefined, name);
      await i.rpc(peers[name].token, 'tasks/cancel', { id: contextId }, name);
      for (const row of await i.live(name)) {
        expect((await i.confirmed('calls.live.end', { slug: name, session_id: row.session_id })).status).toBe(200);
      }
      await until(async () => (await i.live(name)).length === 0);
    }
    const asked = model.turns.length;
    for (const name of DESKS) {
      const from = model.turns.length;
      for (const who of people) await i.write(who, 'What did I tell you?', name);
      await i.ask(peers[name], 'What did I tell you?', undefined, name);
      const known = model.turns.slice(from).map(memoryText);
      expect(known).toHaveLength(3);
      const other = name === SLUG ? OTHER_SLUG : SLUG;
      for (const memory of known) {
        expect(memory).toContain(SECRET[name]);
        expect(memory).not.toContain(SECRET[other]);
      }
    }
    expect(model.turns.length).toBe(asked + 6);

    // D58: one contact identity per install — the same Slack and Telegram accounts have the same
    // contact id at both receptionists of one install, while each A2A peer has its own peer id.
    const contacts = (name: string) =>
      new Set(
        i.events.flatMap((e) => (e.receptionist === name && e.type === 'session.started' ? [e.data.contactId] : [])),
      );
    const [first, second] = [contacts(SLUG), contacts(OTHER_SLUG)];
    expect([first.size, second.size]).toEqual([3, 3]);
    expect([...first].filter((id) => second.has(id))).toHaveLength(2);

    // A token is good at its own receptionist only.
    expect((await i.rpc(peers[SLUG].token, 'message/send', {}, OTHER_SLUG)).status).toBe(401);

    // The public listener serves the routes that were bound and nothing else of these channels.
    const cards = await Promise.all(
      DESKS.map(async (name) => (await i.api('a2a.peers.list', { slug: name })).body.data.card as string),
    );
    expect(new Set(cards).size).toBe(2);
    const status = async (url: string, method = 'GET') =>
      (await fetch(url, { method, ...(method === 'POST' ? { body: '{}' } : {}) })).status;
    for (const card of cards) {
      const path = new URL(card).pathname;
      const base = path.slice(0, -'agent-card'.length);
      expect(await status(`${i.publicUrl}${path}`)).toBe(200);
      expect(await status(`${i.publicUrl}${base}a2a`, 'POST')).toBe(401);
      // Slack and Telegram connect outwards: neither has a way in.
      for (const rest of ['events', 'inbound', 'telegram', 'slack', '']) {
        expect(await status(`${i.publicUrl}${base}${rest}`, 'POST'), rest).toBe(404);
      }
      for (const at of [path, `${base}a2a`]) {
        expect(await status(`${i.operatorUrl}${at}`), at).toBe(404);
        expect(await status(`${i.operatorUrl}${at}`, 'POST'), at).toBe(404);
      }
    }
    for (const root of ['/.well-known/agent-card.json', '/.well-known/agent.json', '/a2a', '/a2a/v1', '/api/v1/a2a']) {
      expect(await status(`${i.publicUrl}${root}`), root).toBe(404);
      expect(await status(`${i.operatorUrl}${root}`), root).toBe(404);
    }
    const bound = await i.bindings();
    expect(bound.map(({ receptionist, adapterId }) => `${receptionist} ${adapterId}`).sort()).toEqual(
      [`${OTHER_SLUG} ${A2A}`, `${SLUG} ${A2A}`, `${SLUG} channel.phone-twilio`].sort(),
    );
  });
});
