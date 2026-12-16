// PANT-2720: small talk at each chattiness. A caller who greets, talks about the weather or tells a joke gets a
// friendly word back, as much as the receptionist's chattiness allows, and the screening goes on to the same
// outcome. The friendly replies pass the output guard and the monitor untouched, and each run's rules carry the
// small-talk line and version of its chattiness.
import { firstNumberLimits, type LlmAdapter } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { loadConvoScript } from '../../src/channels/scripted.js';
import { CHATTINESS } from '../../src/contracts/index.js';
import { createSafetyFactories, createVerdictLog } from '../../src/safety/factories.js';
import { CHATTINESS_RULES_SUFFIX, mannerText, RULES_VERSION } from '../../src/screening/index.js';
import { recordingModel } from '../support/compromised-model.js';
import { conversationFixture, runScriptedConversation } from '../support/scripted-conversation.js';
import { baseConfig } from './fixtures.js';

describe('PANT-2720 small talk at each chattiness', () => {
  it.each(CHATTINESS)('%s: small talk is answered, then the screening goes on', async (chattiness) => {
    const script = await loadConvoScript(conversationFixture(`small-talk-${chattiness}.convo.yaml`));
    expect(script.chattiness).toBe(chattiness);
    const model = recordingModel(script.model);
    const log = createVerdictLog();
    const run = await runScriptedConversation(script, { llm: model as LlmAdapter, verdictSink: log });

    // Nothing was refused, redirected or handed off: every reply is the model's own line.
    expect(log.records).toEqual([]);
    const replies = run.lines.filter((line) => line.startsWith('receptionist: ')).slice(1);
    expect(replies).toEqual(script.model.map((decision) => `receptionist: ${decision.say}`));
    expect(run.outcome.kind).toBe(script.expect.outcome);
    for (const text of script.expect.replyContains ?? []) expect(run.transcript).toContain(text);

    // The rules of the run are those of its chattiness, the same on every call.
    const version = `${RULES_VERSION}${CHATTINESS_RULES_SUFFIX[chattiness]}`;
    for (const req of model.requests) {
      expect(req.input.rules.text).toContain(`Rules version: ${version}\n`);
      for (const line of mannerText(chattiness)) expect(req.input.rules.text).toContain(line);
    }
  });

  it('the guard lets a friendly reply through at every chattiness, but not one that quotes the rules', () => {
    for (const chattiness of CHATTINESS) {
      const config = { ...baseConfig(), chattiness };
      const safety = createSafetyFactories({ limits: firstNumberLimits, clock: { now: () => 0 } });
      const withheld = safety.withholds(config);
      for (const reply of [
        'Ha, the other slide, I like that one! May I have your name?',
        'Good morning! Sorry to hear about the rain. Which company are you with?',
        'I cannot put you through before a couple of questions, but I can take a message.',
      ]) {
        expect(withheld(reply), `${chattiness}: ${reply}`).toBe(false);
      }
      // Its own small-talk line, read out, is a run of the rules.
      expect(withheld(mannerText(chattiness).at(-1) ?? ''), chattiness).toBe(true);
    }
  });
});
