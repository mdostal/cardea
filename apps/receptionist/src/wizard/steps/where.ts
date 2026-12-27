// The wizard's "Where it runs" choice (D75, s11-where-it-runs). It opens with where Cardea runs:
// this machine (the default), a newly rented server, or the operator’s
// own server, reached over an SSH host they already use; the memory choice follows. Whether the model runs online or
// on the machine is no longer a question of its own (PANT-3459): the model choice offers a model on your own
// computer last, and `where.models` stays only for answers that still give it.
//
// Moving to a server is never done by the wizard itself: apply leaves a pending approval for
// `host.rent` or `where.move`, which a person approves at the terminal (D41).
import type { Answers } from '@cardea/conversation';
import { DIGITALOCEAN, digitaloceanDescriptor } from '../../adapters/host/digitalocean.js';
import { HETZNER, hetznerDescriptor } from '../../adapters/host/hetzner.js';
import { IONOS, ionosDescriptor } from '../../adapters/host/ionos.js';
import { OVH, ovhDescriptor, regions } from '../../adapters/host/ovh-us.js';
import { VULTR, vultrDescriptor } from '../../adapters/host/vultr.js';
import { HOST_CAPABILITY } from '../../adapters/planned.js';
import { originOf } from '../../public-address/service.js';
import { sshHostProblem } from '../../where/host.js';
import { SERVICE_KINDS } from '../../where/service.js';
import { guideLines } from '../guide.js';
import { choiceOptions, plannedOptions } from '../options.js';
import type { CoreWizardStep, PlanStep } from '../plan.js';

export const WHERE_PLACE_KEY = 'where.place';
export const WHERE_BOOT_KEY = 'where.start_at_boot';
export const WHERE_SERVICE_KEY = 'where.service';
export const WHERE_HOST_KEY = 'where.ssh_host';
export const WHERE_MODELS_KEY = 'where.models';
export const WHERE_ADDRESS_KEY = 'where.address';

export const THIS_MACHINE = 'this-machine';
export const OWN_SERVER = 'own-server';
export const PLACES = [THIS_MACHINE, OWN_SERVER, 'rent-server'] as const;
export const MODEL_PLACES = ['hosted', 'local'] as const;

/** The adapter a local model server is reached through. */
export const LOCAL_MODEL_ADAPTER = 'llm.openai-compatible';

/** The rentable hosts whose guide the rent step shows (PANT-3360). */
const RENTABLE: Readonly<Record<string, typeof hetznerDescriptor>> = {
  [HETZNER]: hetznerDescriptor,
  [IONOS]: ionosDescriptor,
  [VULTR]: vultrDescriptor,
  [DIGITALOCEAN]: digitaloceanDescriptor,
};

/** The rentable host's guide as lines, empty for any other place. */
function rentGuide(provider: string): string[] {
  const host = RENTABLE[provider];
  return host === undefined ? [] : guideLines(host);
}

/** Where Ollama, the usual local server, answers on the machine Cardea runs on. */
export const LOCAL_MODEL_ADDRESS = 'http://localhost:11434/v1';

// What each place is, in words (PANT-2746, f20: nine of thirty simulated personas stopped to work out
// whether their front-desk PC or office server was "this machine" or "a server of yours").
export const PLACE_STEP: CoreWizardStep = {
  id: WHERE_PLACE_KEY,
  title: 'Where Cardea runs',
  help: [
    'This machine is the computer you are using now. It can be a laptop, a desk PC or an office server.',
    'A server of yours is another computer you already log in to from here. Cardea is installed there.',
    'Your setup is copied over, but not your keys.',
    'Not sure? Keep this machine.',
  ].join('\n'),
  fields: [
    {
      name: WHERE_PLACE_KEY,
      label: 'Where Cardea runs',
      kind: 'choice',
      required: true,
      choices: [...PLACES],
      default: THIS_MACHINE,
      options: choiceOptions({ name: WHERE_PLACE_KEY, choices: PLACES }),
    },
  ],
};

const RENT_STEP: CoreWizardStep = {
  id: 'where.provider',
  title: 'Rent a server for me',
  help: [
    'You see the monthly price before tax first. Nothing is ordered until you approve it at the terminal.',
    'Once the server exists, Cardea installs it with a certificate for the web name you type here.',
    'Make its DNS record where you bought the name when Cardea tells you the address.',
  ].join('\n'),
  fields: [
    {
      name: 'where.provider',
      kind: 'choice',
      label: 'Server provider',
      choices: [OVH, HETZNER, IONOS, VULTR, DIGITALOCEAN],
      default: OVH,
      required: true,
      options: [
        ...choiceOptions({ name: 'where.provider', choices: [OVH, HETZNER, IONOS, VULTR, DIGITALOCEAN] }),
        ...plannedOptions(HOST_CAPABILITY),
      ],
    },
    {
      name: 'where.region',
      kind: 'choice',
      label: 'Server location',
      choices: [...regions],
      default: regions[0],
      required: true,
    },
  ],
};
// Only OVH US is installed after the order, so only it asks the name scripts/install-server gets a certificate
// for (PANT-3688).
const OVH_RENT_STEP: CoreWizardStep = {
  ...RENT_STEP,
  fields: [
    ...RENT_STEP.fields,
    {
      name: WHERE_ADDRESS_KEY,
      kind: 'text',
      label: "Web name for calls, like calls.example.org (callers' phone company sends calls there)",
      required: true,
    },
  ],
  check(answers) {
    const address = answers[WHERE_ADDRESS_KEY];
    if (typeof address !== 'string' || address.trim() === '') return 'Type the web name for calls.';
    try {
      originOf(address);
    } catch (error) {
      return (error as Error).message;
    }
    return undefined;
  },
};
export function wantsRental(answers: Answers): boolean {
  return answers[WHERE_PLACE_KEY] === 'rent-server';
}
// "Boot" in words, and what it means for calls (PANT-2746, f40, f12).
export const BOOT_STEP: CoreWizardStep = {
  id: WHERE_BOOT_KEY,
  title: 'Start when the computer turns on',
  help: [
    'Cardea can start by itself each time you turn this computer on. It costs nothing.',
    'Either way, calls are answered only while this computer is on and awake.',
  ].join('\n'),
  fields: [
    {
      name: WHERE_BOOT_KEY,
      label: 'Start Cardea when this computer turns on?',
      kind: 'boolean',
      required: true,
      default: false,
      labels: { yes: 'start by itself', no: 'I start it by hand' },
    },
  ],
};

export const SERVICE_STEP: CoreWizardStep = {
  id: WHERE_SERVICE_KEY,
  title: 'How it starts',
  help: 'Not sure? Keep the first. The second is for people who already use containers.',
  fields: [
    {
      name: WHERE_SERVICE_KEY,
      label: 'How Cardea starts',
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
    'Type the name you use after "ssh" to log in there, for example me@my-server.',
    'Logging in must already work without a password.',
    'The server needs Node 24.15 or newer. This is checked before anything is installed.',
  ].join('\n'),
  fields: [{ name: WHERE_HOST_KEY, label: 'Server name', kind: 'text', required: true }],
  check(answers) {
    const host = answers[WHERE_HOST_KEY];
    return typeof host === 'string' ? sshHostProblem(host.trim()) : 'Type the server name.';
  },
};

export const MODELS_STEP: CoreWizardStep = {
  id: WHERE_MODELS_KEY,
  title: 'Where the model runs',
  help: 'Online is quick to set up and needs a key. On your own computer nothing is sent out, but the computer must be fast enough.\nAfter setup, Cardea tests the speed and tells you if it is too slow for calls.',
  fields: [
    {
      name: WHERE_MODELS_KEY,
      label: 'Where the model runs',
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
  return !wantsRental(answers) && !wantsOwnServer(answers) && answers[WHERE_BOOT_KEY] === true;
}

export function wantsLocalModel(answers: Answers): boolean {
  return answers[WHERE_MODELS_KEY] === 'local';
}

/**
 * True once the model section is set up with a model from a provider: the model choice then suggests the
 * recommended model, since without one the receptionist cannot hold a conversation (PANT-3162, walkthrough #2).
 * Skipped, the section leaves the model unset and asks for no key (B6.6); a script still takes its default.
 */
export function setsUpHostedModel(answers: Answers): boolean {
  return answers['model.skip'] === false && !wantsLocalModel(answers);
}

/** True when the answers set up a phone number (the phone section is not skipped and the phone is chosen). */
function setsUpPhone(answers: Answers): boolean {
  return answers['phone.skip'] !== true && answers['reach.phone'] === true;
}

// A phone line that stays silent after a restart until someone runs `cardea start` looks broken, so with a
// phone number "start at boot" is suggested (PANT-3162, walkthrough #19). A script still takes its default.
function bootStep(answers: Answers): CoreWizardStep {
  if (!setsUpPhone(answers)) return BOOT_STEP;
  return { ...BOOT_STEP, fields: BOOT_STEP.fields.map((field) => ({ ...field, suggested: true })) };
}

/** The "where it runs" questions that apply to these answers, before the memory choice. */
export function whereSteps(answers: Answers): CoreWizardStep[] {
  // Hetzner, IONOS and DigitalOcean prices need the account token, which only the terminal takes (D41), and
  // Vultr offers a plan per size and region, so setup stops at the choice and the quote and rental continue at
  // the terminal.
  const provider = answers['where.provider'];
  if (
    wantsRental(answers) &&
    (provider === HETZNER || provider === IONOS || provider === VULTR || provider === DIGITALOCEAN)
  )
    return [
      PLACE_STEP,
      {
        ...RENT_STEP,
        help: [`Continue with cardea host quote --provider ${provider} at the terminal.`, ...rentGuide(provider)].join(
          '\n',
        ),
        fields: RENT_STEP.fields.slice(0, 1),
      },
    ];
  if (wantsRental(answers))
    return [PLACE_STEP, { ...OVH_RENT_STEP, help: [OVH_RENT_STEP.help, ...guideLines(ovhDescriptor)].join('\n') }];
  if (wantsOwnServer(answers)) return [PLACE_STEP, HOST_STEP];
  return [PLACE_STEP, bootStep(answers), ...(answers[WHERE_BOOT_KEY] === true ? [SERVICE_STEP] : [])];
}

/**
 * The questions of the model section before the model choice itself (PANT-3395: a section of its own). None
 * since PANT-3459: 16 of 18 simulated people read "Where the model runs" as where Cardea runs. Answers that still
 * give `where.models` keep it as a question of the plan, answered, so they apply as before and nothing more is asked.
 */
export function modelSteps(answers: Answers): CoreWizardStep[] {
  return answers[WHERE_MODELS_KEY] === undefined ? [] : [MODELS_STEP];
}

/**
 * With "local", Enter at the model choice takes the OpenAI-compatible adapter, and its address
 * defaults to the local server's; the operator may still choose any other.
 */
export function preferLocalModel(steps: readonly PlanStep[], answers: Answers): void {
  // A model on your own computer, chosen at the one model question (PANT-3459), starts at the local server's address.
  if (!wantsLocalModel(answers)) {
    if (answers['adapters.llm'] !== LOCAL_MODEL_ADAPTER) return;
    for (const field of steps.flatMap((step) => step.fields))
      if (field.name === `${LOCAL_MODEL_ADAPTER}.baseUrl` && field.default === undefined)
        field.default = LOCAL_MODEL_ADDRESS;
    return;
  }
  for (const step of steps) {
    // The recommendation is for a hosted model; this person chose their own computer.
    if (step.id === 'adapters.llm') step.help = 'You chose your own computer, so that one is ticked.';
    for (const field of step.fields) {
      if (field.name === 'adapters.llm' && field.choices?.includes(LOCAL_MODEL_ADAPTER)) {
        field.default = LOCAL_MODEL_ADAPTER;
        delete field.silent;
        // No hosted provider is marked recommended either: one was picked over the ticked one by its mark (PANT-3452).
        for (const option of field.options ?? []) option.label = option.label.replace(/ \(recommended\)$/, '');
      }
      if (field.name === `${LOCAL_MODEL_ADAPTER}.baseUrl` && field.default === undefined) {
        field.default = LOCAL_MODEL_ADDRESS;
      }
    }
  }
}
