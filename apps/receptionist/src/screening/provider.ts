// The screening RulesProvider (s1-screening-policy): the only producer of the
// receptionist's `TrustedRules`. Its sole input is the operator's screening
// config; facts, turns and memory are not parameters, so caller content
// cannot reach the rules or change their hash (catalogue case 4).
import { createRulesProvider, type RulesProvider, rulesHash, type TrustedRules } from '@cardea/conversation';
import { chattinessOf, type ScreeningConfig } from '../contracts/index.js';
import { deskAbilities, deskFor } from './desk.js';
import {
  ACCOUNT_RULES_SUFFIX,
  ANSWERING_RULES_VERSION,
  type AnsweringRules,
  BOOKING_RULES_SUFFIX,
  CHATTINESS_RULES_SUFFIX,
  FILLERS_RULES_SUFFIX,
  fixedRulesText,
  HEAR_OUT_NO_PAGE_RULES_SUFFIX,
  HEAR_OUT_RULES_SUFFIX,
  MEETING_HOST_RULES_SUFFIX,
  MEETING_RULES_SUFFIX,
  MEETING_STANCE_RULES_SUFFIX,
  MENTION_FIRST_RULES_SUFFIX,
  operatorBlockText,
  RULES_VERSION,
  type ScreeningPlace,
  SELLERS_RULES_SUFFIX,
} from './rules-text.js';

export interface ScreeningRulesProvider extends RulesProvider {
  /** SHA-256 of the rules text, which starts with the rules version. */
  readonly rulesHash: string;
  readonly version: string;
}

function withoutResearch(desk: ScreeningConfig['desk']): { desk?: ScreeningConfig['desk'] } {
  if (desk?.research === undefined) return desk === undefined ? {} : { desk };
  const { research: _hostOnly, ...rest } = desk;
  return { desk: rest };
}

/**
 * Builds the rules once, from the config as it is now. The chattiness comes from the config (the receptionist's
 * setting, else its character's) and adds its suffix to the version, so it is part of the rules hash.
 */
function provide(
  given: ScreeningConfig,
  base: string,
  answering?: AnsweringRules,
  place?: ScreeningPlace,
): ScreeningRulesProvider {
  // A host puts nobody through, so its rules name no target and offer no transfer (PANT-3281). Only a host uses the
  // research of a booking (PANT-3342): anywhere else its findings are dropped before the rules are built.
  const config =
    place === 'meeting_host' ? { ...given, forwardTargets: [] } : { ...given, ...withoutResearch(given.desk) };
  const chattiness = chattinessOf(config);
  // What it offers when asked what it can do (PANT-3003): only what is on under these rules, whatever was written.
  const desk = deskFor(
    config.desk,
    deskAbilities({
      config,
      answering: answering?.whenUnknown !== undefined || answering?.accounts === true,
      booking: answering?.booking === true,
    }),
  );
  // Fillers (`persona.fillers`, PANT-3003): already off on a typed channel when the config was loaded.
  const fillers = config.desk?.fillers === true;
  const version = `${base}${CHATTINESS_RULES_SUFFIX[chattiness]}${fillers ? FILLERS_RULES_SUFFIX : ''}`;
  const provider = createRulesProvider({
    shipped: fixedRulesText(config.forwardTargets.length > 0, version, answering, place, chattiness, fillers),
    operator: [operatorBlockText({ ...config, desk })],
  });
  const rules: TrustedRules = provider.rules();
  return Object.freeze({ rules: () => rules, rulesHash: rulesHash(rules), version });
}

/** The rules of a receptionist that answers no questions. `version` is for tests of the version bump; production uses `RULES_VERSION`. */
export function createScreeningRulesProvider(
  config: ScreeningConfig,
  version: string = RULES_VERSION,
): ScreeningRulesProvider {
  return provide(config, version);
}

function answeringVersion(answering: AnsweringRules, place: ScreeningPlace = 'call'): string {
  // Hearing out also holds in a meeting it screens or hosts (PANT-3540); the decline rules only on a call.
  const hearsOut = place === 'call' || place === 'meeting' || place === 'meeting_host';
  const base = answering.whenUnknown !== undefined ? ANSWERING_RULES_VERSION : RULES_VERSION;
  const accounts = answering.accounts === true ? ACCOUNT_RULES_SUFFIX : '';
  const mention = answering.mentionFirst === true && place === 'call' ? MENTION_FIRST_RULES_SUFFIX : '';
  const booking = answering.booking === true ? BOOKING_RULES_SUFFIX : '';
  const sellers =
    answering.sellers !== true
      ? ''
      : answering.hearOut === true
        ? hearsOut
          ? answering.onePager === false
            ? HEAR_OUT_NO_PAGE_RULES_SUFFIX
            : HEAR_OUT_RULES_SUFFIX
          : ''
        : place === 'call'
          ? SELLERS_RULES_SUFFIX
          : '';
  return `${base}${accounts}${mention}${booking}${sellers}`;
}

/** The rules of a receptionist that may answer questions from its public knowledge and/or account records. */
export function createAnsweringRulesProvider(
  config: ScreeningConfig,
  answering: AnsweringRules,
): ScreeningRulesProvider {
  return provide(config, answeringVersion(answering), answering);
}

/** How the receptionist is in a meeting: hosting it, taking part as a guest, or screening it as a call. */
export type MeetingStance = 'host' | 'meeting' | 'screen';

/**
 * The rules in a meeting, with or without answering questions: a text and a version of their own. With the
 * stance `host` (PANT-3281) it runs the meeting, with `meeting` (PANT-2716) it takes part in it, and with
 * `screen` it screens it as a call.
 */
export function createMeetingRulesProvider(
  config: ScreeningConfig,
  answering?: AnsweringRules,
  stance: MeetingStance = 'screen',
): ScreeningRulesProvider {
  const version = (place: ScreeningPlace) =>
    answering === undefined ? RULES_VERSION : answeringVersion(answering, place);
  if (stance === 'host') {
    return provide(config, `${version('meeting_host')}${MEETING_HOST_RULES_SUFFIX}`, answering, 'meeting_host');
  }
  return stance === 'meeting'
    ? provide(config, `${version('meeting_stance')}${MEETING_STANCE_RULES_SUFFIX}`, answering, 'meeting_stance')
    : provide(config, `${version('meeting')}${MEETING_RULES_SUFFIX}`, answering, 'meeting');
}
