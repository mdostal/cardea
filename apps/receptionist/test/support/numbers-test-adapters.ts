// Three test-only adapters of the reserved `numbers` capability, for the extension proof (R0.16,
// R0.17, B6.9). Nothing in src/ names them: they become setup-able, showable and checkable by being
// registered, and by nothing else. Each has its own settings schema, one protected value under a name
// no other one uses, a doctor check of that value, and a step it asks only for one of its own modes.
import type { AdapterDescriptor, DoctorContext, DoctorFinding, WizardStep } from '@cardea/conversation';
import { z } from 'zod';

/** What one test numbers adapter is, in the terms the extension test checks. */
export interface NumbersTestAdapter {
  descriptor: AdapterDescriptor<'numbers'>;
  /** The name of its one protected value; no other test adapter declares it. */
  secret: string;
  /** Its settings as the scripted answers give them, under the adapter's own field names. */
  settings: Record<string, string>;
  /** The id of the step it asks only for the mode `settings` chooses. */
  conditionalStep: string;
}

interface Spec {
  name: string;
  title: string;
  secret: string;
  modes: readonly [string, ...string[]];
  /** The mode that adds the conditional step, and that step's one text field. */
  when: { mode: string; step: string; field: string; label: string };
  settings: Record<string, string>;
}

function numbersTestAdapter(spec: Spec): NumbersTestAdapter {
  const id = `numbers.${spec.name}` as const;
  const steps: WizardStep[] = [
    {
      id: 'account',
      title: `${spec.title} account`,
      fields: [
        { name: spec.secret, label: `${spec.title} ${spec.secret}`, kind: 'secret', required: true },
        { name: 'mode', label: `${spec.title} mode`, kind: 'choice', required: true, choices: [...spec.modes] },
      ],
    },
    {
      id: spec.when.step,
      title: `${spec.title} ${spec.when.label}`,
      fields: [{ name: spec.when.field, label: spec.when.label, kind: 'text', required: true }],
      when: (answers) => answers.mode === spec.when.mode,
    },
  ];
  const descriptor: AdapterDescriptor<'numbers'> = {
    descriptorVersion: 1,
    id,
    capability: 'numbers',
    title: `${spec.title} (test)`,
    summary: 'A test-only numbers adapter.',
    firstParty: false,
    settingsVersion: 1,
    settingsSchema: z.strictObject({
      mode: z.enum(spec.modes),
      [spec.when.field]: z.string().min(1).optional(),
    }),
    secrets: [{ name: spec.secret, purpose: `Signs ${spec.title} requests.`, required: true, receptionistOnly: true }],
    wizardSteps: steps,
    async doctor(ctx: DoctorContext): Promise<DoctorFinding[]> {
      return (await ctx.hasSecret(spec.secret))
        ? [{ level: 'ok', message: `${id}: ${spec.secret} is set for ${ctx.scopeId}` }]
        : [{ level: 'fail', message: `${id}: ${spec.secret} is not set`, fix: 'Run the setup wizard again.' }];
    },
    create: async () => ({}),
  };
  return { descriptor, secret: spec.secret, settings: spec.settings, conditionalStep: `${id}.${spec.when.step}` };
}

export const NUMBERS_TEST_ADAPTERS: readonly NumbersTestAdapter[] = Object.freeze([
  numbersTestAdapter({
    name: 'test-alder',
    title: 'Alder',
    secret: 'API_KEY',
    modes: ['local', 'national'],
    when: { mode: 'local', step: 'region', field: 'region', label: 'Region' },
    settings: { mode: 'local', region: 'ny' },
  }),
  numbersTestAdapter({
    name: 'test-birch',
    title: 'Birch',
    secret: 'AUTH_TOKEN',
    modes: ['voice', 'sms'],
    when: { mode: 'sms', step: 'sender', field: 'sender', label: 'Sender name' },
    settings: { mode: 'sms', sender: 'Example' },
  }),
  numbersTestAdapter({
    name: 'test-cedar',
    title: 'Cedar',
    secret: 'SIP_PASSWORD',
    modes: ['pool', 'trunk'],
    when: { mode: 'trunk', step: 'trunk', field: 'trunk_host', label: 'Trunk host' },
    settings: { mode: 'trunk', trunk_host: 'sip.example.test' },
  }),
]);
