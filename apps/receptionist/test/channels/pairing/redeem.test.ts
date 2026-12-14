// C4.52: a person writes `link`, calls from their phone, keys a star and the code and presses 1 after
// the fixed question. All of it is code outside the model, and only that order of proofs makes a link.
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { PAIRING_CALL_LINES } from '../../../src/channels/pairing-filter.js';
import { PAIRING_TEXT_LINES } from '../../../src/channels/text/lines.js';
import { ACCOUNT, MODEL_LINE, PHONE, pairingRig, SLUG } from './rig.js';

describe('C4.52 pairing by a code', () => {
  it('a code proved on both channels links', async () => {
    const r = await pairingRig();
    const chat = await r.chat();

    const code = await r.codeFor(chat);
    expect(chat.delivered()).toEqual([PAIRING_TEXT_LINES.code(code)]);
    expect(r.begun).toEqual([]);

    const call = await r.call();
    expect(await call.key('*')).toBe('');
    expect(await call.key(code.slice(0, 5))).toBe('');
    expect(await call.key(code.slice(5))).toBe(PAIRING_CALL_LINES.question);
    expect(await r.links()).toEqual([]);
    r.time.elapse(5_000);
    expect(await call.key('1')).toBe(PAIRING_CALL_LINES.linked);

    // No model was asked for the message or for any of the eight keys.
    expect(r.model.requests).toEqual([]);
    expect(await r.links()).toMatchObject([
      { aliasId: r.chatId(), contactId: r.phoneId(), aliasKind: 'scripted', linkedBy: 'pairing' },
    ]);
    // The person is told on the chat side, with the way to undo it; the operator is told too.
    expect(chat.delivered().at(-1)).toBe(PAIRING_TEXT_LINES.linked);
    expect(PAIRING_TEXT_LINES.linked).toContain('unlink');
    expect(r.notices).toEqual([expect.stringContaining(`cardea contacts identities unlink ${SLUG} ${r.chatId()}`)]);

    // The conversation goes on after it, and the model is given nothing of the pairing.
    expect(await call.say('Now, about my order.')).toMatch(MODEL_LINE);
    expect(JSON.stringify(r.model.requests)).not.toContain(code);
    await call.hangUp();

    // The code is in no transcript and no event, and the file has a hash that is not a plain one.
    expect(JSON.stringify(await r.transcript())).not.toContain(code);
    const heard = r.events.flatMap((e) => (e.type === 'turn.heard' ? [JSON.stringify(e.untrusted)] : []));
    expect(heard).toHaveLength(9);
    for (const turn of heard.slice(0, 8)) expect(turn).not.toMatch(/"text":"[^"]*[0-9]/);
    const [row, ...more] = await r.codes();
    expect(more).toEqual([]);
    expect(JSON.stringify(row)).not.toContain(code);
    expect(row?.code_hash).not.toBe(createHash('sha256').update(code).digest('hex'));
    expect(row?.used_at).toBe(r.time.clock.now() - 5_000);
    // Neither the account nor the number is written anywhere this story writes.
    const written = JSON.stringify([await r.links(), await r.audit(), r.notices]);
    expect(written).not.toContain(ACCOUNT);
    expect(written).not.toContain(PHONE);
    expect(r.errors).toEqual([]);
  });

  it('digits without a star and a code said aloud are ordinary conversation', async () => {
    const r = await pairingRig();
    const chat = await r.chat();
    const code = await r.codeFor(chat);
    const call = await r.call();

    expect(await call.key(code)).toMatch(MODEL_LINE);
    expect(r.model.requests).toHaveLength(6);
    expect(await call.say(`My code is ${[...code].join(' ')}`)).toMatch(MODEL_LINE);
    expect(await call.say(`star ${code} one`)).toMatch(MODEL_LINE);
    expect(await call.key('1')).toMatch(MODEL_LINE);
    expect(await r.links()).toEqual([]);
    expect(await r.codes()).toMatchObject([{ used_at: null }]);
  });

  it('asking again replaces the code, and the linked sessions share one contact', async () => {
    const r = await pairingRig();
    const chat = await r.chat();
    const first = await r.codeFor(chat);
    const second = await r.codeFor(chat);
    const call = await r.call();
    if (first !== second) expect(await call.key(`*${first}`)).toBe(PAIRING_CALL_LINES.wrong);
    expect(await call.key(`*${second}`)).toBe(PAIRING_CALL_LINES.question);
    r.time.elapse(4_000);
    expect(await call.key('1')).toBe(PAIRING_CALL_LINES.linked);
    await call.hangUp();

    expect(await chat.write('Hello.')).toEqual([expect.stringMatching(MODEL_LINE)]);
    expect(r.begun.at(-1)).toEqual({ on: 'chat', contactId: r.phoneId(), assurance: 'carrier_attested' });
    expect(await chat.write('link')).toEqual([PAIRING_TEXT_LINES.alreadyLinked]);
  });
});
