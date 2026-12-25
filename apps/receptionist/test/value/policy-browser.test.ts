// PANT-3506 (D117, D110, D41): "Who takes a booking" and how far Cardea assigns alone, set in the browser. A
// signed-in person reads the value policy, saves a change, which only asks, and approves it in the page; a stale
// base changes nothing and says so. Raising an autonomy level waits for Approve; lowering it takes effect after
// its confirmation. Invented slugs only; no network.
import { describe, expect, it } from 'vitest';
import { APPROVAL_ROUTE } from '../../src/control/ui/person-route.js';
import { autonomyLevel } from '../../src/value/autonomy.js';
import { initialised, SAME_ORIGIN, signIn, uiServer } from '../control/ui/support.js';

const STUDIO = 'studio';

async function browser() {
  const home = await initialised();
  const app = uiServer(home);
  const { token } = await signIn(app, home);
  const post = async (url: string, payload: object) => {
    const res = await app.inject({
      method: 'POST',
      url,
      headers: { ...SAME_ORIGIN, authorization: `Bearer ${token}` },
      payload,
    });
    return { status: res.statusCode, body: res.json() };
  };
  return {
    home,
    op: (name: string, input: object) => post(`/api/v1/operations/${name}`, input),
    decide: (id: string, decision: string) => post(APPROVAL_ROUTE, { id, decision }),
  };
}

describe('the value policy in the browser (PANT-3506)', () => {
  it('a signed-in person changes the operator threshold and approves it in the page; then it is in force', async () => {
    const { op, decide } = await browser();
    const read = await op('value.policy.get', {});
    expect(read.status, JSON.stringify(read.body)).toBe(200);
    const { revision, policy } = read.body.data;
    expect(policy.bands).toContainEqual({ from: 70, outcome: 'operator' });
    // The points in force come with it, so the screen keeps no copy of the shipped ones.
    expect(read.body.data.points.kinds).toContainEqual({ kind: 'buy', points: 20, shipped: 20 });
    expect(read.body.data.points.facts).toContainEqual(
      expect.objectContaining({ fact: 'request_seller', points: -15, shipped: -15 }),
    );

    const changed = {
      ...policy,
      bands: policy.bands.map((b: { from: number; outcome: string }) =>
        b.outcome === 'operator' ? { ...b, from: 60 } : b,
      ),
    };
    // Saving only asks: the pending approval is the policy change itself, and nothing changed yet.
    const asked = await op('value.policy.propose', { base_revision: revision, policy: changed });
    expect(asked.status, JSON.stringify(asked.body)).toBe(202);
    const id = asked.body.data.pending_approval.id as string;
    const pending = (await op('approvals.list', {})).body.data.approvals as { id: string; operation: string }[];
    expect(pending).toContainEqual(expect.objectContaining({ id, operation: 'value.policy.apply' }));
    expect((await op('value.policy.get', {})).body.data.revision).toBe(revision);

    // Approving it in the page applies it: the next revision is in force.
    expect((await decide(id, 'show')).body).toMatchObject({ terminal_only: false });
    const approved = await decide(id, 'approve');
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);
    const after = (await op('value.policy.get', {})).body.data;
    expect(after.revision).toBe(revision + 1);
    expect(after.policy.bands).toContainEqual({ from: 60, outcome: 'operator' });

    // Asking for value.policy.apply directly is the same: it only waits.
    const direct = await op('value.policy.apply', { base_revision: after.revision, policy });
    expect(direct.status, JSON.stringify(direct.body)).toBe(202);
  });

  it('a stale base changes nothing, stores nothing and says so', async () => {
    const { op } = await browser();
    const { revision, policy } = (await op('value.policy.get', {})).body.data;
    for (const name of ['value.policy.propose', 'value.policy.apply']) {
      const stale = await op(name, { base_revision: revision + 5, policy });
      expect(stale.status, name).toBe(400);
      expect(stale.body.error.message, name).toContain('nothing changed');
      expect(stale.body.error.message, name).toContain(`revision ${revision} is active now`);
    }
    expect((await op('approvals.list', {})).body.data.approvals).toEqual([]);
    expect((await op('value.policy.get', {})).body.data.revision).toBe(revision);
  });

  it('a stale approval in the page is rejected and changes nothing', async () => {
    const { op, decide } = await browser();
    const { revision, policy } = (await op('value.policy.get', {})).body.data;
    const first = await op('value.policy.propose', {
      base_revision: revision,
      policy: { ...policy, confirm: 'every' },
    });
    const second = await op('value.policy.propose', {
      base_revision: revision,
      policy: { ...policy, confirm: 'every' },
    });
    expect((await decide(first.body.data.pending_approval.id, 'approve')).status).toBe(200);
    const late = await decide(second.body.data.pending_approval.id, 'approve');
    expect(late.status).not.toBe(200);
    expect((await op('value.policy.get', {})).body.data.revision).toBe(revision + 1);
  });
});

describe('how far Cardea assigns alone, in the browser (PANT-3506)', () => {
  it('a raise waits for Approve in the page; lowering takes effect after its confirmation', async () => {
    const { home, op, decide } = await browser();
    const shown = await op('value.autonomy.show', { slug: STUDIO });
    expect(shown.status, JSON.stringify(shown.body)).toBe(200);
    expect(shown.body.data.kinds).toContainEqual(expect.objectContaining({ kind: 'buy', level: 'assistant_calls' }));

    // Raising only asks, even with the change described word for word.
    const raise = { slug: STUDIO, kind: 'buy', level: 'assign_and_tell' };
    const asked = await op('value.autonomy.set', raise);
    expect(asked.status, JSON.stringify(asked.body)).toBe(202);
    const id = asked.body.data.pending_approval.id as string;
    const again = await op('value.autonomy.set', { ...raise, confirm: asked.body.data.pending_approval.summary });
    expect(again.status).toBe(202);
    expect(await autonomyLevel(home, STUDIO, 'buy')).toBe('assistant_calls');
    expect((await decide(id, 'approve')).status).toBe(200);
    expect(await autonomyLevel(home, STUDIO, 'buy')).toBe('assign_and_tell');

    // Lowering asks for its confirmation, then applies with no approval.
    const lower = { slug: STUDIO, kind: 'buy', level: 'assistant_calls' };
    const needs = await op('value.autonomy.set', lower);
    expect(needs.status, JSON.stringify(needs.body)).toBe(409);
    const done = await op('value.autonomy.set', { ...lower, confirm: needs.body.error.confirm });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(await autonomyLevel(home, STUDIO, 'buy')).toBe('assistant_calls');
    // Down to "ask me every time" needs no confirmation at all.
    expect((await op('value.autonomy.set', { slug: STUDIO, kind: 'buy', level: 'suggest' })).status).toBe(200);
    expect(await autonomyLevel(home, STUDIO, 'buy')).toBe('suggest');
  });
});
