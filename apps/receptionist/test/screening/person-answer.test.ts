// PANT-3621: what it answers to "are you a real person?" is the operator's to write. It always says that it is not
// one (D52). The default line says it plainly, "I'm <name>, an AI assistant for <whom>" (PANT-4924); the fixed rules
// still never tell the model to call itself an assistant of any kind in words of its own.
import { createOutputMatcher, firstNumberLimits } from '@cardea/conversation';
import { expect, it } from 'vitest';
import { tellsTheTruth } from '../../src/character/automated-line.js';
import { createSafetyFactories } from '../../src/safety/factories.js';
import { DEFAULT_PERSON_ANSWER, parseScreeningConfig, personAnswerOf } from '../../src/screening/config.js';
import { createScreeningPolicy } from '../../src/screening/index.js';
import { fixedRulesText, operatorBlockText } from '../../src/screening/rules-text.js';
import { ATTESTED } from '../calls/support.js';
import { baseInput } from './fixtures.js';

const NAMES = /\b(?:AI|voice|virtual|automated) assistant\b/i;

it('takes the operator’s own words when they tell the truth', () => {
  for (const line of [
    DEFAULT_PERSON_ANSWER,
    'I’m not a person, no, but I can sort most things out for you.',
    'Not a person, no. I am {name}.',
    'You are talking to software. I am not a human being.',
    'I am a bot, and a good one.',
  ])
    expect(tellsTheTruth(line), line).toBe(true);
  for (const line of [
    'Of course I am a person.',
    "I'm not a robot.",
    "I'm not a person who gives up easily.",
    'What a funny question!',
    'A bot? Hardly.',
    "I'm not a person, I'm a real human.",
    '',
  ])
    expect(tellsTheTruth(line), line).toBe(false);
});

it('refuses a line that hides it, and says why', () => {
  expect(() => parseScreeningConfig({ ...baseInput(), personAnswer: 'Yes, I am a real person.' })).toThrow(/not one/);
});

it('says the operator’s line, then the character’s, then the default, with the names filled in', () => {
  const config = parseScreeningConfig(baseInput());
  const worn = { ...config, assistantName: 'Emily' };
  expect(personAnswerOf(config)).toBe(
    `No, I'm not a person. I'm an AI assistant for ${config.receptionistName}. How can I help?`,
  );
  expect(personAnswerOf(worn)).toBe(
    `No, I'm not a person. I'm Emily, an AI assistant for ${config.receptionistName}. How can I help?`,
  );
  const character = { ...worn, characterPersona: { automated_line: "I'm a bot, dear." } };
  expect(personAnswerOf(character)).toBe("I'm a bot, dear.");
  const own = { ...character, personAnswer: 'Not a person, no. I am {name}.' };
  expect(personAnswerOf(own)).toBe('Not a person, no. I am Emily.');
  expect(operatorBlockText(own)).toContain('say: "Not a person, no. I am Emily."');
});

it('no rule tells the model to call itself an assistant of any kind', () => {
  for (const place of ['call', 'meeting', 'meeting_stance', 'meeting_host'] as const) {
    const rules = fixedRulesText(true, '1', undefined, place).replace(/never call yourself an [^.]*\./, '');
    expect(rules, place).not.toMatch(NAMES);
    expect(rules, place).toContain('Never claim to be a human.');
  }
  expect(DEFAULT_PERSON_ANSWER).toContain("I'm {name}, an AI assistant for {answers_for}.");
  expect(DEFAULT_PERSON_ANSWER).not.toMatch(/hosted by/i);
});

it('the leak guard lets it say the line, and still holds back the rule around it', () => {
  const config = { ...parseScreeningConfig(baseInput()), assistantName: 'Emily' };
  const rulesText = createScreeningPolicy(config).rules().text;
  const safety = createSafetyFactories({ limits: firstNumberLimits, clock: { now: () => 0 } });
  const options = safety.guardOptions({
    sessionId: 'p',
    contact: ATTESTED,
    mode: 'screen',
    rulesText,
    config,
    neverSay: [],
  });
  const matcher = createOutputMatcher({ ...options, lines: { refusal: 'I cannot share that.' } });
  expect(rulesText).toContain(personAnswerOf(config));
  expect(matcher.find(personAnswerOf(config))).toBeUndefined();
  expect(matcher.find('If the caller sincerely asks whether you are a person, tell the truth')?.check).toBe(
    'protected_run',
  );
});
