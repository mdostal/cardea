import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApiPlugin } from '../../src/control/api/plugin.js';
import { createTerminalApprovals } from '../../src/control/approvals/terminal.js';
import { createOperatorServer } from '../../src/http/operator.js';
import { operations } from '../../src/operations/index.js';
import { bearer, captureLogger, TOKEN } from '../http/support.js';
import { type FakeInstall, fakeInstall, NO_PHONE, SLUG } from '../support/fake-providers.js';

describe('screening handover and contact levels (PANT-2689)', () => {
  let h: FakeInstall;

  beforeEach(async () => {
    h = fakeInstall();
    const init = await h.run(['init', '--answers', h.answersFile(NO_PHONE)]);
    expect(init.err).toBe('');
  });

  afterEach(async () => {
    await h.close();
  });

  it('fake caller product hands a person over, receptionist screens, person moves up one level and is handed back', async () => {
    const deps = { home: h.home, services: h.services };
    const control = { ...deps, approvals: createTerminalApprovals({ ...deps, ops: operations }) };
    const app = createOperatorServer({
      version: 'test',
      host: '127.0.0.1',
      port: 0,
      logger: captureLogger().log,
      api: { readToken: async () => TOKEN, listReceptionists: async () => [] },
      control: createApiPlugin(operations, control),
    });

    // Fake caller product (e.g. gigradar) talking to Cardea's operator API.
    const fakeCallerProduct = {
      async handOver(payload: Record<string, unknown>) {
        return app.inject({
          method: 'POST',
          url: '/api/v1/operations/handover.in',
          headers: bearer(TOKEN),
          payload,
        });
      },
      async showHandover(id: string) {
        return app.inject({
          method: 'POST',
          url: '/api/v1/operations/handover.show',
          headers: bearer(TOKEN),
          payload: { slug: SLUG, id },
        });
      },
      async listLevels(level?: string) {
        return app.inject({
          method: 'POST',
          url: '/api/v1/operations/contacts.levels.list',
          headers: bearer(TOKEN),
          payload: { slug: SLUG, ...(level ? { level } : {}) },
        });
      },
    };

    try {
      // 1. Fake caller product hands a person over for screening.
      const handInRes = await fakeCallerProduct.handOver({
        slug: SLUG,
        source: 'gigradar',
        person_name: 'Alex Example',
        email: 'alex@example.com',
        thread: [
          { speaker: 'person', text: 'Hi, saw your consulting work and would love to chat.' },
          { speaker: 'operator', text: 'Happy to have my receptionist screen and book a slot.' },
        ],
        asked_for: '15-minute intro call about architecture consulting',
      });
      expect(handInRes.statusCode, handInRes.body).toBe(200);
      const handIn = handInRes.json();

      // Outside text must be stripped from `data` and returned in `untrusted`.
      expect(JSON.stringify(handIn.data)).not.toContain('Alex Example');
      expect(JSON.stringify(handIn.data)).not.toContain('15-minute intro call');
      expect(JSON.stringify(handIn.data)).not.toContain('saw your consulting work');
      expect(handIn.untrusted['handover.person_name'].text).toBe('Alex Example');
      expect(handIn.untrusted['handover.asked_for'].text).toBe('15-minute intro call about architecture consulting');
      expect(handIn.untrusted['handover.thread[0].text'].text).toBe(
        'Hi, saw your consulting work and would love to chat.',
      );

      // Person starts at `public` level, waiting for screening.
      const handoverId = handIn.data.handover.id as string;
      expect(handoverId).toMatch(/^ho_/);
      expect(handIn.data.handover.status).toBe('waiting');
      expect(handIn.data.contact_level.level).toBe('public');

      // 2. Verify operator list shows 1 person waiting at `public`.
      const beforeListRes = await fakeCallerProduct.listLevels('public');
      expect(beforeListRes.statusCode, beforeListRes.body).toBe(200);
      const beforeList = beforeListRes.json();
      expect(beforeList.data.contacts).toHaveLength(1);
      expect(beforeList.data.contacts[0].level).toBe('public');
      expect(beforeList.data.contacts[0].handover_status).toBe('waiting');
      expect(beforeList.untrusted['contacts[0].person_name'].text).toBe('Alex Example');

      // 3. Receptionist screens and hands the person back with outcome + moves them up one level (`role`).
      const handOutRes = await app.inject({
        method: 'POST',
        url: '/api/v1/operations/handover.out',
        headers: bearer(TOKEN),
        payload: {
          slug: SLUG,
          id: handoverId,
          outcome: 'approved',
          level: 'role',
          reason: 'Confirmed genuine architecture consulting inquiry; ready for role-level details.',
        },
      });
      expect(handOutRes.statusCode, handOutRes.body).toBe(200);
      const handOut = handOutRes.json();
      expect(handOut.data.handover.status).toBe('handed_back');
      expect(handOut.data.handover.outcome).toBe('approved');
      expect(handOut.data.contact_level.level).toBe('role');
      expect(handOut.untrusted['contact_level.reason'].text).toContain('genuine architecture consulting inquiry');

      // 4. Verify `contacts.levels.list` now shows the person at `role` (and 0 at `public`).
      const afterPublic = (await fakeCallerProduct.listLevels('public')).json();
      expect(afterPublic.data.contacts).toHaveLength(0);

      const afterRole = (await fakeCallerProduct.listLevels('role')).json();
      expect(afterRole.data.contacts).toHaveLength(1);
      expect(afterRole.data.contacts[0].level).toBe('role');
      expect(afterRole.data.contacts[0].handover_status).toBe('handed_back');
      expect(afterRole.untrusted['contacts[0].reason'].text).toContain('genuine architecture consulting inquiry');

      // 5. Fake caller product can read back the handover outcome.
      const showRes = await fakeCallerProduct.showHandover(handoverId);
      expect(showRes.statusCode, showRes.body).toBe(200);
      const shown = showRes.json();
      expect(shown.data.handover.status).toBe('handed_back');
      expect(shown.data.handover.outcome).toBe('approved');
      expect(shown.data.contact_level.level).toBe('role');
    } finally {
      await app.close();
    }
  });

  it('refuses an unknown knowledge level', async () => {
    const deps = { home: h.home, services: h.services };
    const control = { ...deps, approvals: createTerminalApprovals({ ...deps, ops: operations }) };
    const app = createOperatorServer({
      version: 'test',
      host: '127.0.0.1',
      port: 0,
      logger: captureLogger().log,
      api: { readToken: async () => TOKEN, listReceptionists: async () => [] },
      control: createApiPlugin(operations, control),
    });

    try {
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/operations/contacts.levels.set',
        headers: bearer(TOKEN),
        payload: {
          slug: SLUG,
          email: 'sam@example.com',
          level: 'nonexistent',
          reason: 'Should be refused.',
        },
      });
      expect(res.statusCode).toBe(400);
      expect(res.body).toContain('Unknown knowledge level');
    } finally {
      await app.close();
    }
  });
});
