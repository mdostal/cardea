import type { Answers } from '@cardea/conversation';
import { withApprovalsStore } from '../../control/approvals/store.js';
import type { HomePath } from '../../home/resolve.js';
import type { SetupBy } from '../../operations/types.js';
import { OPERATOR_ADDRESS_PROVIDER_IDS, OPERATOR_PROVIDER_KEY, OPERATOR_URL_KEY } from '../../operator-address/port.js';
import type { OperatorAddressService } from '../../operator-address/service.js';
import type { CoreWizardStep } from '../plan.js';

export const ADDRESS_STEP: CoreWizardStep = {
  id: OPERATOR_PROVIDER_KEY,
  title: 'See Cardea on your phone',
  help: 'This opens the Cardea screens on your own phone. Nobody else can reach them.\nTailscale is a free app that links your own devices. Its name for this computer appears in a public list, but only your devices can open it. Its Funnel feature must be off.\nNot sure? Keep this computer only.',
  fields: [
    {
      name: OPERATOR_PROVIDER_KEY,
      label: 'How will your phone reach Cardea?',
      kind: 'choice',
      required: true,
      choices: [...OPERATOR_ADDRESS_PROVIDER_IDS],
      default: 'none',
    },
  ],
};
export const ADDRESS_URL_STEP: CoreWizardStep = {
  id: OPERATOR_URL_KEY,
  title: 'Your private address',
  help: 'It must start with https:// and your phone must trust it. Whoever runs your network can set it up. They must pass on the original Host header.',
  fields: [{ name: OPERATOR_URL_KEY, label: 'Private web address', kind: 'text', required: true }],
};

export async function settleAddress(
  service: OperatorAddressService | undefined,
  home: HomePath,
  answers: Answers,
  by: SetupBy,
): Promise<string[]> {
  const provider = OPERATOR_ADDRESS_PROVIDER_IDS.find((id) => id === answers[OPERATOR_PROVIDER_KEY]);
  // Adding another receptionist with the default must never remove an install-wide address.
  if (!provider || provider === 'none') return [];
  const input = { provider, ...(provider === 'own_url' ? { url: String(answers[OPERATOR_URL_KEY] ?? '') } : {}) };
  try {
    if (by.via !== 'cli' || by.confirmedVia !== 'prompt') {
      const pending = await withApprovalsStore(home, (store) =>
        store.request({
          operation: 'operator_address.set',
          input,
          summary: `Set the private operator address using ${input.url ?? provider} after checking it.`,
          surface: by.via,
        }),
      );
      // The finished page shows this note as the approval itself, approved in place (PANT-3649).
      return [`Your phone needs terminal approval. Run cardea approve ${pending.id}.`];
    }
    if (!service) throw new Error('Operator address setup is unavailable.');
    return (await service.set(home, input, { via: 'cli' })).lines;
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    return [
      by.onPage === true
        ? `Your phone was not set up. ${why} Set it up later under Settings, Where it runs.`
        : `Your phone was not set up. ${why} Retry with cardea operator-address set --provider ${provider}${provider === 'own_url' ? ' --url <address>' : ''}.`,
    ];
  }
}
