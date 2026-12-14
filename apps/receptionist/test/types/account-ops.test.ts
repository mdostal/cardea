// M5.96: `memory.account.set`, `memory.account.show`, and `memory.account.import` resolve phone
// numbers through `contactIdFor` across spellings, return show values in the `untrusted` field,
// and create pending approvals for set and import over the API path.
import { describe, expect, it } from 'vitest';
import { createApiPlugin } from '../../src/control/api/plugin.js';
import { createTerminalApprovals } from '../../src/control/approvals/terminal.js';
import { openAccountMemory } from '../../src/core/account-memory.js';
import { createOperatorServer } from '../../src/http/operator.js';
import { operations } from '../../src/operations/index.js';
import { bearer, captureLogger, TOKEN } from '../http/support.js';
import { onCleanup, settingsHome } from '../settings/helpers.js';

const person = { confirm: async () => true };

describe('M5.96 memory.account operations', () => {
  it('account commands resolve the number and keep parity', async () => {
    const h = await settingsHome();
    expect((await h.run(['settings', 'set', 'studio', 'type', 'internal-call-centre'], person)).err).toBe('');
    expect(
      (
        await h.run(
          [
            'settings',
            'rules',
            'set',
            'studio',
            'accounts',
            '--min-assurance',
            'carrier_attested',
            '--fields',
            'plan',
          ],
          person,
        )
      ).err,
    ).toBe('');

    // Verify all three operations exist in the registry with expected scopes.
    expect(operations.get('memory.account.set')?.scopes).toEqual(['write']);
    expect(operations.get('memory.account.show')?.scopes).toEqual(['read_sensitive']);
    expect(operations.get('memory.account.import')?.scopes).toEqual(['write']);

    // Set using one phone spelling, show using another spelling.
    expect(
      (await h.run(['memory', 'account', 'set', 'studio', '--phone', '+1 (555) 010-1', 'plan', 'Pro'], person)).err,
    ).toBe('');

    const deps = {
      home: h.home,
      services: {
        ...h.service,
        accountMemory: (home: typeof h.home, slug: string) => openAccountMemory(h.mechanism, home, slug),
      } as never,
    };
    const approvals = createTerminalApprovals({ ...deps, ops: operations });
    const app = createOperatorServer({
      version: 'test',
      host: '127.0.0.1',
      port: 0,
      logger: captureLogger().log,
      api: { readToken: async () => TOKEN, listReceptionists: async () => [] },
      control: createApiPlugin(operations, { ...deps, approvals }),
    });
    await app.ready();
    onCleanup(() => app.close());

    // Show over API with a different spelling of the same number returns value in `untrusted`.
    const showRes = await app.inject({
      method: 'POST',
      url: '/api/v1/operations/memory.account.show',
      headers: bearer(TOKEN),
      payload: { slug: 'studio', phone: '+15550101' },
    });
    expect(showRes.statusCode).toBe(200);
    const showBody = showRes.json();
    expect(showBody.untrusted).toBeDefined();
    expect(JSON.stringify(showBody.untrusted)).toContain('Pro');

    // Set over API creates a pending approval (202).
    const setRes = await app.inject({
      method: 'POST',
      url: '/api/v1/operations/memory.account.set',
      headers: bearer(TOKEN),
      payload: { slug: 'studio', phone: '+15550101', key: 'plan', value: 'Enterprise' },
    });
    expect(setRes.statusCode).toBe(202);
    expect(setRes.json().data.pending_approval.id).toBeTruthy();

    // Import over API creates a pending approval (202).
    const importRes = await app.inject({
      method: 'POST',
      url: '/api/v1/operations/memory.account.import',
      headers: bearer(TOKEN),
      payload: {
        slug: 'studio',
        file: { name: 'accounts.csv', text: 'phone,key,value\n+15550101,plan,Team\n' },
        dry_run: false,
      },
    });
    expect(importRes.statusCode).toBe(202);
    expect(importRes.json().data.pending_approval.id).toBeTruthy();
  });
});
