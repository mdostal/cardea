// Where the published agent of one receptionist is kept: one row of its own database's `meta` table, so no
// migration is needed. The row holds provider ids and the number only; never a key.
import type { PublishedAgent } from '../contracts/phone-agent.js';
import type { Store } from '../store/sqlite.js';

export const PUBLISHED_AGENT_KEY = 'phone_agent.published';

export interface PublishedRecord {
  /** The adapter that published it, for example `phone_agent.<provider>`. */
  readonly adapterId: string;
  readonly agent: PublishedAgent;
  /** The number it answers, when attached. */
  readonly number?: string;
  /** ISO time it was last published. */
  readonly publishedAt: string;
  /** The hash of the spec sent last, so a change in public facts is seen. */
  readonly specHash: string;
}

const isStrings = (value: unknown): value is Record<string, string> =>
  typeof value === 'object' &&
  value !== null &&
  !Array.isArray(value) &&
  Object.values(value).every((v) => typeof v === 'string');

function parse(value: string): PublishedRecord | undefined {
  try {
    const raw = JSON.parse(value) as Record<string, unknown>;
    const agent = raw.agent as Record<string, unknown> | undefined;
    if (
      typeof raw.adapterId !== 'string' ||
      typeof raw.publishedAt !== 'string' ||
      typeof raw.specHash !== 'string' ||
      typeof agent?.agentId !== 'string' ||
      !isStrings(agent.parts) ||
      (raw.number !== undefined && typeof raw.number !== 'string')
    )
      return undefined;
    return {
      adapterId: raw.adapterId,
      agent: { agentId: agent.agentId, parts: { ...agent.parts } },
      ...(typeof raw.number === 'string' ? { number: raw.number } : {}),
      publishedAt: raw.publishedAt,
      specHash: raw.specHash,
    };
  } catch {
    return undefined;
  }
}

export async function readPublished(store: Store): Promise<PublishedRecord | undefined> {
  const row = await store.get<{ value: string }>('select value from meta where key = ?', [PUBLISHED_AGENT_KEY]);
  return row === undefined ? undefined : parse(row.value);
}

export async function writePublished(store: Store, record: PublishedRecord): Promise<void> {
  await store.run(
    'insert into meta (key, value) values (?, ?) on conflict (key) do update set value = excluded.value',
    [PUBLISHED_AGENT_KEY, JSON.stringify(record)],
  );
}

export async function clearPublished(store: Store): Promise<void> {
  await store.run('delete from meta where key = ?', [PUBLISHED_AGENT_KEY]);
}
