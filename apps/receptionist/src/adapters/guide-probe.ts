// The live key check of an adapter's guide (PANT-3360): one read-only request to the provider, its
// answer put in plain words with the guide step to do again. Nothing is bought, changed or stored.
import type { GuideCheckResult } from '@cardea/conversation';

/** What one live check asks of the provider: a read-only request, and the step to redo when the key is refused. */
export interface KeyProbe {
  provider: string;
  url: string;
  method?: 'GET' | 'POST';
  headers?: Record<string, string>;
  body?: string;
  /** The step of the guide that shows the key, to do again when the provider refuses it. */
  redo: number;
  /** For a provider that answers 200 to a refused key (Slack, Telegram): reads the body and says why. */
  refused?(body: unknown): string | undefined;
}

/** Basic authorization for a probe. */
export const basic = (user: string, password: string): string =>
  `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`;

/** Runs one probe and puts the provider's answer in plain words. */
export async function probeKey(probe: KeyProbe, fetch: typeof globalThis.fetch): Promise<GuideCheckResult> {
  const response = await fetch(probe.url, {
    method: probe.method ?? 'GET',
    headers: { accept: 'application/json', ...probe.headers },
    ...(probe.body === undefined ? {} : { body: probe.body }),
  });
  if (response.status === 401 || response.status === 403)
    return {
      ok: false,
      reason: `${probe.provider} did not accept these values (it answered ${response.status}). A value may be cut short, swapped with another, or from another account.`,
      redo: probe.redo,
    };
  if (response.status === 404)
    return {
      ok: false,
      reason: `${probe.provider} found no account for these values (it answered 404). The account ID may be wrong.`,
      redo: probe.redo,
    };
  if (!response.ok)
    return {
      ok: false,
      reason: `${probe.provider} answered ${response.status}, so the key could not be checked now. Try again in a minute.`,
      redo: 0,
    };
  if (probe.refused !== undefined) {
    const why = probe.refused(await response.json().catch(() => undefined));
    if (why !== undefined)
      return { ok: false, reason: `${probe.provider} did not accept the key: ${why}.`, redo: probe.redo };
  }
  return { ok: true, detail: `${probe.provider} accepted the key.` };
}
