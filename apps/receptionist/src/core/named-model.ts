// A second model of a receptionist by name: the deep thinker (`brain.model`, PANT-3537) and the call judge
// (`judge.model`, PANT-3286). A model of the receptionist's own llm adapter shares its key and endpoint; a
// model of another company is built by that company's adapter with its own stored key.
import type { AdapterDescriptor, LlmAdapter } from '@cardea/conversation';
import type { NamedModel } from '../adapters/llm/deep.js';
import type { Slug } from '../store/slug.js';
import type { AdapterMechanism } from './main.js';

export async function openNamedModel(
  from: { runtime: Pick<ReturnType<AdapterMechanism['open']>, 'access'>; registry: AdapterMechanism['registry'] },
  slug: Slug,
  named: NamedModel,
  /** The receptionist's own model, opened only when it is needed. */
  own: () => Promise<LlmAdapter | undefined>,
  ownAdapter: string | undefined,
): Promise<LlmAdapter | undefined> {
  if (named.adapter === ownAdapter) return (await own())?.withModel?.(named.model);
  const descriptor = from.registry.get(named.adapter) as AdapterDescriptor<string> | undefined;
  if (descriptor?.capability !== 'llm') return undefined;
  const settings = descriptor.settingsSchema.safeParse({ model: named.model });
  if (!settings.success) return undefined;
  return (await descriptor.create(await from.runtime.access.scopeFor(slug, descriptor), settings.data)) as LlmAdapter;
}
