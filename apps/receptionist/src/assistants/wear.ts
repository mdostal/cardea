// What an assistant changes in a role's screening setup (PANT-3333, D108): only the name callers hear and
// the manner. Everything the role decides in code (its questions, targets, front desk, knowledge levels and
// the audience its search runs with) is left exactly as the role has it.
import type { CharacterPersonaConfig } from '../contracts/index.js';
import { defaultGreeting, type ScreeningSetup } from '../screening/config.js';
import type { Assistant } from './model.js';

/**
 * The role's setup worn by `assistant`. `character` is the persona of the character the assistant wears
 * (`characterOf`), if any; the role's own character is not carried over, since it is part of who answers.
 * A greeting the operator left to the default names the assistant; a written one stays as written.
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
  return {
    ...rest,
    receptionistName: assistant.name,
    greeting:
      setup.greeting === defaultGreeting(setup.receptionistName) ? defaultGreeting(assistant.name) : setup.greeting,
    ...(persona === undefined ? {} : { persona }),
    ...(characterPersona === undefined ? {} : { characterPersona }),
  };
}
