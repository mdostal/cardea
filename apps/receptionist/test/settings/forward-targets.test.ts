// PANT-3738, D152: changing where callers are put through takes a person. The browser and MCP only ask; numbers are
// masked everywhere but in front of the person who decides. Fictional numbers only.
import { describe, expect, it } from 'vitest';
import { changeOperatorPhone } from '../../src/operator-call/store.js';
import { SAME_ORIGIN, signIn, uiServer } from '../control/ui/support.js';
import { baseInput } from '../screening/fixtures.js';
import { type SettingsHome, settingsHome } from './helpers.js';

const OWN = '+12025550142';
const STUDIO = '+12025550143';

async function home(): Promise<SettingsHome> {
  const h = await settingsHome();
  const { operatorSegments: _segments, ...screening } = baseInput();
  await h.storeRuleBlock('studio', 'screening', { version: 1, ...screening, forwardTargets: [] });
  return h;
}
const targetsOf = async (h: SettingsHome) => {
  const shown = await h.service.showForwardTargets(h.home, 'studio' as never);
  return shown.ok ? shown.targets : shown.reason;
};

async function browser(h: SettingsHome) {
  const server = uiServer(h.home);
  const { token } = await signIn(server, h.home);
  const auth = { authorization: `Bearer ${token}` };
  return {
    op: (name: string, payload: object) =>
      server.inject({ method: 'POST', url: `/api/v1/operations/${name}`, headers: auth, payload }),
    decide: (id: string, decision: string) =>
      server.inject({
        method: 'POST',
        url: '/api/v1/ui/approval',
        headers: { ...SAME_ORIGIN, ...auth },
        payload: { id, decision },
      }),
  };
}

describe('settings.forward', () => {
  it('from the browser it waits, shows the person the whole number, and applies when approved', async () => {
    const h = await home();
    await changeOperatorPhone(h.home, { number: OWN, confirmed_at: 1 });
    const page = await browser(h);
    const asked = await page.op('settings.forward.set', {
      slug: 'studio',
      targets: [{ own: true }, { label: 'the studio', number: STUDIO }],
    });
    expect(asked.statusCode, asked.body).toBe(202);
    // The answer a client gets never holds the number.
    expect(asked.body).not.toContain(STUDIO.slice(1));
    expect(asked.body).toContain('•••• 43');
    expect(await targetsOf(h)).toEqual([]);

    const id = asked.json().data.pending_approval.id as string;
    const looked = (await page.decide(id, 'show')).json();
    expect(looked.details).toContain(`New phone: the studio, ${STUDIO}`);
    const approved = await page.decide(id, 'approve');
    expect(approved.statusCode, approved.body).toBe(200);
    expect(await targetsOf(h)).toEqual([
      { id: 'my-phone', label: 'the owner', own: true },
      { id: 'phone', label: 'the studio', e164: STUDIO },
    ]);
    // The history says that the list changed and never which numbers.
    const audit = JSON.stringify(await h.audit('studio'));
    expect(audit).toContain('handover.targets');
    expect(audit).not.toContain(STUDIO.slice(1));

    const listed = (await page.op('settings.forward.list', { slug: 'studio' })).json();
    expect(listed.data).toMatchObject({
      own_phone: '•••• 42',
      targets: [
        { id: 'my-phone', own: true, masked: '•••• 42', reachable: true },
        { id: 'phone', own: false, masked: '•••• 43', reachable: true },
      ],
    });
  });

  it('refuses before anything waits: a premium number, and the own phone while none is confirmed', async () => {
    const h = await home();
    const page = await browser(h);
    for (const [target, why] of [
      [{ own: true }, /not confirmed yet/],
      [{ label: 'x', number: '+19002345678' }, /costs extra/],
    ] as const) {
      const asked = await page.op('settings.forward.set', { slug: 'studio', targets: [target] });
      expect(asked.statusCode, asked.body).toBeGreaterThanOrEqual(400);
      expect(asked.body).toMatch(why);
    }
    expect(await targetsOf(h)).toEqual([]);
  });

  it('at the terminal a person confirms it; --yes does not', async () => {
    const h = await home();
    const args = ['settings', 'forward', 'set', 'studio', '--targets', `the studio=${STUDIO}`];
    const scripted = await h.run([...args, '--yes']);
    expect(scripted.code).not.toBe(0);
    expect(await targetsOf(h)).toEqual([]);
    const done = await h.run(args, { isTerminal: true, confirm: async () => true });
    expect(done.code, done.err).toBe(0);
    expect(await targetsOf(h)).toEqual([{ id: 'phone', label: 'the studio', e164: STUDIO }]);
    // A label that holds a number would tell the caller one.
    const label = await h.run(['settings', 'forward', 'set', 'studio', '--targets', 'call 2025550143=' + OWN], {
      isTerminal: true,
      confirm: async () => true,
    });
    expect(label.code).not.toBe(0);
    const none = await h.run(['settings', 'forward', 'set', 'studio', '--targets', 'none'], {
      isTerminal: true,
      confirm: async () => true,
    });
    expect(none.code, none.err).toBe(0);
    expect(await targetsOf(h)).toEqual([]);
  });

  it('a forgotten own phone stays on the list and says that it is skipped', async () => {
    const h = await home();
    await changeOperatorPhone(h.home, { number: OWN, confirmed_at: 1 });
    await h.run(['settings', 'forward', 'set', 'studio', '--targets', 'the owner=mine'], {
      isTerminal: true,
      confirm: async () => true,
    });
    await changeOperatorPhone(h.home, { number: null, confirmed_at: null });
    const listed = await h.run(['settings', 'forward', 'list', 'studio', '--json']);
    expect(JSON.parse(listed.out)).toMatchObject({
      own_phone: null,
      targets: [{ own: true, masked: null, number: null, reachable: false }],
    });
  });

  it.each([
    ['handover.through', 'urgent', 'everybody'],
    ['handover.ring_seconds', '40', '61'],
    ['handover.unanswered', 'next', 'hang_up'],
  ])('%s takes a person too, and only what it may be', async (key, value, wrong) => {
    const h = await home();
    const page = await browser(h);
    const asked = await page.op('settings.set', { slug: 'studio', key, value });
    expect(asked.statusCode, asked.body).toBe(202);
    const set = (to: string) =>
      h.run(['settings', 'set', 'studio', key, to], { isTerminal: true, confirm: async () => true });
    expect((await set(wrong)).code).not.toBe(0);
    const done = await set(value);
    expect(done.code, done.err).toBe(0);
    const shown = await h.run(['settings', 'show', 'studio', '--json']);
    const rows = JSON.parse(shown.out).settings as { setting: string; value: unknown }[];
    expect(String(rows.find((row) => row.setting === key)?.value)).toBe(value);
  });
});
