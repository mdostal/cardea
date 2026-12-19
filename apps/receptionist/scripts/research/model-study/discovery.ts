// Finding new models (PANT-2911): a run lists the gateway's models and keeps the ones nobody has tested yet that belong
// to a family already in the study (`google/gemini`, `anthropic/claude`, ...). Those join the next run's list.
// Pure: the catalog comes in as data, so a test needs no network.
import type { CatalogModel } from './aggregate.js';
import type { LlmEntry } from './types.js';

/** A model name that is not a language model to talk to, whatever the catalog calls its type. */
const NOT_A_CHAT_MODEL =
  /embed|image|video|tts|stt|speech|voice|transcri|realtime|live|rerank|moderation|guard|vision|audio/i;

/** The family of a gateway id: its owner and the first word of its name, `google/gemini` for `google/gemini-3.9-flash`. */
export function familyOf(gatewayId: string): string {
  const [owner = '', name = ''] = gatewayId.split('/');
  return `${owner}/${/^[a-z]+/i.exec(name)?.[0].toLowerCase() ?? name}`;
}

/** The gateway's id for an entry, whatever route it is tested on. */
export function gatewayIdOf(entry: LlmEntry, nativeOwner: Readonly<Record<string, string>>): string {
  return `${entry.vendor ?? nativeOwner[entry.route] ?? entry.route}/${entry.id}`;
}

export interface Discovery {
  /** Gateway ids of models in a known family that no run has tested, oldest release first. */
  fresh: string[];
  /** The families the list is made of. */
  families: string[];
}

/**
 * The models of the catalog to add: language models, not retired, whose family is among `known`'s and which are not
 * themselves in `known`. `known` is every gateway id the study has tested or already queued.
 */
export function discover(catalog: readonly CatalogModel[], known: Iterable<string>, now: Date = new Date()): Discovery {
  const have = new Set(known);
  const families = [...new Set([...have].map(familyOf))].sort();
  const wanted = new Set(families);
  const fresh = catalog
    .filter((model) => model.type === undefined || model.type === 'language')
    .filter((model) => !have.has(model.id) && wanted.has(familyOf(model.id)))
    .filter((model) => !NOT_A_CHAT_MODEL.test(model.id))
    .filter((model) => model.deprecated_at === undefined || model.deprecated_at > now.getTime())
    .sort((a, b) => (a.released ?? 0) - (b.released ?? 0) || a.id.localeCompare(b.id))
    .map((model) => model.id);
  return { fresh, families };
}

/**
 * The entry that tests a gateway id: on the provider's own API when the product calls that provider (the numbers then
 * are the ones an operator gets), through the gateway otherwise.
 */
export function entryForGatewayId(gatewayId: string, native: Readonly<Record<string, LlmEntry['route']>>): LlmEntry {
  const [owner = '', id = ''] = gatewayId.split('/');
  const route = native[owner];
  return route === undefined ? { id, route: 'gateway', vendor: owner } : { id, route };
}

/** The list a run tests: the defaults, the models the last run queued, and any the operator names, each once. */
export function mergeList(...lists: readonly (readonly LlmEntry[])[]): LlmEntry[] {
  const seen = new Set<string>();
  const out: LlmEntry[] = [];
  for (const entry of lists.flat()) {
    const key = `${entry.route}:${entry.vendor ?? ''}:${entry.id}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push(entry);
    }
  }
  return out;
}
