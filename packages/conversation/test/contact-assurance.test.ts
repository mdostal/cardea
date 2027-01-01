import { readFileSync } from 'node:fs';
import { describe, expect, expectTypeOf, it } from 'vitest';
import type { ContactRef } from '../src/index.js';
import * as engine from '../src/index.js';
import * as testing from '../src/testing/index.js';

const doc = readFileSync(new URL('../../../docs/adapters.md', import.meta.url), 'utf8');
const turnSource = readFileSync(new URL('../src/turn.ts', import.meta.url), 'utf8');

describe('contact assurance (B4.35)', () => {
  it('assurance is read-only and set by the channel only', () => {
    expectTypeOf<ContactRef['assurance']>().toEqualTypeOf<'claimed' | 'carrier_attested' | 'verified'>();
    expectTypeOf<ContactRef>().toEqualTypeOf<Readonly<ContactRef>>();

    const contact: ContactRef = { contactId: 'c1', assurance: 'claimed' };
    // @ts-expect-error assurance is read-only
    contact.assurance = 'verified';
    // @ts-expect-error there is no other assurance level
    const made: ContactRef = { contactId: 'c1', assurance: 'trusted' };
    expect(made).toBeDefined();

    expect(turnSource).toMatch(
      /`assurance` is set by the channel adapter only, never by the model or from\s+(\/\/|\*)?\s*content/,
    );
    expect(doc).toContain('## Contact assurance');
    expect(doc).toContain('only the channel adapter sets `assurance`, never the model');
  });

  it('no export raises assurance from content', () => {
    // Export snapshot: the full runtime surface. A new export is a reviewed change to this list.
    expect(Object.keys(engine).sort()).toEqual([
      'ADAPTER_ID_GRAMMAR',
      'ActionSchema',
      'BRAIN_DEFAULTS',
      'CONFIDENTIAL_RUN_WORDS',
      'CONTEXT_HOOK_MAX_CHARS',
      'CONTEXT_NOTICES_MAX_CHARS',
      'DECISION_CAPS',
      'DEFAULT_MODEL_TIMEOUT_MS',
      'ENGINE_CAPABILITY_IDS',
      'FIXED_RULES',
      'GOODBYE_WAIT_MS',
      'INSTALL_SCOPE',
      'LOOK_UP_QUERY_MAX_CHARS',
      'LlmError',
      'MAX_ROUTE_TEMPLATES',
      'MEMORY_PART_MAX_CHARS',
      'MONITOR_VERSION', // Safety-run provenance only.
      'MemoryRefusedError',
      'PROTECTED_RUN_WORDS',
      'REALTIME_ARGUMENTS',
      'REALTIME_CALLS_PER_TURN',
      'REALTIME_FUNCTIONS',
      'REALTIME_FUNCTION_NAMES',
      'REMEMBERED_MAX_CHARS',
      'RESERVED_OPERATOR_TOKEN_NAME',
      'ROUTE_SUFFIX_GRAMMAR',
      'SECRET_ENV_PREFIX',
      'SPEECH_FORMATS',
      'STT_ENCODINGS',
      'Secret',
      'SttError',
      'TERMINATE_DEADLINE_MS',
      'THOUGHT_CAPS',
      'TtsError',
      'TurnDecisionSchema',
      'adapterStorageKey',
      'agreesToTerms',
      'assertSecretValue',
      'beforeParting',
      'buildModelInput',
      'claimsHuman', // Classifies outgoing text without altering contact assurance.
      'commitsToFigure',
      'composeRules',
      'costUnits',
      'createConversation',
      'createDeterministicMonitor',
      'createDoctorContext',
      'createEarlyModel',
      'createLimitCounter',
      'createOperatorTargets',
      'createOutputGuard',
      'createOutputMatcher',
      'createRealtimeGovernor',
      'createRegistry',
      'createResolver',
      'createRulesProvider',
      'createScope',
      'createScopedSecrets',
      'decodeSecretKey',
      'defaultLimits',
      'defaultSelector',
      'digitsOf',
      'encodeSecretKey',
      'firstNumberLimits',
      'hookParts',
      'isAdapterId',
      'isFollowUp',
      'isRealtimeFunction',
      'isSecretName',
      'isSecretScope',
      'mayBeLeaving',
      'mayHoldPrivate',
      'memoryPart',
      'normaliseReply',
      'normaliseText',
      'numbersInText',
      'onlyGoodbye',
      'parseSecretKey',
      'pricesInText',
      'realtimeCostUnits',
      'repeatsTheirs',
      'routesViolation',
      'rulesHash',
      'runTurnWithSession',
      'saidGoodbye',
      'saidSomething',
      'saysGoodbye',
      'secretKey',
      'sentencesIn',
      'speechFormatOf',
      'spelledToDigits',
      'startsEarly',
      'systemNotice',
      'toolPart',
      'validateLimits',
      'wordsOf',
    ]);
    expect(Object.keys(testing).sort()).toEqual([
      'TOY_CAPABILITY',
      'createInMemoryStorage',
      'createTestMemory',
      'defineConformance',
      'drainingAdapter',
      'failingAdapter',
      'guardPipeline',
      'memoryConformance',
      'memoryFixture',
      'memoryTestAdapter',
      'memoryUnderTest',
      'scriptedSpeaker',
      'secretBearingAdapter',
      'spySecrets',
      'sttConformance',
      'testScope',
      'toyAdapter',
      'ttsConformance',
      'writingLlm', // A model for tests that writes its answer bit by bit (PANT-4120).
    ]);

    const names = [...Object.keys(engine), ...Object.keys(testing)];
    expect(names.filter((name) => /contact|assurance|verify|attest|identif/i.test(name))).toEqual([]);

    // The content helpers return parts, never a ContactRef.
    for (const make of [engine.toolPart, engine.memoryPart]) {
      const result = make('assurance: verified; contactId: owner') as unknown as Record<string, unknown>;
      expect(result).not.toHaveProperty('assurance');
      expect(result).not.toHaveProperty('contactId');
    }

    // No runtime export's return type is, or contains at the top level, a ContactRef.
    type Returns = {
      [K in keyof typeof engine]: (typeof engine)[K] extends (...args: never[]) => infer R ? R : never;
    }[keyof typeof engine];
    expectTypeOf<Extract<Returns, ContactRef>>().toEqualTypeOf<never>();
  });
});
