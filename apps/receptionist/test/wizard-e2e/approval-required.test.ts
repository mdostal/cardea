// S1.126: buying a number and pointing a number's calls at this install are done by a person at the
// terminal. Through the operator API and the MCP surface the same operation changes nothing,
// whatever confirmation the call claims to carry, and a setup that arrives over a remote surface
// keeps what it asked for as pending instead of carrying it out. The CLI performs it after the
// person confirms.
//
// This build has no approvals queue yet (the operator API, MCP server and their pending approvals
// are a foundation story that is not on this branch), so a remote call is refused with the command
// to run at the terminal and the phone path stays pending; the test clients are the ones the
// control tests use at the seam this repo has.
import { Secret } from '@cardea/conversation';
import { afterEach, describe, expect, it } from 'vitest';
import { operations } from '../../src/operations/index.js';
import { isScriptable } from '../../src/operations/registry.js';
import { apiClient, mcpClient } from '../support/control-clients.js';
import { freePorts } from '../support/fake-livekit.js';
import {
  CARRIER_SID,
  CARRIER_TOKEN,
  type FakeInstall,
  fakeInstall,
  fullAnswers,
  MODEL_KEY,
  SLUG,
  SPEECH_KEY,
} from '../support/fake-providers.js';

let install: FakeInstall | undefined;
afterEach(async () => {
  await install?.close();
  install = undefined;
});

const ADMIN = { scopes: ['read', 'read_sensitive', 'write', 'admin'] as const };
const carrierChanges = (h: FakeInstall) => [...h.twilio.calls('incoming.create'), ...h.twilio.calls('incoming.update')];

describe('remote surfaces and the phone path (S1.126)', () => {
  it('remote clients cannot buy or bind', async () => {
    // A purchase that fails once leaves the phone path pending, with something left to buy.
    install = fakeInstall({
      env: { CARDEA_PORT: String(await freePorts(1)) },
      twilio: { errors: { 'incoming.create': { status: 503 } } },
    });
    const h = install;
    expect((await h.run(['init', '--answers', h.answersFile()])).err).toBe('');
    h.twilio.setError('incoming.create', undefined);
    const before = carrierChanges(h).length;
    const requests = h.twilio.requests.length;

    const operation = operations.get('settings.wizard');
    expect(operation?.confirm && isScriptable(operation.confirm, { slug: SLUG, capability: 'phone' })).toBe(false);
    const deps = { home: h.home, services: h.services };
    const api = apiClient(deps, ADMIN);
    const mcp = mcpClient(deps, ADMIN);
    const input = { slug: SLUG, capability: 'phone' };

    // Without a confirmation, and with one the client claims: refused, naming the terminal command.
    for (const call of [
      () => api.post('settings.wizard', input),
      () => api.post('settings.wizard', input, { confirmed: true }),
      () => mcp.callTool('settings.wizard', input),
      () => mcp.callTool('settings.wizard', input, { confirmed: true }),
    ]) {
      const answer = await call();
      expect(answer.status).toBe(400);
      expect(answer.error).toMatch(/confirm|terminal/);
      expect(answer.data).toBeUndefined();
    }
    const claimed = await api.post('settings.wizard', input, { confirmed: true });
    expect(claimed.error).toContain(`cardea settings wizard ${SLUG} phone`);
    expect(claimed.error).toContain('Nothing was changed');
    // A token without the admin scope does not get that far.
    expect((await apiClient(deps, { scopes: ['read', 'write'] }).post('settings.wizard', input)).status).toBe(403);

    // Nothing reached the carrier and the phone path is still pending.
    expect(h.twilio.requests).toHaveLength(requests);
    expect(carrierChanges(h)).toHaveLength(before);
    expect((await h.run(['doctor'])).exitCode).toBe(1);

    // A whole setup over a remote surface: the receptionist is made, the purchase is not.
    const answers = { ...fullAnswers(h.scratch), slug: 'second' } as Record<string, string | boolean>;
    for (const key of Object.keys(answers)) if (key.endsWith('_FILE')) delete answers[key];
    const added = await h.services.createReceptionist(h.home, {
      answers,
      secrets: new Map([
        ['llm.openai.API_KEY', Secret.of(MODEL_KEY)],
        ['voice_runtime.livekit.OPENAI_API_KEY', Secret.of(SPEECH_KEY)],
        ['numbers.twilio.ACCOUNT_SID', Secret.of(CARRIER_SID)],
        ['numbers.twilio.AUTH_TOKEN', Secret.of(CARRIER_TOKEN)],
      ]),
      by: { actor: 'operator', via: 'api' },
    });
    expect(added).toMatchObject({ ok: true, slug: 'second', phone: { state: 'pending' } });
    expect(JSON.stringify(added)).toContain('cardea settings wizard second phone');
    expect(h.twilio.requests).toHaveLength(requests);

    // At the terminal, after the person confirms, the CLI carries both out: one purchase each.
    for (const slug of [SLUG, 'second']) {
      const done = await h.run(['settings', 'wizard', slug, 'phone', '--json'], { confirm: true });
      expect(done.err).toBe('');
      expect(JSON.parse(done.out)).toMatchObject({ receptionist: slug, phone: 'ready' });
    }
    expect(h.twilio.calls('incoming.create')).toHaveLength(before + 2);
    expect((await h.run(['doctor'])).exitCode).toBe(0);
  });

  it('numbers.buy and numbers.bind change nothing remotely and run at the terminal once confirmed', async () => {
    // A purchase that fails once leaves the receptionist with no number and its phone path pending.
    install = fakeInstall({ twilio: { errors: { 'incoming.create': { status: 503 } } } });
    const h = install;
    expect((await h.run(['init', '--answers', h.answersFile()])).err).toBe('');
    h.twilio.setError('incoming.create', undefined);
    const before = carrierChanges(h).length;

    for (const name of ['numbers.buy', 'numbers.bind']) {
      expect(operations.get(name)?.confirm?.scriptable).toBe(false);
      expect(operations.get(name)?.scopes).toEqual(['admin']);
    }
    expect(operations.get('numbers.search')?.scopes).toEqual(['read']);
    expect(operations.get('tunnel.status')?.scopes).toEqual(['read']);

    // A read-only search is allowed remotely and buys nothing.
    const deps = { home: h.home, services: h.services };
    const api = apiClient(deps, ADMIN);
    const mcp = mcpClient(deps, ADMIN);
    const searched = await api.post('numbers.search', { slug: SLUG, area_code: '415' });
    expect(searched.status).toBe(200);
    const offers = (searched.data as { offers: { e164: string; monthly_price?: unknown }[] }).offers;
    expect(offers.length).toBeGreaterThan(0);
    const wanted = offers[0]?.e164 as string;
    const requests = h.twilio.requests.length;

    // Buying and binding over the API and MCP: refused, with or without a claimed confirmation.
    const remote = [
      ['numbers.buy', { slug: SLUG, number: wanted }, `cardea numbers buy ${SLUG}`],
      ['numbers.bind', { slug: SLUG }, `cardea numbers bind ${SLUG}`],
    ] as const;
    for (const [name, input, command] of remote) {
      for (const call of [
        () => api.post(name, input),
        () => api.post(name, input, { confirmed: true }),
        () => mcp.callTool(name, input),
        () => mcp.callTool(name, input, { confirmed: true }),
      ]) {
        const answer = await call();
        expect(answer.status).toBe(400);
        expect(answer.data).toBeUndefined();
      }
      const claimed = await mcp.callTool(name, input, { confirmed: true });
      expect(claimed.error).toContain(command);
      expect(claimed.error).toContain('Nothing was changed');
      expect((await apiClient(deps, { scopes: ['read', 'write'] }).post(name, input)).status).toBe(403);
    }
    expect(h.twilio.requests).toHaveLength(requests);
    expect(carrierChanges(h)).toHaveLength(before);

    // --yes is not a person at the terminal either.
    const scripted = await h.run(['numbers', 'buy', SLUG, wanted, '--yes', '--json']);
    expect(scripted.exitCode).not.toBe(0);
    expect(carrierChanges(h)).toHaveLength(before);

    // At the terminal, after the person confirms: one purchase, and a repeat keeps the number.
    const creates = h.twilio.calls('incoming.create').length;
    const bought = await h.run(['numbers', 'buy', SLUG, wanted, '--json'], { confirm: true });
    expect(bought.err).toBe('');
    expect(JSON.parse(bought.out)).toMatchObject({ receptionist: SLUG, number: wanted, how: 'bought' });
    const again = await h.run(['numbers', 'buy', SLUG, wanted, '--json'], { confirm: true });
    expect(JSON.parse(again.out)).toMatchObject({ how: 'kept' });
    // The one attempt init made failed at the carrier; the terminal adds exactly one purchase.
    expect(h.twilio.calls('incoming.create')).toHaveLength(creates + 1);

    // Bound by cardea start, since the quick tunnel has no address before it starts.
    const bound = await h.run(['numbers', 'bind', SLUG, '--json'], { confirm: true });
    expect(bound.err).toBe('');
    expect(JSON.parse(bound.out)).toMatchObject({ receptionist: SLUG, number: wanted, bound: 'at_start' });

    const tunnel = await h.run(['tunnel', 'status', '--json']);
    expect(JSON.parse(tunnel.out)).toMatchObject({ provider: 'cloudflared' });
  });
});
