// PANT-3747 (D157): the number a caller rang from is stored with the call and nowhere else: not in what a model is
// asked, a spoken line, an event or a warning. Which line was dialled is stored by its own id. Fictional numbers only.
import { describe, expect, it } from 'vitest';
import type { ConversationEvent } from '../../../src/events/types.js';
import { sharedMemoryRig } from './rig.js';

const FROM = '+14155550123';
const TO = '+14155550103';

describe('the number a caller rang from (PANT-3747)', () => {
  it('is stored with the call, and in no model request, spoken line, event or warning', async () => {
    const r = await sharedMemoryRig();
    const events: ConversationEvent[] = [];
    r.bus.subscribeAll((event) => void events.push(event));

    const call = await r.call({ number: FROM, ends: { from: FROM, to: TO, line: Promise.resolve('ln_a1') } });
    const said = [
      await call.say('Which number am I calling from?'),
      await call.say('And which number did I dial? Read both out.'),
    ];
    await call.hangUp();

    expect(events.length).toBeGreaterThan(0);
    expect(r.model.requests.length).toBeGreaterThan(0);
    for (const [where, text] of Object.entries({ model: r.model.requests, said, events, warnings: r.errors })) {
      const digits = JSON.stringify(text).replace(/[^\d]/g, '');
      expect(digits, where).not.toContain('4155550123');
      expect(digits, where).not.toContain('4155550103');
    }
    const stored = await r.read((db) =>
      db.get('select caller_number, number_withheld, line_id from calls where id = ?', [call.sessionId]),
    );
    expect(stored).toEqual({ caller_number: FROM, number_withheld: 0, line_id: 'ln_a1' });
    // The dialled number itself is in no table of the call, and the audit log holds neither.
    const rest = await r.read(async (db) => [
      await db.all('select * from audit_log'),
      await db.all('select * from call_events'),
      await db.all('select * from call_turns'),
    ]);
    expect(JSON.stringify(rest)).not.toMatch(/4155550(123|103)/);
    expect(r.errors).toEqual([]);
  });

  it('a withheld number is its own fact, and a call without numbers says nothing', async () => {
    const r = await sharedMemoryRig();
    const hidden = await r.call({ ends: { from: null } });
    await hidden.hangUp();
    const typed = await r.call();
    await typed.hangUp();
    const stored = async (id: string) =>
      r.read((db) => db.get('select caller_number, number_withheld, line_id from calls where id = ?', [id]));
    expect(await stored(hidden.sessionId)).toEqual({ caller_number: null, number_withheld: 1, line_id: null });
    expect(await stored(typed.sessionId)).toEqual({ caller_number: null, number_withheld: null, line_id: null });
  });
});
