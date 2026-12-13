// Rotating the operator token (f3-token-cmds, B3.11): the core function behind `token.rotate`.
import type { HomePath } from '../home/resolve.js';
import { rotateToken } from '../home/token.js';
import { TOKEN_ROTATED } from '../log/audit.js';
import { openSystemStore } from '../store/system-store.js';
import { isInitialised, notInitialised } from './init.js';

/**
 * Writes a new operator token to `<home>/secrets.env` and a `token_rotated` row to `system_audit`,
 * and returns the new token's id, never the token. The registry is opened first, so a home that is
 * not an instance changes nothing. A running service reads the file again on its next request, so
 * the old token stops working without a restart (B3.22).
 */
export async function rotateOperatorToken(home: HomePath): Promise<{ tokenId: string }> {
  if (!isInitialised(home)) throw new Error(notInitialised(home));
  const registry = await openSystemStore(home);
  try {
    const { tokenId } = rotateToken(home);
    await registry.recordInstallAudit(TOKEN_ROTATED);
    return { tokenId };
  } finally {
    await registry.close();
  }
}
