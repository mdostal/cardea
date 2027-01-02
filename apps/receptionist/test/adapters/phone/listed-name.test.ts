// PANT-3641: Twilio's `CallerName` is read only from a request whose signature holds, cleaned to one capped line,
// and handed to the host as `listedName`. It changes nothing about who the caller is: assurance stays as the
// carrier's number check left it. A forged request carrying a name opens nothing. Fictional numbers only.
import { describe, expect, it } from 'vitest';
import { eventually, OTHER_AUTH_TOKEN } from '../../support/fake-carrier.js';
import { createStubHost } from '../../support/stub-host.js';
import { phoneRig } from './helpers.js';

describe('Twilio listed name (PANT-3641)', () => {
  it('carries the CallerName of a signed call as listedName, and refuses a forged one', async () => {
    const host = createStubHost({ replies: ['Hello.'] });
    const { carrier } = phoneRig({ host, settings: { maxConcurrentCalls: 20 } });
    const cases: Array<{ name: string; extra: Record<string, string>; listedName: string | undefined }> = [
      { name: 'listed', extra: { CallerName: 'EXAMPLE STUDIO' }, listedName: 'EXAMPLE STUDIO' },
      { name: 'control characters', extra: { CallerName: 'EXAMPLE\nSTUDIO\u0000' }, listedName: 'EXAMPLE STUDIO' },
      { name: 'the number itself', extra: { CallerName: '+13125550101' }, listedName: undefined },
      { name: 'placeholder', extra: { CallerName: 'UNKNOWN' }, listedName: undefined },
      { name: 'absent', extra: {}, listedName: undefined },
    ];
    for (const [index, c] of cases.entries()) {
      const call = await carrier.call({ extra: c.extra });
      await call.connect();
      await eventually(() => host.sessions.length === index + 1);
      const init = host.sessions[index]?.init;
      expect(init?.listedName, c.name).toBe(c.listedName);
      // A name never makes the caller anyone: no attestation here, so they stay claimed.
      expect(init?.contact.assurance, c.name).toBe('claimed');
    }

    const forged = await carrier.call({ extra: { CallerName: 'EXAMPLE STUDIO' }, send: { token: OTHER_AUTH_TOKEN } });
    expect(forged.answer.status).toBe(403);
    expect(host.sessions).toHaveLength(cases.length);
  });
});
