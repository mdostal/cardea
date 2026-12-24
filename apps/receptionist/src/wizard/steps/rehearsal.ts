import type { Answers } from '@cardea/conversation';
import { defaultGreeting } from '../../screening/config.js';
import type { CoreWizardStep } from '../plan.js';
import type { RolesOnFile } from './roles.js';

// A rehearsal must work without a provider key. Never pass draft settings to a live model.
export function rehearsal(answers: Answers, roles?: RolesOnFile): CoreWizardStep[] {
  const slug = answers['role.assistant'];
  const name =
    slug === answers.slug
      ? undefined
      : slug === answers['assistant.slug']
        ? answers['assistant.name']
        : roles?.assistants.find((a) => a.slug === slug)?.name;
  const greeting = defaultGreeting(
    String(answers.brand ?? 'your business'),
    typeof name === 'string' ? name : undefined,
  );
  const caller = answers['practice.caller'];
  const first: CoreWizardStep = {
    id: 'practice',
    title: 'Try a call',
    help: `Play the caller in a short practice conversation. These are sample replies. You can try the live model after setup.\n${greeting}`,
    fields: [
      {
        name: 'practice.caller',
        kind: 'choice',
        required: true,
        label: 'Your reply',
        choices: ['later', 'message', 'transfer'],
        default: 'later',
        options: [
          { value: 'later', label: 'Skip for now' },
          { value: 'message', label: 'I’m Sam. Can I leave a message?' },
          { value: 'transfer', label: 'This is Sam. Can you put me through?' },
        ],
      },
    ],
  };
  if (caller !== 'message' && caller !== 'transfer') return [first];
  const brief = answers['persona.sound'] === 'brief';
  const lead = brief ? '' : answers['persona.sound'] === 'polished' ? 'Thank you, Sam. ' : 'Sure, Sam. ';
  return [
    first,
    {
      id: 'practice.reply',
      title: 'Your assistant replies',
      help: lead + (caller === 'message' ? 'What message should I pass along?' : 'What’s the call about?'),
      fields: [
        {
          name: 'practice.finish',
          kind: 'choice',
          label: 'Your reply',
          required: true,
          default: 'end',
          choices: ['end'],
          options: [{ value: 'end', label: 'Thanks, that’s all I needed.' }],
        },
      ],
    },
  ];
}
