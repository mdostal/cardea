// M6.22: what is gone is not found. Invented text only.
import type { MemoryCapability } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { createRecallIndex, lastConversation, type RecallIndexDeps } from '../../src/calls/recall-index.js';
import { sweep } from '../../src/data-handling/retention.js';
import { PHONE } from '../data-handling/support.js';
import { onCleanup } from '../store/fixtures.js';
import { type CardRig, cardRig } from './card-rig.js';

const AT = '2026-03-01T10:00:00.000Z';
const BY = { actor: 'operator', via: 'cli' } as const;

const index = (r: CardRig, more: Partial<RecallIndexDeps> = {}) =>
  createRecallIndex({
    store: r.store,
    receptionistId: r.store.receptionistId,
    memory: r.memory,
    warn: (error) => r.warnings.push(String(error)),
    ...more,
  });

/** Everything either way to an earlier conversation gives: the search, and the last one in full. */
const reach = async (r: CardRig): Promise<string> =>
  JSON.stringify([
    await r.memory.recall?.(r.contact(), 'walnut desk password zirconquartz', { limit: 20 }),
    await lastConversation(r.store, r.contact()),
    await r.store.all('select * from memory_conversations'),
    await r.store.all('select * from memory_conversations_fts'),
  ]);

describe('M6.22 nothing that is gone is found', () => {
  it('a transcript that was off, and what came after "stop recording"', async () => {
    const r = await cardRig();
    const turns = [
      { idx: 0, role: 'party' as const, text: 'My walnut desk is late.' },
      { idx: 1, role: 'party' as const, text: 'Stop recording. My password is zirconquartz.' },
    ];
    const off = await r.ended(1, { endedAt: AT, said: '', facts: { recordingState: 'off', turns } });
    await index(r).add(off);
    expect(await reach(r)).not.toContain('walnut');

    const stopped = { recordingState: 'stopped' as const, transcriptStoppedAtTurn: 1, turns };
    await index(r).add(await r.ended(2, { endedAt: AT, said: '', facts: stopped }));
    expect(await reach(r)).toContain('My walnut desk is late.');
    expect(await reach(r)).not.toContain('zirconquartz');
  });

  it('a person who was erased, before or while their call is handed over', async () => {
    const r = await cardRig();
    const forget = async () => {
      const data = await r.open();
      await data.forget({ phone: PHONE }, BY);
      await data.close();
    };
    await index(r).add(await r.ended(1, { endedAt: AT, said: 'My walnut desk.' }));
    expect(await reach(r)).toContain('My walnut desk.');
    const waiting = await r.ended(2, { endedAt: AT, said: 'My walnut desk again.' });
    await forget();
    await index(r).add(waiting);
    await index(r).catchUp();
    expect(await reach(r)).not.toContain('walnut');

    // The erase runs between the read of the turns and the write, on the memory a running service has.
    const runtime = r.mechanism.open(r.home);
    onCleanup(() => runtime.close());
    const live = runtime.memory(r.slug);
    const racing = {
      ...live,
      async putConversation(...args: Parameters<NonNullable<typeof live.putConversation>>) {
        await forget();
        await live.putConversation?.(...args);
      },
    };
    await index(r, { memory: racing }).add(await r.ended(3, { endedAt: AT, said: 'My walnut desk, a third time.' }));
    expect(await reach(r)).not.toContain('walnut');
    expect(r.warnings).toEqual([]);
  });

  it('a transcript the retention sweep deleted, also when the sweep and the start run together', async () => {
    const r = await cardRig();
    const set = await r.cli(['settings', 'set', r.slug, 'retention.transcripts_days', '30']);
    expect(set.code).toBe(0);
    const sweep = async () => {
      const data = await r.open({ now: new Date('2026-06-01T00:00:00.000Z') });
      await data.retention({ dryRun: false }, BY);
      await data.close();
    };
    await index(r).add(await r.ended(1, { endedAt: AT, said: 'My walnut desk.' }));
    expect(await reach(r)).toContain('walnut');
    await sweep();
    expect(await reach(r)).not.toContain('walnut');

    for (let n = 2; n < 12; n++) await r.ended(n, { endedAt: AT, said: `My walnut desk, part ${n}.` });
    await Promise.all([index(r).catchUp(), sweep()]);
    expect(await reach(r)).not.toContain('walnut');
  });

  it('a call handed to another memory system in the middle of a sweep', async () => {
    const r = await cardRig();
    const id = await r.ended(1, { endedAt: AT, said: 'My walnut desk.' });
    const kept = new Set<string>();
    let handedOver: Promise<void> | undefined;
    const memory: MemoryCapability = {
      ...r.memory,
      putConversation: async (_contact, { conversationId }) => void kept.add(conversationId),
      // Deleted there first, then the transcript here: what is handed over in between would stay there.
      async removeConversation(conversationId) {
        const found = kept.delete(conversationId);
        handedOver ??= index(r, { memory }).add(id);
        await new Promise((resolve) => setTimeout(resolve, 50));
        return found;
      },
    };
    const scope = {
      db: r.store,
      receptionistId: r.store.receptionistId,
      dir: r.dir,
      adapterId: 'memory.elsewhere',
      memory,
      ownGraph: false,
      salt: r.salt,
      erasers: () => undefined,
      now: () => new Date('2026-06-01T00:00:00.000Z'),
    };
    const periods = { transcripts_days: 30, contacts_days: null, recordings_days: null };
    await sweep(scope, periods, 30, { dryRun: false }, BY);
    await handedOver;
    expect([...kept]).toEqual([]);
  });
});

describe('what is handed over', () => {
  it("leaves out the greeting and the receptionist's fixed lines, and keeps what an operator said", async () => {
    const r = await cardRig();
    const id = await r.ended(1, {
      endedAt: AT,
      said: '',
      facts: {
        turns: [
          { idx: 0, role: 'assistant', text: 'Hello, how can I help?' },
          { idx: 1, role: 'party', text: 'My walnut desk is late.' },
          { idx: 2, role: 'assistant', text: 'Sorry, I did not catch that.' },
          { idx: 3, role: 'operator', text: 'It comes on Tuesday.' },
        ],
      },
    });
    await index(r, { fixedLines: async () => ['Sorry, I did not catch that.'] }).add(id);
    const hits = await r.memory.recall?.(r.contact(), 'walnut desk');
    expect(hits?.map((hit) => hit.text)).toEqual(['Caller: My walnut desk is late.\nAssistant: It comes on Tuesday.']);
  });

  it('one call that cannot be stored does not keep the others out, and is tried again', async () => {
    const r = await cardRig();
    for (let n = 1; n <= 3; n++) await r.ended(n, { endedAt: `2026-03-0${n}T10:00:00.000Z`, said: `Walnut ${n}.` });
    const memory = {
      ...r.memory,
      async putConversation(...args: Parameters<NonNullable<typeof r.memory.putConversation>>) {
        if (args[1].conversationId === 'call-0002') throw new Error('full');
        await r.memory.putConversation?.(...args);
      },
    };
    await index(r, { memory }).catchUp();
    expect(r.warnings).toEqual(['Error: full']);
    const found = async () => (await r.memory.recall?.(r.contact(), 'walnut'))?.map((hit) => hit.conversationId).sort();
    expect(await found()).toEqual(['call-0001', 'call-0003']);
    await index(r).catchUp();
    expect(await found()).toEqual(['call-0001', 'call-0002', 'call-0003']);
  });
});
