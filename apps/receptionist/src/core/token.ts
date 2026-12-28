// Rotating tokens (f3-token-cmds, B3.11; f6b-scopes-tokens, B6b.27): the core function behind `token.rotate`.
import type { HomePath } from '../home/resolve.js';
import { rotateScopedToken, type TokenScopeName } from '../home/token.js';
import { TOKEN_ROTATED } from '../log/audit.js';
import { openSystemStore } from '../store/system-store.js';
import { isInitialised, notInitialised } from './init.js';

/**
 * Writes a new token for `scope` (`operator`, `read`, or `mcp`) to `<home>/secrets.env` (and
 * `<home>/tokens.json` for non-operator scopes) and a `token_rotated` row to `system_audit`,
 * returning the new token's id, never the token. The registry is opened first, so a home that is
 * not an instance changes nothing. A running service reads the files again on its next request, so
 * the old token stops working without a restart (B3.22, B6b.27).
 */
export async function rotateOperatorToken(
  home: HomePath,
  scope: TokenScopeName = 'operator',
): Promise<{ tokenId: string }> {
  if (!isInitialised(home)) throw new Error(notInitialised(home));
  const registry = await openSystemStore(home);
  try {
    const { tokenId } = rotateScopedToken(home, scope);
    await registry.recordInstallAudit(TOKEN_ROTATED);
    return { tokenId };
  } finally {
    await registry.close();
  }
}
