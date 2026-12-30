// The screening policy the host plugs into the engine (s1-screening-policy):
// the trusted rules, the action gate and the opening line, all from one
// operator config.
import type { ConversationState, DecisionAction, TrustedRules } from '@cardea/conversation';
import type { ScreeningConfig, ScreeningPolicy } from '../contracts/index.js';
import { SOMEBODY } from '../store/answers-for.js';
import { renderGreeting } from './config.js';
import { createActionGate, type PolicyGate, sanitiseFacts } from './gate.js';
import { nextRequiredQuestion, progressNotice } from './progress.js';
import {
  createAnsweringRulesProvider,
  createMeetingRulesProvider,
  createScreeningRulesProvider,
  type MeetingStance,
  type ScreeningRulesProvider,
} from './provider.js';
import type { AnsweringRules } from './rules-text.js';

export interface ScreeningPolicyHandle extends ScreeningPolicy {
  gate: PolicyGate;
  readonly rulesHash: string;
  sanitiseFacts(facts: Readonly<Record<string, unknown>>): Record<string, string>;
  /** Which screening questions are answered and which are left, by id only. */
  progressNotice(
    facts: Readonly<Record<string, unknown>>,
    known?: ReadonlySet<string>,
    weighing?: boolean,
    talk?: string,
  ): string;
  /** The operator's wording of the first required question without an answer, if one is left. */
  nextRequiredQuestion(facts: Readonly<Record<string, unknown>>, known?: ReadonlySet<string>): string | undefined;
  /** Fact keys the model may record besides the screening question ids. */
  readonly factKeys?: readonly string[];
  /** Every rules text `rules` may give in this conversation, when there is more than one (`meetings.stance` `auto`). */
  readonly rulesTexts?: readonly TrustedRules[];
  /** Skip the phone host's screening prompts and reply shaping when taking part. */
  readonly takingPart?: boolean;
}

/** The fact a meeting keeps the name of whoever gave it under (PANT-2716). */
export const NAME_FACT = 'name';

/** `answering` adds the rules for answering questions; without it the text is the one of a receptionist that does not. */
export function createScreeningPolicy(config: ScreeningConfig, answering?: AnsweringRules): ScreeningPolicyHandle {
  const provider =
    answering === undefined ? createScreeningRulesProvider(config) : createAnsweringRulesProvider(config, answering);
  const { receptionistName } = config;
  const messageOnly =
    receptionistName === SOMEBODY
      ? 'Hello. I cannot put you through right now, but I can take a message. May I have your name?'
      : `Hello, you have reached ${receptionistName}. ${receptionistName} is not taking calls right now, but I can take a message. May I have your name?`;
  return policyOver(config, provider, (mode) =>
    mode === 'screen' ? renderGreeting(config.greeting, receptionistName) : messageOnly,
  );
}

/**
 * The policy in a meeting (j3-meeting-screening): the rules of `IN_A_MEETING`, and the fixed first line
 * the meeting gives for each mode in place of the greeting. With the stance `screen` the gate and the
 * questions are a call's, except that the model's `end` is withheld: in a meeting it leaves when the
 * meeting ends, when it is asked to, or when the operator says so (PANT-2716), never because somebody
 * said they were dropping off. With the stance `meeting` it takes part instead: no screening question is
 * asked, only an opted-in appointment request may pass, and the notice says whether a name is already recorded.
 * With the stance `host` (PANT-3281) it runs the meeting: ending its part and taking a message pass too, and
 * nobody is put through. Its end is held back while `proposeEnd` returns true: the meeting then asks first
 * whether there is anything else, and ends the call itself after a short quiet (PANT-3307).
 *
 * `stance` as a function is `meetings.stance` `auto`: read at every use, so that a meeting that grows from one
 * other person to several changes from the host's rules and gate to the guest's, both at once.
 */
export function meetingScreeningPolicy(
  openingLine: (mode: 'screen' | 'message_only') => string,
  stance: MeetingStance | (() => 'host' | 'meeting'),
  proposeEnd?: () => boolean,
  allowed?: (tool: import('../meetings/call-tools.js').Tool) => boolean,
): (config: ScreeningConfig, answering?: AnsweringRules) => ScreeningPolicyHandle {
  if (allowed)
    return (config, answering) => {
      const base = meetingScreeningPolicy(openingLine, stance, proposeEnd)(config, answering);
      const gate = (action: DecisionAction, state: ConversationState, known?: ReadonlySet<string>) => {
        const decision = base.gate(action, state, known);
        if (!decision || decision.type === 'end') return decision;
        const tool = decision.type === 'forward' || decision.type === 'take_message' ? decision.type : 'book';
        return allowed(tool) ? decision : null;
      };
      return { ...base, gate: Object.assign(gate, { check: base.gate.check }) };
    };
  if (typeof stance === 'function') return changingPolicy(openingLine, stance, proposeEnd);
  return (config, answering) => {
    const handle = policyOver(config, createMeetingRulesProvider(config, answering, stance), openingLine);
    const { gate: screening } = handle;
    if (stance === 'screen') {
      const gate = (action: DecisionAction, state: ConversationState, known?: ReadonlySet<string>) =>
        action.type === 'end' ? null : screening(action, state, known);
      return Object.freeze({ ...handle, gate: Object.assign(gate, { check: screening.check }) });
    }
    return Object.freeze({
      ...handle,
      gate: Object.assign(
        (action: DecisionAction, state: ConversationState, known?: ReadonlySet<string>): DecisionAction | null => {
          // A host's own end first asks whether there is anything else, where the meeting can do that (PANT-3307).
          if (stance === 'host' && action.type === 'end' && proposeEnd?.() === true) return null;
          // What a host may do. A time is only ever requested here, and no question has to be answered first.
          if (stance === 'host' && (action.type === 'end' || action.type === 'take_message')) return action;
          if (!answering?.booking || action.type !== 'select') return null;
          if (stance === 'host') return { type: 'select', optionId: action.optionId };
          const checked = screening(action, state, known);
          return checked?.type === 'select' ? checked : null;
        },
        { check: screening.check },
      ),
      progressNotice: takingPartNotice,
      nextRequiredQuestion: () => undefined,
      takingPart: true,
      factKeys: [NAME_FACT],
    });
  };
}

/** Host or guest, as `stance` says at the moment: the rules and the gate always come from the same one. */
function changingPolicy(
  openingLine: (mode: 'screen' | 'message_only') => string,
  stance: () => 'host' | 'meeting',
  proposeEnd?: () => boolean,
): (config: ScreeningConfig, answering?: AnsweringRules) => ScreeningPolicyHandle {
  return (config, answering) => {
    const host = meetingScreeningPolicy(openingLine, 'host', proposeEnd)(config, answering);
    const guest = meetingScreeningPolicy(openingLine, 'meeting')(config, answering);
    const now = () => (stance() === 'host' ? host : guest);
    return Object.freeze({
      ...guest,
      rules: () => now().rules(),
      rulesTexts: Object.freeze([host.rules(), guest.rules()]),
      // The rules the conversation began with, as its record names them.
      rulesHash: now().rulesHash,
      gate: Object.assign(
        (action: DecisionAction, state: ConversationState, known?: ReadonlySet<string>) =>
          now().gate(action, state, known),
        { check: guest.gate.check },
      ),
    });
  };
}

/** Where a meeting the receptionist takes part in stands: whether a name is recorded, never the name itself. */
function takingPartNotice(facts: Readonly<Record<string, unknown>>): string {
  const name = facts[NAME_FACT];
  const named = typeof name === 'string' && name.trim() !== '';
  return named
    ? 'Do not ask the screening questions. A name is recorded under "name": never ask for a name again. If the person corrects it, record the correction under "name".'
    : 'Do not ask the screening questions. No name is recorded: ask for one at most once, and only if the meeting needs it.';
}

function policyOver(
  config: ScreeningConfig,
  provider: ScreeningRulesProvider,
  openingLine: (mode: 'screen' | 'message_only') => string,
): ScreeningPolicyHandle {
  return Object.freeze({
    rules: provider.rules,
    rulesHash: provider.rulesHash,
    gate: createActionGate(config),
    openingLine,
    sanitiseFacts: (facts: Readonly<Record<string, unknown>>) => sanitiseFacts(config, facts),
    progressNotice: (
      facts: Readonly<Record<string, unknown>>,
      known?: ReadonlySet<string>,
      weighing?: boolean,
      talk?: string,
    ) => progressNotice(config, facts, known, weighing, talk),
    nextRequiredQuestion: (facts: Readonly<Record<string, unknown>>, known?: ReadonlySet<string>) =>
      nextRequiredQuestion(config, facts, known),
  });
}
