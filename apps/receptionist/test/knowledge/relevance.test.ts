// PANT-2678: entries are ranked by one score before the answers provider keeps its few places, and the
// level search matches stems, as the public search's porter tokenizer does. Invented text only.
import { describe, expect, it } from 'vitest';
import { levelSearchFor } from '../../src/knowledge/public-knowledge.js';
import { byRelevance, relevance, stem, stemsOf } from '../../src/knowledge/relevance.js';
import { answering } from '../answers/support.js';

const WIP = 'The team is working on Project Lantern, due in March.';

describe('relevance (PANT-2678)', () => {
  it('stems the common endings and leaves short words alone', () => {
    expect(['working', 'works', 'worked', 'designers', 'quickly', 'bus', 'is'].map(stem)).toEqual([
      'work',
      'work',
      'work',
      'design',
      'quick',
      'bus',
      'is',
    ]);
    expect(stemsOf('Working works WORK')).toEqual(['work']);
  });

  it('weights the title above the body and scores no match as zero', () => {
    const stems = stemsOf('team working');
    expect(relevance(stems, { title: 'Work in progress', body: WIP })).toBe(4);
    expect(relevance(stems, { title: 'Team photos', body: 'Photos of everyone.' })).toBe(2);
    expect(relevance(stems, { title: 'Opening hours', body: 'Weekdays, nine to five.' })).toBe(0);
  });

  it('orders best first and keeps the order of equal scores', () => {
    const entries = [
      { id: 'a', title: 'Opening hours', body: 'Weekdays.' },
      { id: 'b', title: 'Team photos', body: 'Photos.' },
      { id: 'c', title: 'Work in progress', body: WIP },
      { id: 'd', title: 'Prices', body: 'Ask us.' },
    ];
    expect(byRelevance('team working', entries).map((e) => e.id)).toEqual(['c', 'b', 'a', 'd']);
  });

  it('the level search finds an entry by another form of a word', async () => {
    const a = await answering();
    await a.knowledge.store.run("update settings set document=json_set(document,'$.knowledge',json(?))", [
      JSON.stringify({ levels: ['receptionist'] }),
    ]);
    await a.add({
      id: 'kn-wip',
      title: 'Work in progress',
      body: WIP,
      kind: 'info',
      props: { level: 'receptionist' },
      visibility: 'private',
    });
    const search = levelSearchFor(a.knowledge.store, 'guests');
    const found = await search('team working right now', { contactId: `ct_${'a'.repeat(24)}`, assurance: 'claimed' });
    expect(found.map((e) => e.title)).toEqual(['Work in progress']);
  });

  it('a granted entry that answers the question is not cut by a public one that came first', async () => {
    const a = await answering();
    await a.set({ answers: { max_entries_per_turn: 1 } });
    await a.knowledge.store.run("update settings set document=json_set(document,'$.knowledge',json(?))", [
      JSON.stringify({ levels: ['public', 'receptionist'] }),
    ]);
    await a.add(
      { id: 'faq-team', kind: 'faq', title: 'Team photos', body: 'Photos of everyone.', visibility: 'public' },
      {
        id: 'kn-wip',
        title: 'Work in progress',
        body: WIP,
        kind: 'info',
        props: { level: 'receptionist' },
        visibility: 'private',
      },
    );
    const contact = { contactId: `ct_${'a'.repeat(24)}`, assurance: 'claimed' } as const;
    const protectedTexts: string[] = [];
    const parts = await a.provider.context(
      {
        sessionId: 's1',
        contact,
        modality: 'text',
        parts: [{ type: 'text', text: 'What is the team working on?', origin: 'party' }],
      },
      (text) => protectedTexts.push(text),
    );
    expect(parts).toHaveLength(1);
    expect(parts[0]?.type === 'text' ? parts[0].text : '').toContain('Work in progress');
  });
});
