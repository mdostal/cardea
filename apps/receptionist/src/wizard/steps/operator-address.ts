import type { Answers } from '@cardea/conversation';
import { withApprovalsStore } from '../../control/approvals/store.js';
import type { HomePath } from '../../home/resolve.js';
import type { SetupBy } from '../../operations/types.js';
import { OPERATOR_ADDRESS_PROVIDER_IDS, OPERATOR_PROVIDER_KEY, OPERATOR_URL_KEY } from '../../operator-address/port.js';
import type { OperatorAddressService } from '../../operator-address/service.js';
import type { CoreWizardStep } from '../plan.js';

export const ADDRESS_STEP: CoreWizardStep = {
  id: OPERATOR_PROVIDER_KEY,
  title: 'Your phone',
  help: 'Open Cardea privately on your phone. Tailscale uses your tailnet only. The ts.net name appears in public certificate logs. The listener stays private. Funnel must be off.',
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
  help: 'Use a private HTTPS address with a certificate your phone trusts. Forward the original Host header to the operator listener.',
  fields: [{ name: OPERATOR_URL_KEY, label: 'Private HTTPS address', kind: 'text', required: true }],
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
      return [`Your phone needs terminal approval. Run cardea approve ${pending.id}.`];
    }
    if (!service) throw new Error('Operator address setup is unavailable.');
    return (await service.set(home, input, { via: 'cli' })).lines;
  } catch (error) {
    return [
      `Your phone was not set up. ${error instanceof Error ? error.message : String(error)} Retry with cardea operator-address set --provider ${provider}${provider === 'own_url' ? ' --url <address>' : ''}.`,
    ];
  }
}
