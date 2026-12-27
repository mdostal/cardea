import { CHARACTER_IMAGE_MAX_BYTES } from '../../character/format.js';
import { isPublicHttps, publicGet, publicSend } from '../../net/public-get.js';

/** Where Flayr answers; the `flayr.base_url` install setting points it elsewhere, for a stand-in (S20). */
export const DEFAULT_FLAYR_BASE_URL = 'https://flayr.social';
const charactersPath = '/api/v2/characters';
const refused = () => new Error('Flayr read failed. Check the key and character access.');

/** Flayr answered 402 or 429: the account has no export quota (a free plan). Asked once, never retried. */
export class FlayrCannotExportError extends Error {
  override name = 'FlayrCannotExportError';
  constructor() {
    super('Flayr says this account cannot export characters yet');
  }
}

export const flayrTransport = {
  // Redirects are never followed, including redirects from the authenticated API.
  async get(url: URL, headers: Record<string, string>, limit: number): Promise<Buffer> {
    const answer = await publicGet(url, headers, limit).catch(() => undefined);
    if (answer?.status === 402 || answer?.status === 429) throw new FlayrCannotExportError();
    if (answer?.status !== 200) throw refused();
    return answer.body;
  },
  // A POST or DELETE of the device link (S20): the status and body come back whatever the status.
  async send(
    url: URL,
    request: { method: 'POST' | 'DELETE'; headers: Record<string, string>; body?: string },
    limit: number,
  ): Promise<{ status: number; body: Buffer }> {
    return publicSend(url, request, limit);
  },
};

/** `base` is the `flayr.base_url` install setting, Flayr itself unless a stand-in was set. */
export async function readFlayr(key: string, path: string, base = DEFAULT_FLAYR_BASE_URL): Promise<unknown> {
  try {
    const bytes = await flayrTransport.get(
      new URL(base + charactersPath + path),
      { Authorization: `Bearer ${key}` },
      2 * 1024 * 1024,
    );
    const body = bytes.toString('utf8');
    if (body.includes(key)) throw refused();
    return JSON.parse(body);
  } catch (error) {
    if (error instanceof FlayrCannotExportError) throw error;
    throw refused();
  }
}

/**
 * What `key` may do on Flayr, from its `GET /api/v2/whoami` (PANT-3536): the expanded scopes, or undefined when
 * Flayr did not say. Never throws; the answer never holds the key.
 */
export async function flayrKeyScopes(key: string, base = DEFAULT_FLAYR_BASE_URL): Promise<string[] | undefined> {
  try {
    const bytes = await flayrTransport.get(
      new URL(`${base}/api/v2/whoami`),
      { Authorization: `Bearer ${key}` },
      64 * 1024,
    );
    const body = bytes.toString('utf8');
    if (body.includes(key)) return undefined;
    const answer = JSON.parse(body) as { effectiveScopes?: unknown; scopes?: unknown };
    const scopes = Array.isArray(answer.effectiveScopes) ? answer.effectiveScopes : answer.scopes;
    if (!Array.isArray(scopes) || !scopes.every((one) => typeof one === 'string' && /^[a-z:_-]{1,64}$/.test(one)))
      return undefined;
    return scopes as string[];
  } catch {
    return undefined;
  }
}

export async function readAsset(raw: string, limit = CHARACTER_IMAGE_MAX_BYTES) {
  const url = new URL(raw);
  if (!isPublicHttps(url)) throw refused();
  return flayrTransport.get(url, {}, limit);
}
