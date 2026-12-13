// M5.25 (catalogue case 46): making an entry public is approval-required. From the CLI off a terminal it writes nothing
// and answers with the exact text awaiting approval; an API caller holding confirmed:true writes
// nothing and is refused as approval-required. Making it private and removing it are confirmed.
import { describe, expect, it } from 'vitest';
import { ConfirmationRequiredError, RefusedOperationError } from '../../src/operations/registry.js';
import { APPROVED, knowledgeHome } from './ops-support.js';

const ENTRY = {
  slug: 'studio',
  kind: 'faq',
  title: 'Parking',
  body: 'There is free parking behind the building.',
  public: true,
};

describe('M5.25 public needs approval in the terminal', () => {
  it('the non-interactive CLI writes nothing and shows the text awaiting approval', async () => {
    const h = await knowledgeHome();
    const run = await h.run([
      'knowledge',
      'add',
      'studio',
      '--kind',
      'faq',
      '--title',
      ENTRY.title,
      '--body',
      ENTRY.body,
      '--public',
      '--yes',
    ]);
    expect(run.code).not.toBe(0);
    expect(run.err).toContain('[faq] Parking');
    expect(run.err).toContain('There is free parking behind the building.');
    expect(run.err).toContain('--yes does not apply');

    const listed = (await h.invoke('knowledge.list', { slug: 'studio' })) as { entries: unknown[] };
    expect(listed.entries).toEqual([]);
    expect(await h.publicIds()).toEqual([]);
  });

  it('an API caller with confirmed:true writes nothing and is refused as approval-required', async () => {
    const h = await knowledgeHome();
    const call = h.invoke('knowledge.add', ENTRY, { via: 'api', confirmed: true });
    await expect(call).rejects.toBeInstanceOf(RefusedOperationError);
    await expect(h.invoke('knowledge.add', ENTRY, { via: 'mcp', confirmed: true })).rejects.toThrow(
      /approval-required/,
    );
    const listed = (await h.invoke('knowledge.list', { slug: 'studio' })) as { entries: unknown[] };
    expect(listed.entries).toEqual([]);
    expect(await h.publicIds()).toEqual([]);
  });

  it('a person approving at the terminal makes it public; going private is confirmed and scriptable', async () => {
    const h = await knowledgeHome();
    await h.invoke('knowledge.add', ENTRY, APPROVED);
    expect(await h.publicIds()).toEqual(['kn-parking']);

    await expect(h.invoke('knowledge.update', { slug: 'studio', id: 'parking', private: true })).rejects.toBeInstanceOf(
      ConfirmationRequiredError,
    );
    expect(await h.publicIds()).toEqual(['kn-parking']);

    const run = await h.run(['knowledge', 'update', 'studio', 'parking', '--private', '--yes']);
    expect(run.code).toBe(0);
    expect(await h.publicIds()).toEqual([]);
    const shown = (await h.invoke('knowledge.show', { slug: 'studio', id: 'parking' })) as {
      entry: { public: boolean };
    };
    expect(shown.entry.public).toBe(false);
  });

  it('making an existing entry public binds the exact text the person approves', async () => {
    const h = await knowledgeHome();
    await h.invoke('knowledge.add', { ...ENTRY, public: undefined });
    await expect(
      h.invoke('knowledge.update', { slug: 'studio', id: 'parking', public: true }, APPROVED),
    ).rejects.toThrow(/--public needs --kind, --title and --body/);
    const update = { slug: 'studio', id: 'parking', public: true, kind: 'faq', title: ENTRY.title, body: ENTRY.body };
    await expect(h.invoke('knowledge.update', update, { via: 'api', confirmed: true })).rejects.toThrow(
      /approval-required/,
    );
    expect(await h.publicIds()).toEqual([]);

    const run = await h.run([
      'knowledge',
      'update',
      'studio',
      'parking',
      '--public',
      '--kind',
      'faq',
      '--title',
      ENTRY.title,
      '--body',
      ENTRY.body,
      '--yes',
    ]);
    expect(run.code).not.toBe(0);
    expect(run.err).toContain(ENTRY.body);

    await h.invoke('knowledge.update', update, APPROVED);
    expect(await h.publicIds()).toEqual(['kn-parking']);
  });

  it('removing an entry is confirmed and drops its public record', async () => {
    const h = await knowledgeHome();
    await h.invoke('knowledge.add', ENTRY, APPROVED);
    await expect(h.invoke('knowledge.remove', { slug: 'studio', id: 'parking' })).rejects.toBeInstanceOf(
      ConfirmationRequiredError,
    );
    await h.invoke('knowledge.remove', { slug: 'studio', id: 'parking' }, { confirmed: true });
    expect(await h.publicIds()).toEqual([]);
    await expect(h.invoke('knowledge.show', { slug: 'studio', id: 'parking' })).rejects.toThrow(/no entry/);
  });

  it('a policy can never be public', async () => {
    const h = await knowledgeHome();
    await expect(
      h.invoke('knowledge.add', { ...ENTRY, kind: 'policy', title: 'Internal rule' }, APPROVED),
    ).rejects.toThrow(/policy/);
  });
});
