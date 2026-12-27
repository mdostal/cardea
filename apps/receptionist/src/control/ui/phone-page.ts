// The page another device opens (s12-phone-pairing, D92): the operator address's `/ui/`. Printed by `cardea ui pair`
// and shown by "Add a device" (PANT-3603).
import type { HomePath } from '../../home/resolve.js';
import type { OperationServices } from '../../operations/types.js';

/** The address a phone opens: the operator address's `/ui/`. */
export function phoneAddress(origin: string): string {
  return `${origin.replace(/\/+$/, '')}/ui/`;
}

/** The phone page of the operator address, or undefined when none is set or it cannot be read. */
export async function phonePage(
  home: HomePath,
  services: Pick<OperationServices, 'operatorAddress'>,
): Promise<string | undefined> {
  if (services.operatorAddress === undefined) return undefined;
  try {
    const view = await services.operatorAddress.get(home);
    return view.provider === 'none' || view.url === undefined ? undefined : phoneAddress(view.url);
  } catch {
    return undefined;
  }
}
