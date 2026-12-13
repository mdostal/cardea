// The scripted joiner as a meeting-join conformance subject (j3-meeting-join-contract).
import type { JoinerAbilities } from '../../src/contracts/index.js';
import type { JoinOutcome, MeetingJoinSubjectFile } from '../conformance/meeting-join.suite.js';
import {
  EXAMPLE_TARGET_LINK,
  type ScriptedJoinStep,
  type ScriptedTextMedia,
  scriptedJoiner,
} from './scripted-joiner.js';

const REFUSALS = new Set<string>(['not_admitted', 'locked', 'sign_in_required', 'number_not_allowed']);

function stepFor(outcome: JoinOutcome, media: 'text' | 'runtime'): ScriptedJoinStep {
  if (outcome === 'joined') return { state: 'joined', media };
  if (REFUSALS.has(outcome)) return { state: 'refused', reason: outcome as never };
  return { state: 'failed', reason: outcome as never };
}

export function scriptedJoinerSubject(
  id: string,
  abilities: JoinerAbilities,
  media: 'text' | 'runtime',
): MeetingJoinSubjectFile {
  return {
    id,
    abilities,
    outcomes: [
      'joined',
      'not_admitted',
      'locked',
      'sign_in_required',
      'number_not_allowed',
      'unreachable',
      'bad_target',
      'provider_error',
    ],
    async create() {
      const joiner = scriptedJoiner({ id, abilities, media });
      const last = () => joiner.media.at(-1);
      return {
        joiner,
        target: { platform: 'zoom', link: EXAMPLE_TARGET_LINK, displayName: 'Example Desk (AI assistant)' },
        platformCalls: () => joiner.platformCalls,
        platformLeaves: () => joiner.effectiveLeaves,
        next: (outcome) => joiner.script(stepFor(outcome, media)),
        hold: () => joiner.script({ state: 'hold' }),
        admit: () => joiner.admit(),
        speak: (text, speaker) => (last() as ScriptedTextMedia | undefined)?.hear(text, speaker),
        participantJoins: () => last()?.signal('participant_joined'),
        dispose: () => joiner.dispose(),
      };
    },
  };
}
