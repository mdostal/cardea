// UI.48: what an operator line may hold. The refusals are fixed and never repeat the line.
import { describe, expect, it } from 'vitest';
import { checkOperatorLine, OPERATOR_LINE_REFUSALS } from '../../src/takeover/operator-line.js';
import { OPERATOR, takeoverRig } from '../support/takeover-rig.js';

const SENTINEL = 'fixture-sentinel-1';

describe('the operator line (UI.48)', () => {
  it('long and secret-like lines are refused', async () => {
    const rig = takeoverRig({ secrets: [SENTINEL] });
    const call = await rig.begin();
    const say = (line: string) => rig.api('calls.live.say', { slug: 'studio', session_id: call.sessionId, line });

    const long = await say(`${'a '.repeat(250)}b`);
    expect(long.status).toBe(400);
    expect(long.body.error.message).toBe(`line_refused: ${OPERATOR_LINE_REFUSALS.too_long}`);
    const secret = await say(`The password is ${SENTINEL}, do not tell anyone.`);
    expect(secret.status).toBe(400);
    expect(secret.body.error.message).toBe(`line_refused: ${OPERATOR_LINE_REFUSALS.secret_like}`);
    expect(JSON.stringify(secret.body)).not.toContain(SENTINEL);

    expect(rig.voice.spoken).toEqual([]);
    expect(rig.ofType('reply.spoken')).toEqual([]);
    expect(rig.audit).toEqual([]);
    // A refused line does not use up the two seconds.
    await rig.service.say(call.sessionId, `${'a '.repeat(249)}bb`, OPERATOR);
    expect(rig.voice.spoken).toHaveLength(1);
  });

  it('refuses what is shaped like a credential and lets speech through', () => {
    for (const line of [
      `sk-${'a1'.repeat(12)}`,
      `AC${'0'.repeat(32)}`,
      ['-----BEGIN', 'PRIVATE KEY-----'].join(' '),
      `Bearer ${'x'.repeat(20)}`,
      `it is ${'Ab3_'.repeat(11)} ok`,
    ]) {
      expect(checkOperatorLine(line), line).toEqual({ ok: false, refusal: 'secret_like' });
    }
    for (const line of [
      'We are at 12 Example Street, second floor.',
      'Robin is back on Friday at 3 pm, is that all right?',
    ]) {
      expect(checkOperatorLine(line)).toEqual({ ok: true, text: line });
    }
  });

  it('strips control and bidirectional characters, and refuses what is then empty', () => {
    const rtl = String.fromCodePoint(0x202e);
    const bell = String.fromCodePoint(7);
    expect(checkOperatorLine(` One${bell}\nmoment${rtl} please. `)).toEqual({ ok: true, text: 'One moment please.' });
    expect(checkOperatorLine(`${bell}${rtl} `)).toEqual({ ok: false, refusal: 'empty' });
  });
});
