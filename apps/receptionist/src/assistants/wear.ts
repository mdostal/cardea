// What an assistant changes in a role's screening setup (PANT-3333, D108): only the name callers hear and
// the manner. Everything the role decides in code (its questions, targets, front desk, knowledge levels and
// the audience its search runs with) is left exactly as the role has it.
import { sameName } from '../character/meeting-name.js';
import type { CharacterPersonaConfig } from '../contracts/index.js';
import { defaultGreeting, renderGreeting, type ScreeningSetup, teamGreeting } from '../screening/config.js';
import { spokenName } from '../store/answers-for.js';
import type { Assistant } from './model.js';

/**
 * The role's setup worn by `assistant`. `character` is the persona of the character the assistant wears
 * (`character`, a library id), if any; the role's own character is not carried over, since it is part of who answers.
 * The caller still hears whom the role answers for: `receptionistName` stays, and the assistant's name goes beside it.
 * A greeting the operator left to the default names both; a written one stays as written, with
 * `{name}` and `{answers_for}` filled in.
 */
export function wearAssistant(
  setup: ScreeningSetup,
  assistant: Pick<Assistant, 'name' | 'personality'>,
  character?: CharacterPersonaConfig,
): ScreeningSetup {
  const { tone, bio } = assistant.personality;
  const characterPersona: CharacterPersonaConfig | undefined =
    character === undefined && tone === undefined && bio === undefined
      ? undefined
      : {
          ...character,
          ...(tone === undefined ? {} : { tone }),
          ...(bio === undefined ? {} : { bio }),
        };
  // The role keeps its job (`persona.role`); its tone and bio give way to the assistant's manner.
  const roleJob = setup.persona?.role;
  const roleTone = tone ?? character?.tone ?? setup.persona?.tone;
  const persona =
    roleJob === undefined && roleTone === undefined
      ? undefined
      : { ...(roleJob === undefined ? {} : { role: roleJob }), ...(roleTone === undefined ? {} : { tone: roleTone }) };
  const { persona: _rolePersona, characterPersona: _roleCharacter, ...rest } = setup;
  const assistantName = sameName(spokenName(assistant.name), setup.receptionistName) ? undefined : assistant.name;
  const unwritten = [defaultGreeting, teamGreeting].find((of) => setup.greeting === of(setup.receptionistName));
  return {
    ...rest,
    ...(assistantName === undefined ? {} : { assistantName }),
    greeting:
      unwritten?.(setup.receptionistName, assistantName) ??
      renderGreeting(setup.greeting, setup.receptionistName, assistantName),
    ...(persona === undefined ? {} : { persona }),
    ...(characterPersona === undefined ? {} : { characterPersona }),
  };
}
