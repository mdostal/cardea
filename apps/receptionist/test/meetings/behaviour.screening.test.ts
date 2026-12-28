// J3.80: with `meetings.stance` `screen`, a meeting with one other person is screened as a call is. The same words reach the same outcome;
// the model works by the meeting's own text of the rules, and the record says which text that was.
import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConvoScript } from '../../src/channels/scripted.js';
import {
  FILLERS_RULES_SUFFIX,
  HEAR_OUT_RULES_SUFFIX,
  MEETING_RULES_SUFFIX,
  RULES_VERSION,
} from '../../src/screening/index.js';
import { conversationFixture, runScriptedConversation } from '../support/scripted-conversation.js';
import { type BehaviourHome, behaviourHome } from './behaviour-rig.js';

let h: BehaviourHome | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

describe('screening in a meeting (J3.80)', () => {
  it('screens as on a call', async () => {
    const fixture = conversationFixture('no-fit-message.convo.yaml');
    const script = await loadConvoScript(fixture);
    const onCall = await runScriptedConversation(fixture);

    h = await behaviourHome({ settings: { 'meetings.stance': 'screen' }, decisions: script.model });
    await h.arrive();
    for (const line of script.caller) {
      h.media().hear(line);
      await h.quiet();
    }
    expect(await h.over()).toEqual(['ended', 'outcome']);

    const { call } = await h.record();
    const { kind, why } = onCall.outcome as { kind: string; why: string };
    expect(kind).toBe('message_taken');
    expect(call).toMatchObject({ path: 'meeting', outcome: { kind, why }, leave_reason: 'outcome' });

    // The same questions and the same fit, under the rules of a meeting.
    const texts = new Set(h.modelRequests().map(({ input }) => input.rules.text));
    expect(texts.size).toBe(1);
    const [rules] = [...texts] as [string];
    // A meeting is spoken: fillers are on unless the operator turned them off (PANT-3003).
    // A meeting it screens hears a seller or a would-be partner out (PANT-3540).
    expect(rules.split('\n')[0]).toBe(
      `Rules version: ${RULES_VERSION}${HEAR_OUT_RULES_SUFFIX}${MEETING_RULES_SUFFIX}${FILLERS_RULES_SUFFIX}`,
    );
    expect(rules).toContain('have joined a meeting');
    expect(rules).not.toContain('answering calls');
    expect(call.rules_hash).toBe(createHash('sha256').update(rules, 'utf8').digest('hex'));
    // Code chose the text by the path: nothing about the meeting is told to the model as a part.
    expect(JSON.stringify(h.modelRequests().map(({ input }) => input.context))).not.toMatch(/meeting/i);
  });
});
