// S21.7 (s21-value-policy, PANT-3403, D108): an outside item never gets an inside role. A policy that pairs an
// inside role with an outcome is refused when proposed and when applied; if one still reaches an item (the
// role was made inside after the policy was approved), the item's own receptionist answers with its default
// assistant. Invented slugs only.
import { describe, expect, it } from 'vitest';
import { DEFAULT_VALUE_POLICY } from '../../src/value/policy.js';
import {
  applyValuePolicy,
  checkValueProposal,
  decideValueOutcome,
  readValuePolicy,
} from '../../src/value/policy-store.js';
import { policyHome, rated, WED } from './policy-support.js';

const toTeam = { ...DEFAULT_VALUE_POLICY, assign: { assistant: { role: 'team' } } };
const toStudio = { ...DEFAULT_VALUE_POLICY, assign: { assistant: { role: 'studio' } } };

async function withInsideTeam() {
  const p = await policyHome();
  await p.h.add('team');
  await p.ok(['assistants', 'set', 'bo', '--name', 'Bo']);
  await p.ok(['roles', 'assign', 'team', '--audience', 'inside', '--default', 'bo']);
  return p;
}

describe('S21.7 the inside/outside wall on the policy pairs', () => {
  it('a pair naming an inside role is refused when proposed, on the CLI', async () => {
    const p = await withInsideTeam();
    const res = await p.propose(0, toTeam);
    expect(res.err).toMatch(/inside role/);
    expect(await p.registry('select id from approvals')).toEqual([]);
    await expect(checkValueProposal(p.h.home, 0, toTeam)).rejects.toMatchObject({ code: 'inside_role' });
  });

  it('an unknown role or an assistant the role does not allow is refused too', async () => {
    const p = await withInsideTeam();
    await expect(
      checkValueProposal(p.h.home, 0, { ...DEFAULT_VALUE_POLICY, assign: { together: { role: 'nobody' } } }),
    ).rejects.toMatchObject({ code: 'unknown_role' });
    await expect(
      checkValueProposal(p.h.home, 0, {
        ...DEFAULT_VALUE_POLICY,
        assign: { assistant: { role: 'studio', assistant: 'bo' } },
      }),
    ).rejects.toMatchObject({ code: 'assistant_not_allowed' });
  });

  it('a pair that became inside after proposing is rejected at approval as invalid and audited', async () => {
    const p = await policyHome();
    const id = JSON.parse((await p.propose(0, toStudio)).out).pending_approval.id as string;
    await p.ok(['assistants', 'set', 'bo', '--name', 'Bo']);
    await p.ok(['roles', 'assign', 'studio', '--audience', 'inside', '--default', 'bo']);
    const res = await p.approve(id);
    expect(res.code).not.toBe(0);
    expect((await readValuePolicy(p.h.home)).revision).toBe(0);
    expect(
      await p.registry("select rejected_reason, operation from system_audit where kind = 'approval_rejected'"),
    ).toEqual([{ rejected_reason: 'invalid', operation: 'value.policy.apply' }]);
    await expect(
      applyValuePolicy(p.h.home, { baseRevision: 0, policy: toStudio, approvalId: 'apr_direct' }),
    ).rejects.toMatchObject({ code: 'inside_role' });
  });

  it('if an inside pair still reaches an item, the role’s default outside pair answers', async () => {
    const p = await policyHome();
    await applyValuePolicy(p.h.home, { baseRevision: 0, policy: toStudio, approvalId: 'apr_before' });
    const at = { source: 'booking' as const, eventType: 'intro-30', at: WED };

    // While studio is outside, the policy's pair is used.
    const before = await decideValueOutcome(p.h.home, 'front', rated(40), at);
    expect(before.outcome).toMatchObject({ outcome: 'assistant', pair: { role: 'studio', assistant: 'studio' } });

    // Studio is made inside afterwards: the policy still names it, and it is refused at use.
    await p.ok(['assistants', 'set', 'bo', '--name', 'Bo']);
    await p.ok(['roles', 'assign', 'studio', '--audience', 'inside', '--default', 'bo']);
    const after = await decideValueOutcome(p.h.home, 'front', rated(40), at);
    expect(after.outcome).toMatchObject({ outcome: 'assistant', pair: { role: 'front', assistant: 'front' } });
    expect(after.outcome.notes).toContain('pair_refused');
  });
});
