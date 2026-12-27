// PANT-2312: what a browser signed in with a pairing code can do against the service `cardea start`
// runs, over its real HTTP listener, and what it is refused. The browser gets the operations its
// screens call (src/control/ui/browser-operations.ts) and nothing else.
import { readFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { BROWSER_OPERATIONS } from '../../src/control/ui/browser-operations.js';
import { revokeUiSession, secretsPath } from '../../src/home/token.js';
import { operations } from '../../src/operations/index.js';
import { openSystemStore } from '../../src/store/system-store.js';
import { type SignedInBrowser, signInBrowser } from '../support/browser-session.js';
import { waitFor } from '../support/fake-carrier-net.js';
import { SLUG } from '../support/fake-providers.js';
import { type LivePhone, livePhone, OTHER_SLUG, sayAll, until } from '../support/live-phone.js';

let phone: LivePhone | undefined;
afterEach(async () => {
  await phone?.close();
  phone = undefined;
});

async function service(opts?: Parameters<typeof livePhone>[0]): Promise<LivePhone> {
  phone = await livePhone(opts);
  return phone;
}

async function liveCall(p: LivePhone) {
  const call = await p.carrier.call();
  const relay = await call.connect();
  await waitFor(() => relay.isOpen());
  await until(async () => (await p.live()).length === 1);
  const id = (await p.live())[0]?.session_id ?? '';
  return { call, relay, id, input: { slug: SLUG, session_id: id } };
}

const pending = async (browser: SignedInBrowser) =>
  (await browser.call('approvals.list')).body.data.approvals as { id: string; operation: string; surface: string }[];

/** Reads an open stream until `check` holds for what has arrived, then stops reading. */
async function readUntil(response: Response, check: (text: string) => boolean): Promise<string> {
  const reader = (response.body as ReadableStream<Uint8Array>).getReader();
  const decoder = new TextDecoder();
  let text = '';
  while (!check(text)) {
    const { value, done } = await reader.read();
    if (done) break;
    text += decoder.decode(value, { stream: true });
  }
  await reader.cancel();
  return text;
}

describe('a browser signed in with a pairing code', () => {
  it('reads what its screens show: receptionists, calls, messages, settings, the wizard and approvals', async () => {
    const p = await service();
    const { call, relay, id } = await liveCall(p);
    p.h.script([{ say: 'Thank you, Riley.', action: null }]);
    await sayAll(relay, ['Hello, this is Riley Sample.']);
    const browser = await signInBrowser(p);

    const list = await browser.call('receptionist.list');
    expect(list.status).toBe(200);
    expect(list.body.data.receptionists.map((r: { slug: string }) => r.slug).sort()).toEqual([OTHER_SLUG, SLUG].sort());

    const live = await browser.call('calls.live.list', { slug: SLUG });
    expect(live.body.data.sessions[0]).toMatchObject({ session_id: id, takeover_mode: 'model' });
    const events = await browser.call('calls.events', { slug: SLUG, session_id: id });
    expect(events.status).toBe(200);
    // What the caller said comes back only as marked data.
    expect(JSON.stringify(events.body.data)).not.toContain('Riley');
    expect(JSON.stringify(events.body.untrusted)).toContain('Riley Sample');

    await call.hangUp();
    await until(async () => (await browser.call('calls.list', { slug: SLUG })).body.data.calls.length === 1);
    const shown = await browser.call('calls.show', { slug: SLUG, id });
    expect(shown.status).toBe(200);
    expect(shown.body.data.call.sensitive_withheld).toBe(false);
    expect((await browser.call('channels.list', { slug: SLUG })).status).toBe(200);
    expect((await browser.call('messages.list', { slug: SLUG })).status).toBe(200);

    expect((await browser.call('settings.show', { slug: SLUG })).body.data.receptionist).toBe(SLUG);
    expect((await browser.call('settings.install.show')).status).toBe(200);
    const step = await browser.call('wizard.next', { slug: SLUG, capability: 'llm', answers: {} });
    expect(step.status).toBe(200);
    expect(await pending(browser)).toEqual([]);
    expect((await browser.call('talk.voice', { slug: SLUG })).status).toBe(200);
    expect((await browser.call('ui.sessions.list')).body.data.sessions[0].id).toBe(browser.id);
  });

  it('only counts knowledge for the paired receptionist without disclosing entries (PANT-3518)', async () => {
    const p = await service();
    const browser = await signInBrowser(p, '--receptionist', SLUG);
    const input = { slug: SLUG };
    expect((await browser.call('knowledge.list', input)).body.data).toEqual({ count: 0 });
    const added = await p.confirmed('knowledge.add', {
      ...input,
      kind: 'info',
      title: 'Workshop hours',
      body: 'We open at nine.',
    });
    expect(added.status).toBe(200);
    const listed = await browser.call('knowledge.list', input);
    expect(listed.status).toBe(200);
    expect(listed.body).toEqual({ data: { count: 1 }, untrusted: {} });
    expect((await browser.call('knowledge.list', { ...input, public: false })).status).toBe(400);
    expect((await browser.call('knowledge.list', { slug: OTHER_SLUG })).status).toBe(403);
    expect((await p.api('knowledge.list', input)).body.data.entries).toHaveLength(1);
  });

  it('follows the event stream of a live call and steers the call', async () => {
    const p = await service();
    const { call, relay, id, input } = await liveCall(p);
    const browser = await signInBrowser(p);
    const stream = await browser.stream(SLUG);
    expect(stream.status).toBe(200);

    // Take needs its exact confirmation; nothing happens without it.
    const asked = await browser.call('calls.live.take', input);
    expect(asked.status).toBe(409);
    expect(asked.body.error).toEqual({
      code: 'confirm_required',
      message: 'Confirmation required',
      confirm: `Take live call ${id} of ${SLUG}? The receptionist stops answering until you release it.`,
    });
    expect((await browser.call('calls.live.take', { ...input, confirm: 'yes' })).status).toBe(409);
    expect((await p.live())[0]?.takeover_mode).toBe('model');

    expect((await browser.confirmed('calls.live.take', input)).body.data).toEqual({ session_id: id, mode: 'operator' });
    expect((await browser.call('calls.live.say', { ...input, line: 'Robin here, good morning.' })).status).toBe(200);
    expect(relay.texts().at(-1)?.token).toBe('Robin here, good morning.');
    // The stream names the browser session that holds the conversation, which is how a page knows it is its own.
    const text = await readUntil(stream, (t) => t.includes('Robin here'));
    expect(text).toContain('event: takeover.state');
    expect(text).toContain(`"operatorSessionId":"${browser.id}"`);

    // A second browser is told who is first, and may still release and end.
    const second = await signInBrowser(p);
    const refused = await second.confirmed('calls.live.take', input);
    expect(refused.status).toBe(400);
    expect(refused.body.error.message).toMatch(/^already_taken: /);
    expect((await second.call('calls.live.release', input)).body.data.mode).toBe('model');
    expect((await browser.confirmed('calls.live.forward', input)).body.data.target_id).toBe('operator');
    await waitFor(() => !relay.isOpen());
    await call.sessionEnded();
    expect((await call.operator({ kind: 'accept' })).bridged).toBe(true);
    await call.bridgedCallEnds();
  });

  it('stops and starts the recording of a live call, each with its exact confirmation', async () => {
    const p = await service();
    const { call, id, input } = await liveCall(p);
    const browser = await signInBrowser(p);
    for (const [name, confirm, state] of [
      [
        'calls.recording.stop',
        `Stop recording live call ${id} of ${SLUG}? Nothing said after this is kept unless you start recording again.`,
        'stopped',
      ],
      [
        'calls.recording.start',
        `Start recording live call ${id} of ${SLUG}? The caller hears the recording announcement first.`,
        'recording',
      ],
    ] as const) {
      const asked = await browser.call(name, input);
      expect(asked.status, name).toBe(409);
      expect(asked.body.error.confirm, name).toBe(confirm);
      expect((await p.live())[0]?.recording_state, name).not.toBe(state);
      expect((await browser.call(name, { ...input, confirm })).status, name).toBe(200);
      expect((await p.live())[0]?.recording_state, name).toBe(state);
    }
    await call.hangUp();
  });

  it('is refused every operation no screen uses, with nothing done', async () => {
    const p = await service();
    const { relay } = await liveCall(p);
    const browser = await signInBrowser(p);
    const secrets = readFileSync(secretsPath(p.h.home), 'utf8');
    const inputs: Record<string, object> = {
      'receptionist.restore': { from: '/nonexistent' },
      'adapters.list': {},
      'adapters.show': { adapter: 'secrets.local' },
      'adapters.check': { slug: SLUG, capability: 'secrets' },
      'scenario.apply': { scenario: 'brand: Example\nreceptionists: [{slug: front, levels: [public]}]' },
      'setup.apply': { slug: SLUG, answers: {} },
      'settings.adapter': { slug: SLUG, capability: 'memory', adapter: 'none' },
      'doctor.run': {},
      'setup.chrome': {},
      'token.rotate': { confirm: 'rotate the operator token' },
      'trust.promote': { slug: SLUG, route: 'request_context_first', kind: 'text' },
      'numbers.buy': { slug: SLUG, number: '+14155550100' },
      'tunnel.status': {},
      'where.pack': { to: '/nonexistent' },
      'where.unpack': { from: '/nonexistent' },
      'where.answer': {},
      'operator_address.get': {},
      'operator_address.set': { provider: 'none' },
      'host.quote': {},
      'host.rent': { slug: SLUG, monthlyUsd: '10.00' },
      'host.inspect': { service: 'vps-test.vps.ovh.us' },
      'host.release': { service: 'vps-test.vps.ovh.us' },
      'where.show': {},
      'where.service.install': {},
      'where.service.remove': {},
      'where.move': { slug: SLUG, host: 'server.example.org' },
      'where.receive': { from: '/nonexistent' },
      'update.check': {},
      'update.apply': {},
      'update.mode': { mode: 'auto' },
      'update.window': { minutes: 30 },
      'update.source': { source: 'github:example/cardea' },
      'update.send': { host: 'server.example.org' },
      'update.quiet': {},
      'update.pending': {},
      'update.migrate': {},
      'update.auto': {},
    };
    // The call card reads the signed-in receptionist's knowledge to show an empty-state hint.
    expect((await browser.call('knowledge.list', { slug: SLUG })).status).toBe(200);
    const closed = operations.operations.filter((op) => op.surfaces.api && BROWSER_OPERATIONS[op.name] === undefined);
    expect(closed.map((op) => op.name).sort()).toEqual([
      'a2a.peers.add',
      'a2a.peers.list',
      'a2a.peers.remove',
      'a2a.peers.rotate',
      'adapters.check',
      'adapters.list',
      'adapters.show',
      // Assistants (PANT-3333): the Roles and Characters screens read them but do not store or remove one.
      'assistants.remove',
      'booking.reschedule',
      // Daily brief (PANT-3340): set and sent at the terminal, CLI, API or MCP; no screen yet.
      'brief.daily.send',
      'brief.daily.set',
      'brief.daily.show',
      'brief.refresh',
      'brief.show',
      'calls.improve',
      'calls.improve.accept',
      'calls.improve.apply',
      'calls.improve.list',
      'calls.improve.undo',
      'calls.items',
      'channels.audience',
      'channels.connect',
      'channels.disconnect',
      'character.remove',
      'character.starters',
      'character.validate',
      'contacts.add',
      'contacts.find',
      'contacts.forget',
      'contacts.identities.link',
      'contacts.identities.list',
      'contacts.identities.unlink',
      'contacts.import',
      'contacts.levels.set',
      'contacts.link',
      'contacts.show',
      'contacts.sink.propose',
      'contacts.sink.show',
      // The install desk (PANT-3239, PANT-3240) is on the CLI, API and MCP; the Inbox shows its backlog (S13.19).
      'desk.connection.configure',
      'desk.connection.show',
      'desk.intake',
      'desk.item.show',
      'desk.paste',
      'desk.rules.set',
      'desk.rules.show',
      'desk.screen.resolve',
      'dispatch.cancel',
      'dispatch.list',
      'dispatch.one_pager',
      'dispatch.show',
      'dispatch.submit',
      'dispatch.webhook.clear',
      'dispatch.webhook.set',
      'dispatch.webhook.show',
      'dispatch.work',
      'dm.configure',
      'dm.intake',
      'doctor.fix',
      'doctor.run',
      'handover.in',
      'handover.out',
      'handover.show',
      'host.inspect',
      'host.release',
      'host.rent',
      // The pre-call cheatsheet (PANT-2946) is on the CLI, API and MCP; the Inbox cards show it later (S13.12).
      'inbound.cheatsheet',
      // The setup interview (PANT-3289) is on the CLI, API and MCP; the review screen comes with S16-10.
      'intake.draft',
      // The rehearsal and the setup page lines (PANT-3292) are on the CLI, API and MCP; no screen shows them yet.
      'intake.rehearse',
      'intake.remove',
      'intake.ways',
      'knowledge.approve',
      'knowledge.draft',
      'knowledge.drafts',
      'knowledge.import',
      'knowledge.public',
      'knowledge.search',
      'knowledge.show',
      'knowledge.update',
      'meetings.assistant',
      'meetings.chat.live',
      'meetings.companion.room_line.approve',
      'meetings.contacts.approve',
      'meetings.contacts.edit',
      'meetings.contacts.extract',
      'meetings.contacts.list',
      'meetings.contacts.reject',
      'meetings.followup.build',
      'meetings.intro.approve',
      'meetings.intro.decline',
      'meetings.joiners.remove',
      'meetings.joiners.sign_in',
      'meetings.joiners.status',
      'meetings.mode',
      // One meeting's research override (PANT-3342) is on the CLI, API and MCP.
      'meetings.research',
      'meetings.test_call',
      'meetings.test_call.correct',
      'meetings.test_call.result',
      'meetings.test_calls',
      'memory.account.import',
      'memory.account.set',
      'memory.account.show',
      'memory.cards.build',
      'memory.export',
      'memory.move',
      'numbers.assign',
      'numbers.assistant',
      'numbers.bind',
      'numbers.buy',
      'numbers.existing.add',
      'numbers.existing.list',
      'numbers.existing.retire',
      'numbers.existing.verify',
      'numbers.name_lookup',
      'numbers.release',
      'numbers.search',
      'operator.call.show',
      'operator.call.start',
      'operator.update.set',
      'outcomes.add',
      'outcomes.list',
      'outreach.mark',
      'outreach.unmark',
      // The phone agent page is PANT-3646; until then the browser cannot publish or remove one.
      'phone_agent.publish',
      'phone_agent.remove',
      'phone_agent.show',
      'policy.import',
      'policy.show',
      'quarantine.list',
      'quarantine.show',
      'receptionist.release',
      'receptionist.remove',
      'receptionist.restore',
      'retention.run',
      'roles.templates',
      'room_sound.add',
      'room_sound.set',
      'room_sound.show',
      'scenario.apply',
      'settings.adapter',
      'setup.apply',
      'setup.chrome',
      'setup.overview',
      'storage.backup',
      'storage.backups',
      'storage.connect',
      'threads.owner.show',
      'token.rotate',
      'trust.promote',
      'tunnel.status',
      'update.auto',
      'update.migrate',
      'update.mode',
      'update.quiet',
      'update.send',
      'update.source',
      'update.window',
      'usage.list',
      'value.rating.get',
      // Moving a whole install (PANT-2886): the page shows the commands, a person types them.
      'where.answer',
      'where.pack',
      'where.receive',
      'where.service.remove',
      'where.unpack',
      'wizard.stack',
    ]);
    // The exclusion list now fills a 120-request token bucket. Use two equally scoped sessions.
    const other = await signInBrowser(p);
    for (const [index, op] of closed.entries()) {
      const answer = await (index % 2 === 0 ? browser : other).confirmed(op.name, inputs[op.name] ?? { slug: SLUG });
      expect(answer.status, op.name).toBe(403);
      expect(answer.body.error.code, op.name).toBe(op.scopes.includes('admin') ? 'approval_required' : 'forbidden');
    }
    // `init` and approving have no API form at all.
    for (const name of ['init', 'approve', 'approvals.approve', 'token.show']) {
      expect((await browser.call(name, { id: 'x' })).status, name).toBe(404);
    }
    // Nothing waits for approval, no token changed and the call still runs.
    expect(await pending(browser)).toEqual([]);
    expect(readFileSync(secretsPath(p.h.home), 'utf8')).toBe(secrets);
    expect(relay.isOpen()).toBe(true);
    expect((await p.live())[0]?.recording_state).toBe('recording');
  });

  it('can only ask for a change that needs approval: it answers 202 and changes nothing', async () => {
    const p = await service();
    const browser = await signInBrowser(p);
    const before = (await browser.call('settings.show', { slug: SLUG })).body.data;
    const install = (await browser.call('settings.install.show')).body.data;
    const roles = (await browser.call('roles.show')).body.data;

    for (const [name, input] of [
      // A pairing change that crosses no wall still only waits for a person (PANT-3388).
      ['roles.assign', { role: SLUG, audience: 'outside', default_assistant: SLUG, allowed: [], pick: 'one' }],
      ['settings.set', { slug: OTHER_SLUG, key: 'response_rules.may_respond', value: 'true' }],
      ['settings.set', { slug: SLUG, key: 'recording.audio_default', value: 'false' }],
      ['settings.install.set', { key: 'public_base_url', value: 'https://calls.example.com' }],
      ['settings.wizard', { slug: SLUG, capability: 'memory', 'adapters.memory': 'none' }],
    ] as const) {
      const answer = await browser.call(name, input);
      expect(answer.status, name).toBe(202);
      expect(answer.body.data.pending_approval.id, name).toBeTruthy();
      // Sending a confirmation, even the described change word for word, does not carry it out: it
      // waits all the same, or is refused by an operation that takes none.
      const confirm = answer.body.data.pending_approval.summary as string;
      expect([202, 400], name).toContain((await browser.call(name, { ...input, confirm })).status);
    }
    const waiting = await pending(browser);
    expect(waiting.map((a) => a.operation).sort()).toEqual([
      'roles.assign',
      'settings.install.set',
      'settings.set',
      'settings.set',
      'settings.wizard',
    ]);
    // Reading an approval is all there is: no operation takes its id.
    for (const { id } of waiting) {
      expect((await browser.call('approve', { id })).status).toBe(404);
      expect((await browser.call('approvals.approve', { id })).status).toBe(404);
    }
    expect((await browser.call('settings.show', { slug: SLUG })).body.data).toEqual(before);
    expect((await browser.call('settings.install.show')).body.data).toEqual(install);
    expect((await browser.call('roles.show')).body.data).toEqual(roles);
    expect(roles.roles.map((r: { role: string }) => r.role)).toContain(SLUG);
    expect((await browser.call('assistants.compare', { role: SLUG })).status).toBe(200);
    // The terminal shows the same list.
    const listed = JSON.parse((await p.h.run(['approvals', 'list', '--json'])).out) as { approvals: unknown[] };
    expect(listed.approvals).toEqual((await browser.call('approvals.list')).body.data.approvals);
  });

  it('never takes a protected value, inline or as a file path, and never repeats one', async () => {
    const p = await service();
    const browser = await signInBrowser(p);
    const value = 'SENTINEL-FROM-A-BROWSER-0000';
    const add = { slug: 'third-desk', brand: 'Third Desk', blurb: 'Third.', 'recording.audio_default': false };
    for (const [name, input] of [
      ['receptionist.add', { ...add, 'adapters.llm': 'llm.openai', 'llm.openai.API_KEY': value }],
      ['receptionist.add', { ...add, 'adapters.llm': 'llm.openai', 'llm.openai.API_KEY_FILE': `/etc/${value}` }],
      ['settings.wizard', { slug: SLUG, capability: 'llm', 'llm.openai.API_KEY': value }],
      ['settings.wizard', { slug: SLUG, capability: 'llm', 'llm.openai.API_KEY_FILE': `/etc/${value}` }],
      ['wizard.next', { slug: SLUG, capability: 'llm', answers: { 'llm.openai.API_KEY': value } }],
    ] as const) {
      const answer = await browser.confirmed(name, input);
      expect(answer.status, name).toBe(400);
      expect(JSON.stringify(answer.body), name).not.toContain(value);
    }
    expect(await pending(browser)).toEqual([]);
    expect((await browser.call('receptionist.list')).body.data.receptionists).toHaveLength(2);
    const store = await openSystemStore(p.h.home);
    try {
      expect(JSON.stringify(await store.listSystemAudit())).not.toContain(value);
    } finally {
      await store.close();
    }
    expect(p.h.printed()).not.toContain(value);
    // And none comes back: not from the settings, not from its own session record.
    const settings = JSON.stringify((await browser.call('settings.show', { slug: SLUG })).body);
    expect(settings).not.toContain('SENTINEL');
    expect(JSON.stringify((await browser.call('ui.sessions.list')).body)).not.toContain(browser.token);
  });

  it('reaches only the receptionists it was paired for', async () => {
    const p = await service();
    const { id, relay } = await liveCall(p);
    const browser = await signInBrowser(p, '--receptionist', OTHER_SLUG);
    const other = { slug: SLUG, session_id: id };

    const list = await browser.call('receptionist.list');
    expect(list.body.data.receptionists.map((r: { slug: string }) => r.slug)).toEqual([OTHER_SLUG]);
    const status = await fetch(`${p.operatorUrl}/api/v1/status`, { headers: browser.headers });
    expect(((await status.json()) as { receptionists: { slug: string }[] }).receptionists.map((r) => r.slug)).toEqual([
      OTHER_SLUG,
    ]);
    for (const [name, input] of [
      ['calls.live.list', { slug: SLUG }],
      ['calls.live.say', { ...other, line: 'Hello.' }],
      ['calls.live.take', other],
      ['calls.live.release', other],
      ['calls.live.forward', other],
      ['calls.live.end', other],
      ['calls.recording.stop', other],
      ['calls.recording.start', other],
      ['calls.list', { slug: SLUG }],
      ['calls.show', { slug: SLUG, id }],
      ['calls.events', other],
      ['channels.list', { slug: SLUG }],
      ['messages.list', { slug: SLUG }],
      ['messages.show', { slug: SLUG, id: 'm1' }],
      ['messages.mark_read', { slug: SLUG, id: 'm1' }],
      ['settings.show', { slug: SLUG }],
      ['settings.set', { slug: SLUG, key: 'type', value: 'x' }],
      ['settings.set', { slug: SLUG, key: 'level', value: 'responding' }],
      ['settings.wizard', { slug: SLUG, capability: 'memory' }],
      ['wizard.next', { slug: SLUG, answers: {} }],
      ['wizard.next', { answers: { slug: SLUG } }],
      ['talk.start', { slug: SLUG }],
      ['talk.voice', { slug: SLUG }],
      // It does not reach every receptionist of the install, so it adds none.
      ['receptionist.add', { slug: 'third-desk', brand: 'Third', blurb: 'Third.', 'recording.audio_default': false }],
      // Nor does it see the install desk backlog or its report, not even the counts (S13.19).
      ['desk.backlog.list', {}],
      ['desk.backlog.list', { waiting: true }],
      ['desk.backlog.report', {}],
      ['desk.backlog.report', { day: '2026-01-01', category: 'scam' }],
    ] as const) {
      const answer = await browser.confirmed(name, input);
      expect(answer.status, `${name} ${JSON.stringify(input)}`).toBe(403);
    }
    expect((await browser.stream(SLUG)).status).toBe(403);
    expect((await browser.call('calls.list', { slug: OTHER_SLUG })).status).toBe(200);
    expect(relay.isOpen()).toBe(true);

    // A change waiting for the other receptionist is not shown to it.
    await p.api('settings.set', { slug: SLUG, key: 'recording.audio_default', value: 'false' });
    expect(await pending(browser)).toEqual([]);
    expect(await pending(await signInBrowser(p))).toHaveLength(1);
  });

  it('a session that reaches every receptionist can add one, and then reaches it too', async () => {
    const p = await service();
    const browser = await signInBrowser(p);
    const added = await browser.confirmed('receptionist.add', {
      slug: 'third-desk',
      brand: 'Third Desk',
      blurb: 'Third.',
      'recording.audio_default': false,
    });
    expect(added.status, JSON.stringify(added.body)).toBe(200);
    expect((await browser.call('settings.show', { slug: 'third-desk' })).status).toBe(200);
    // Another browser, paired before, does not gain it.
    const second = await signInBrowser(p, '--receptionist', SLUG);
    expect((await second.call('settings.show', { slug: 'third-desk' })).status).toBe(403);
  });

  it('a session that reaches every receptionist reads the install desk backlog and report; one for some does not (S13.19, D110)', async () => {
    const p = await service();
    const browser = await signInBrowser(p);
    const list = await browser.call('desk.backlog.list', { limit: 10 });
    expect(list.status, JSON.stringify(list.body)).toBe(200);
    expect(list.body.data).toEqual({ items: [], next: null });
    const report = await browser.call('desk.backlog.report', { day: '2026-01-01' });
    expect(report.status).toBe(200);
    expect(report.body.data.totals).toEqual({
      items: 0,
      categories: { scam: 0, lead: 0, reverse_call_check: 0, other: 0, unrouted: 0 },
      waiting: 0,
    });
    const scoped = await signInBrowser(p, '--receptionist', SLUG);
    for (const name of ['desk.backlog.list', 'desk.backlog.report'] as const) {
      const refused = await scoped.call(name, {});
      expect(refused.status, name).toBe(403);
      expect(refused.body.error.code).toBe('forbidden');
      expect(JSON.stringify(refused.body)).not.toMatch(/items|totals|waiting/);
    }
  });

  it('adds a receptionist with a model and browser voice: no key can come from here, so each waits for the terminal', async () => {
    const p = await service();
    const browser = await signInBrowser(p);
    const answers = {
      slug: 'voice-desk',
      brand: 'Voice Desk',
      blurb: '',
      'phone.skip': false,
      'reach.phone': false,
      'reach.browser_voice': true,
      'voice_runtime.livekit.stt_provider': 'openai',
      'voice_runtime.livekit.reuse_model_for_speech': false,
      'voice_runtime.livekit.fetch_server': true,
      'where.skip': false,
      'adapters.llm': 'llm.google',
      'recording.audio_default': false,
    };
    const next = await browser.call('wizard.next', { answers });
    expect(next.body.data.steps.map((step: { id: string }) => step.id)).toContain('voice_runtime.livekit.speech_key');
    const added = await browser.confirmed('receptionist.add', answers);
    expect(added.status, JSON.stringify(added.body)).toBe(200);
    const shown = await browser.call('settings.show', { slug: 'voice-desk' });
    expect(JSON.stringify(shown.body.data)).toContain('llm.google');

    // An answer that stops the setup is named, not "invalid input".
    const stopped = await browser.confirmed('receptionist.add', {
      ...answers,
      slug: 'stopped-desk',
      'voice_runtime.livekit.fetch_server': false,
    });
    expect(stopped.status).toBe(400);
    expect(JSON.stringify(stopped.body)).toContain('Setup stopped at voice_runtime.livekit.server_binary');
  });

  it('keeps the origin, host and JSON guards on every operation and on the stream', async () => {
    const p = await service();
    const { relay, input } = await liveCall(p);
    const browser = await signInBrowser(p);
    const names = Object.keys(BROWSER_OPERATIONS);
    for (const name of names) {
      for (const headers of [{ origin: 'https://evil.example' }, { 'sec-fetch-site': 'cross-site' }]) {
        expect((await browser.call(name, input, headers)).status, name).toBe(403);
      }
      expect((await browser.call(name, input, { 'content-type': 'text/plain' })).status, name).toBe(415);
    }
    expect((await browser.call('calls.live.end', input, { authorization: undefined })).status).toBe(401);
    expect((await browser.stream(SLUG, { origin: 'https://evil.example' })).status).toBe(403);
    expect((await browser.stream(SLUG, { 'sec-fetch-site': 'cross-site' })).status).toBe(403);
    expect((await browser.stream(SLUG, { authorization: undefined })).status).toBe(401);
    // A name that only resolves to this machine (DNS rebinding); fetch cannot set Host, so plain HTTP.
    const { hostname, port } = new URL(p.operatorUrl);
    const rebound = await new Promise<number | undefined>((resolve, reject) => {
      const req = httpRequest(
        {
          hostname,
          port,
          method: 'POST',
          path: '/api/v1/operations/calls.live.end',
          headers: { ...browser.headers, host: 'evil.example' },
        },
        (response) => {
          response.resume();
          resolve(response.statusCode);
        },
      );
      req.on('error', reject);
      req.end(JSON.stringify(input));
    });
    expect(rebound).toBe(403);
    expect(relay.isOpen()).toBe(true);
  });

  it('has no way in on the public listener or over MCP', async () => {
    const p = await service({ env: { CARDEA_MCP_HTTP: '1' } });
    const browser = await signInBrowser(p);
    for (const path of ['/api/v1/operations/receptionist.list', '/api/v1/ui/session', '/mcp']) {
      const answer = await fetch(`${p.publicUrl}${path}`, { method: 'POST', headers: browser.headers, body: '{}' });
      expect(answer.status, path).toBe(404);
    }
    const stream = await fetch(`${p.publicUrl}/api/v1/events/stream?slug=${SLUG}`, { headers: browser.headers });
    expect(stream.status).toBe(404);
    const mcp = await fetch(`${p.operatorUrl}/mcp`, {
      method: 'POST',
      headers: { ...browser.headers, accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(mcp.status).toBe(403);
  });

  it('a signed-out browser is refused on its next request, and its open stream ends', async () => {
    const p = await service();
    const { input } = await liveCall(p);
    const browser = await signInBrowser(p);
    const stream = await browser.stream(SLUG);
    expect(stream.status).toBe(200);
    revokeUiSession(p.h.home, browser.id);
    const from = Date.now();
    expect((await browser.confirmed('calls.live.end', input)).status).toBe(401);
    expect((await browser.stream(SLUG)).status).toBe(401);
    await readUntil(stream, () => false);
    expect(Date.now() - from).toBeLessThan(8_000);
  });
});
