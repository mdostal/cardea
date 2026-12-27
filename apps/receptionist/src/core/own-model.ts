// The model one receptionist talks with, opened for a single question outside a call (PANT-3657: greeting ideas).
import type { LlmAdapter } from '@cardea/conversation';
import type { HomePath } from '../home/resolve.js';
import type { Slug } from '../store/slug.js';
import type { AdapterMechanism } from './main.js';

export interface OwnModel {
  llm: LlmAdapter;
  close(): Promise<void>;
}

/** Undefined when the receptionist has no model or it cannot be opened. */
export async function openOwnModel(
  mechanism: Pick<AdapterMechanism, 'open'>,
  home: HomePath,
  slug: Slug,
): Promise<OwnModel | undefined> {
  const runtime = mechanism.open(home);
  const resolved = await runtime.resolver.get(slug, 'llm').catch(() => undefined);
  if (resolved?.ok === true) return { llm: resolved.instance as LlmAdapter, close: () => runtime.close() };
  await runtime.close();
  return undefined;
}
