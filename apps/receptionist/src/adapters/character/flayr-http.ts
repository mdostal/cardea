import { CHARACTER_IMAGE_MAX_BYTES } from '../../character/format.js';
import { isPublicHttps, publicGet } from '../../net/public-get.js';

const endpoint = 'https://flayr.social/api/v2/characters';
const refused = () => new Error('Flayr read failed. Check the key and character access.');

export const flayrTransport = {
  // Redirects are never followed, including redirects from the authenticated API.
  async get(url: URL, headers: Record<string, string>, limit: number): Promise<Buffer> {
    const answer = await publicGet(url, headers, limit).catch(() => undefined);
    if (answer?.status !== 200) throw refused();
    return answer.body;
  },
};

export async function readFlayr(key: string, path: string): Promise<unknown> {
  try {
    const bytes = await flayrTransport.get(
      new URL(endpoint + path),
      { Authorization: `Bearer ${key}` },
      2 * 1024 * 1024,
    );
    const body = bytes.toString('utf8');
    if (body.includes(key)) throw refused();
    return JSON.parse(body);
  } catch {
    throw refused();
  }
}

export async function readAsset(raw: string, limit = CHARACTER_IMAGE_MAX_BYTES) {
  const url = new URL(raw);
  if (!isPublicHttps(url)) throw refused();
  return flayrTransport.get(url, {}, limit);
}
