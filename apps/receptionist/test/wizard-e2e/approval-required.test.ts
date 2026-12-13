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
import { apiClient, mcpClient } from '../support/control-clients.js';
import {
  CARRIER_SID,
  CARRIER_TOKEN,
  type FakeInstall,
  fakeInstall,
  fullAnswers,
  MODEL_KEY,
  SLUG,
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
    install = fakeInstall({ twilio: { errors: { 'incoming.create': { status: 503 } } } });
    const h = install;
    expect((await h.run(['init', '--answers', h.answersFile()])).err).toBe('');
    h.twilio.setError('incoming.create', undefined);
    const before = carrierChanges(h).length;
    const requests = h.twilio.requests.length;

    const operation = operations.get('settings.wizard');
    expect(operation?.confirm?.scriptable).toBe(false);
    const deps = { home: h.home, services: h.services };
    const api = apiClient(deps, ADMIN);
    const mcp = mcpClient(deps, ADMIN);
    const input = { slug: SLUG, section: 'phone' };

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
});
