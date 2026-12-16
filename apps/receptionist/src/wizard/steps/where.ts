// The wizard's "Where it runs" choice (D75, s11-where-it-runs). It opens with where Cardea runs:
// this machine (the default, with an optional user service that starts it at boot) or the operator's
// own server, reached over an SSH host they already use. Then whether the model is hosted or runs on
// the machine through an OpenAI-compatible server such as Ollama; the model and memory choices follow.
//
// Moving to a server is never done by the wizard itself: apply leaves a pending approval for
// `where.move`, which a person approves at the terminal (D41).
import type { Answers } from '@cardea/conversation';
import { sshHostProblem } from '../../where/host.js';
import { SERVICE_KINDS } from '../../where/service.js';
import type { CoreWizardStep, PlanStep } from '../plan.js';

export const WHERE_PLACE_KEY = 'where.place';
export const WHERE_BOOT_KEY = 'where.start_at_boot';
export const WHERE_SERVICE_KEY = 'where.service';
export const WHERE_HOST_KEY = 'where.ssh_host';
export const WHERE_MODELS_KEY = 'where.models';

export const THIS_MACHINE = 'this-machine';
export const OWN_SERVER = 'own-server';
export const PLACES = [THIS_MACHINE, OWN_SERVER] as const;
export const MODEL_PLACES = ['hosted', 'local'] as const;

/** The adapter a local model server is reached through. */
export const LOCAL_MODEL_ADAPTER = 'llm.openai-compatible';
/** Where Ollama, the usual local server, answers on the machine Cardea runs on. */
export const LOCAL_MODEL_ADDRESS = 'http://localhost:11434/v1';

export const PLACE_STEP: CoreWizardStep = {
  id: WHERE_PLACE_KEY,
  title: 'Where Cardea runs',
  help: [
    'this-machine: here, as now (the default). It can start at boot as a user service.',
    'own-server: a server of yours that you already reach with ssh. Cardea is installed there and',
    'this receptionist is copied over without its secrets; you approve the move at the terminal first.',
  ].join('\n'),
  fields: [
    {
      name: WHERE_PLACE_KEY,
      label: 'Where Cardea runs',
      kind: 'choice',
      required: true,
      choices: [...PLACES],
      default: THIS_MACHINE,
    },
  ],
};

export const BOOT_STEP: CoreWizardStep = {
  id: WHERE_BOOT_KEY,
  title: 'Start at boot',
  help: 'Install a user service so Cardea starts when this machine does. Nothing needs root.',
  fields: [
    {
      name: WHERE_BOOT_KEY,
      label: 'Start Cardea at boot?',
      kind: 'boolean',
      required: true,
      default: false,
      labels: { yes: 'start at boot', no: 'start it by hand' },
    },
  ],
};

export const SERVICE_STEP: CoreWizardStep = {
  id: WHERE_SERVICE_KEY,
  title: 'How it starts',
  help: [
    'systemd: a systemd user unit that runs Cardea with this Node (the default).',
    "podman: a Podman container built from Cardea's Dockerfile, started by a systemd user unit.",
  ].join('\n'),
  fields: [
    {
      name: WHERE_SERVICE_KEY,
      label: 'Service',
      kind: 'choice',
      required: true,
      choices: [...SERVICE_KINDS],
      default: 'systemd',
    },
  ],
};

export const HOST_STEP: CoreWizardStep = {
  id: WHERE_HOST_KEY,
  title: 'Your server',
  help: [
    'The SSH host, as you type it after ssh: a name from your SSH config or user@host.',
    '"ssh <host> true" must already work without a password prompt. The server needs Node 24.15 or',
    'newer with npm, or Podman, and a systemd user manager; the move checks before it installs anything.',
  ].join('\n'),
  fields: [{ name: WHERE_HOST_KEY, label: 'SSH host', kind: 'text', required: true }],
  check(answers) {
    const host = answers[WHERE_HOST_KEY];
    return typeof host === 'string' ? sshHostProblem(host.trim()) : 'Type the SSH host.';
  },
};

export const MODELS_STEP: CoreWizardStep = {
  id: WHERE_MODELS_KEY,
  title: 'Where the model runs',
  help: [
    'hosted: a model provider you have a key for (Gemini first). Fast enough for calls.',
    `local: a model server on the machine Cardea runs on that speaks the OpenAI API, such as Ollama at ${LOCAL_MODEL_ADDRESS}.`,
    'A check call times it after setup (cardea where model check); one too slow for calls gets a warning.',
  ].join('\n'),
  fields: [
    {
      name: WHERE_MODELS_KEY,
      label: 'Model',
      kind: 'choice',
      required: true,
      choices: [...MODEL_PLACES],
      default: 'hosted',
    },
  ],
};

export function wantsOwnServer(answers: Answers): boolean {
  return answers[WHERE_PLACE_KEY] === OWN_SERVER;
}

export function wantsServiceAtBoot(answers: Answers): boolean {
  return !wantsOwnServer(answers) && answers[WHERE_BOOT_KEY] === true;
}

export function wantsLocalModel(answers: Answers): boolean {
  return answers[WHERE_MODELS_KEY] === 'local';
}

/** The "where it runs" questions that apply to these answers, before the model and memory choices. */
export function whereSteps(answers: Answers): CoreWizardStep[] {
  if (wantsOwnServer(answers)) return [PLACE_STEP, HOST_STEP, MODELS_STEP];
  return [PLACE_STEP, BOOT_STEP, ...(answers[WHERE_BOOT_KEY] === true ? [SERVICE_STEP] : []), MODELS_STEP];
}

/**
 * With "local", Enter at the model choice takes the OpenAI-compatible adapter, and its address
 * defaults to the local server's; the operator may still choose any other.
 */
export function preferLocalModel(steps: readonly PlanStep[], answers: Answers): void {
  if (!wantsLocalModel(answers)) return;
  for (const step of steps) {
    for (const field of step.fields) {
      if (field.name === 'adapters.llm' && field.choices?.includes(LOCAL_MODEL_ADAPTER)) {
        field.default = LOCAL_MODEL_ADAPTER;
        delete field.silent;
      }
      if (field.name === `${LOCAL_MODEL_ADAPTER}.baseUrl` && field.default === undefined) {
        field.default = LOCAL_MODEL_ADDRESS;
      }
    }
  }
}
