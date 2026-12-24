// Writes the model of the whole install: the choice in the install settings, its key in the `_install` secrets.
// A settings write, so it lives here and not with the setup chat, which only reads the choice.
import { INSTALL_SCOPE, secretKey } from '@cardea/conversation';
import { createLocalSecretBackend } from '../adapters/secrets-local.js';
import type { HomePath } from '../home/resolve.js';
import { type InstallModel, SETUP_MODEL_KEY } from '../setup-chat/model.js';
import { openSystemStore } from '../store/system-store.js';

/**
 * Stores the choice and, when one was typed, the key. Called by the terminal command and by the browser's own
 * route for a signed-in person (D110); no operation reaches it.
 */
export async function saveInstallModel(
  home: HomePath,
  choice: InstallModel,
  secrets: ReadonlyMap<string, string>,
  surface: 'cli' | 'api' = 'cli',
): Promise<void> {
  const backend = createLocalSecretBackend({ home, env: {} });
  for (const [name, value] of secrets) await backend.write(secretKey(INSTALL_SCOPE, choice.adapter, name), value);
  const store = await openSystemStore(home);
  try {
    await store.setInstallSetting(SETUP_MODEL_KEY, JSON.stringify(choice), { surface });
  } finally {
    await store.close();
  }
}
