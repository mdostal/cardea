// The install-level tunnel setting, `tunnel: { provider }` beside `public_base_url` in the install
// document. f5-settings-model owns that document, its store and its audit rows (install_setting_changed,
// no values); until it is on dev the tunnel code reaches it only through InstallSettingsPort below.

import { z } from 'zod';
import { TUNNEL_PROVIDER_IDS } from './port.js';

const ALLOWED = TUNNEL_PROVIDER_IDS.join(', ');

export const TunnelSettingSchema = z.strictObject({
  provider: z.enum(TUNNEL_PROVIDER_IDS, { error: () => `tunnel.provider must be one of: ${ALLOWED}` }),
});
export type TunnelSetting = z.infer<typeof TunnelSettingSchema>;

/** Parses the `tunnel` block; throws an Error naming the allowed providers and never echoing the value. */
export function parseTunnelSetting(value: unknown): TunnelSetting {
  const result = TunnelSettingSchema.safeParse(value);
  if (!result.success) {
    throw new Error(`Invalid tunnel setting: ${result.error.issues.map((issue) => issue.message).join('; ')}`);
  }
  return result.data;
}

export type InstallTunnelKey = 'public_base_url' | 'tunnel.provider';

/**
 * The slice of the install settings service (f5-settings-model, `settings/install.ts`) the tunnel uses.
 * `set` validates the value and writes one install_setting_changed audit row that names the key, never
 * the value.
 */
export interface InstallSettingsPort {
  read(): { public_base_url?: string; tunnel?: TunnelSetting };
  set(key: InstallTunnelKey, value: string): void;
}
