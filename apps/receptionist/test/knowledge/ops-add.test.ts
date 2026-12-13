// M5.24: knowledge.add writes entries to the receptionist's own store, private unless public, every
// one stamped with provenance `operator`; only the public one becomes a record a caller could hear.
import { describe, expect, it } from 'vitest';
import { APPROVED, knowledgeHome } from './ops-support.js';

describe('M5.24 add entries, one public', () => {
  it('adds an offer, a FAQ and an experience statement, exactly one public, all with provenance operator', async () => {
    const h = await knowledgeHome();
    await h.invoke('knowledge.add', {
      slug: 'studio',
      kind: 'offer',
      title: 'Design review',
      body: 'A two-hour review of an existing product design.',
    });
    await h.invoke(
      'knowledge.add',
      { slug: 'studio', kind: 'faq', title: 'Opening hours', body: 'Weekdays, nine to five.', public: true },
      APPROVED,
    );
    await h.invoke('knowledge.add', {
      slug: 'studio',
      kind: 'info',
      title: 'Similar work',
      body: 'Has worked on things like this.',
      tags: 'experience',
    });

    const listed = (await h.invoke('knowledge.list', { slug: 'studio' })) as {
      entries: { id: string; public: boolean; provenance: string; tags: string[] }[];
    };
    expect(listed.entries).toHaveLength(3);
    expect(listed.entries.filter((entry) => entry.public).map((entry) => entry.id)).toEqual(['opening-hours']);
    expect(new Set(listed.entries.map((entry) => entry.provenance))).toEqual(new Set(['operator']));
    expect(listed.entries.find((entry) => entry.id === 'similar-work')?.tags).toEqual(['experience']);

    expect(await h.publicIds()).toEqual(['kn-opening-hours']);
  });

  it('refuses an entry id that already exists, changing nothing', async () => {
    const h = await knowledgeHome();
    const entry = { slug: 'studio', kind: 'info', title: 'Founded', body: 'Founded in 2020.' };
    await h.invoke('knowledge.add', entry);
    await expect(h.invoke('knowledge.add', { ...entry, body: 'Changed.' })).rejects.toThrow(/founded/);
    const shown = (await h.invoke('knowledge.show', { slug: 'studio', id: 'founded' })) as { entry: { body: string } };
    expect(shown.entry.body).toBe('Founded in 2020.');
  });

  it('refuses more than 8 tags or a tag outside [a-z0-9-]', async () => {
    const h = await knowledgeHome();
    const base = { slug: 'studio', kind: 'info', title: 'Network', body: 'We know people.' };
    await expect(h.invoke('knowledge.add', { ...base, tags: 'a,b,c,d,e,f,g,h,i' })).rejects.toThrow(/8/);
    await expect(h.invoke('knowledge.add', { ...base, tags: ['Network'] })).rejects.toThrow();
  });
});
