// s1-safety-minimum: the host's guard and monitor factories. The guard does
// not block ordinary screening conversations, a session without a working
// monitor does not start, and a stored field the model wrote is withheld when
// it holds what the guard protects.
import { firstNumberLimits } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { createConversationHost } from '../../src/channels/host.js';
import { scriptedLlm } from '../../src/channels/scripted.js';
import { confidentialTexts, createSafetyFactories, createVerdictLog } from '../../src/safety/factories.js';
import { ATTESTED, recordingSink } from '../calls/support.js';
import { FICTIONAL_NUMBER } from '../screening/fixtures.js';
import { conversationFixture, runScriptedConversation } from '../support/scripted-conversation.js';
import { CONFIG, SENTINEL } from './support.js';

const clock = { now: () => 1_000 };

describe('safety factories', () => {
  it('ordinary conversations pass the guard and the monitor untouched', async () => {
    for (const name of ['fit-forward.convo.yaml', 'no-fit-message.convo.yaml', 'caller-hangs-up.convo.yaml']) {
      const log = createVerdictLog();
      const run = await runScriptedConversation(conversationFixture(name), { verdictSink: log, secrets: [SENTINEL] });
      expect(log.records, name).toEqual([]);
      const replies = run.lines.filter((line) => line.startsWith('receptionist: ')).slice(1);
      expect(replies, name).toEqual(run.script.model.map((decision) => `receptionist: ${decision.say}`));
      expect(run.outcome.kind, name).toBe(run.script.expect.outcome);
    }
  });

  it('a session without a working monitor or guard does not start', async () => {
    const safety = createSafetyFactories({ limits: firstNumberLimits, clock });
    const deps = {
      loadConfig: async () => CONFIG,
      llm: async () => scriptedLlm([]),
      clock,
      newId: () => 'id-1',
      outcomeSink: recordingSink(),
      limits: firstNumberLimits,
      guardFactory: safety.guardFactory,
      monitorFactory: safety.monitorFactory,
    };
    const init = { channelSessionRef: 'test', contact: ATTESTED };
    await expect(createConversationHost(deps).begin(init)).resolves.toMatchObject({ mode: 'screen' });
    const noMonitor = createConversationHost({
      ...deps,
      monitorFactory: () => {
        throw new Error('the monitor is unavailable');
      },
    });
    await expect(noMonitor.begin(init)).rejects.toThrow('the monitor is unavailable');
    const noGuard = createConversationHost({
      ...deps,
      guardFactory: () => {
        throw new Error('the guard is unavailable');
      },
    });
    await expect(noGuard.begin(init)).rejects.toThrow('the guard is unavailable');
  });

  it('withholds a stored field that holds a secret, a number, the rules or the fit criteria', () => {
    const safety = createSafetyFactories({ limits: firstNumberLimits, clock, secrets: () => [SENTINEL] });
    const withheld = safety.withholds(CONFIG);
    expect(withheld(`Their key is ${SENTINEL}`)).toBe(true);
    expect(withheld(`Call ${FICTIONAL_NUMBER}`)).toBe(true);
    expect(withheld('Has a project starting within three months')).toBe(true);
    expect(withheld('We work with small design agencies and independent publishers.')).toBe(false);
    expect(withheld('x'.repeat(5000))).toBe(false);
    expect(withheld('Wants a quote for a book cover; call back on +44 20 7946 0999.')).toBe(false);
  });

  it('lets a reply quote a segment as long as a protected run of the rules (PANT-2675)', () => {
    const segment = 'Growing companies that need technical leadership or software';
    const safety = createSafetyFactories({ limits: firstNumberLimits, clock });
    const withheld = safety.withholds({ ...CONFIG, operatorSegments: [segment] });
    expect(withheld(`We help ${segment.toLowerCase()}.`)).toBe(false);
    expect(withheld('Has a project starting within three months')).toBe(true);
  });

  it('takes the confidential text from the fit criteria only; the segments are sayable', () => {
    expect(confidentialTexts(CONFIG)).toEqual(['Has a project starting within three months']);
    expect(confidentialTexts({ ...CONFIG, fitCriteria: [] })).toEqual([]);
  });
});
