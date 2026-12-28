// HTTP client for Mnemosyne's install-space memory API (D58, M6-08).
//
// Each install owns one space; each receptionist authenticates with its own bearer key
// scoped to its allowed knowledge levels. No caller text or secrets are ever logged.
import type {
  ExportRecord,
  ForgetReport,
  KnowledgeEdge,
  KnowledgeKey,
  KnowledgeKeyKind,
  KnowledgeNode,
  KnowledgeNodeInput,
  MemoryEntry,
  MemoryProvenance,
  MemoryScopeKind,
  MemoryVisibility,
  RecallPassage,
  SearchHit,
} from '@cardea/conversation';

export const MNEMOSYNE_DEFAULT_URL = 'http://127.0.0.1:8477';
export const MNEMOSYNE_DEFAULT_TIMEOUT_MS = 2_000;

export interface MnemosyneRecordPayload {
  readonly scope: MemoryScopeKind;
  readonly contactId?: string;
  readonly key: string;
  readonly value: unknown;
  readonly visibility: MemoryVisibility;
  readonly provenance: MemoryProvenance;
  readonly sourceReceptionistId?: string;
  readonly level?: string;
}

export interface MnemosyneConversationPayload {
  readonly contactId: string;
  readonly conversationId: string;
  readonly day: string;
  readonly text: string;
  readonly spoken: string;
  readonly sourceReceptionistId?: string;
  readonly level?: string;
}

export interface MnemosyneForgetResponse extends ForgetReport {
  readonly layers?: Readonly<Record<string, number>>;
}

export interface MnemosyneClient {
  health(): Promise<boolean>;
  putRecord(payload: MnemosyneRecordPayload): Promise<void>;
  getRecord(params: {
    scope: MemoryScopeKind;
    contactId?: string;
    key: string;
    sourceReceptionistId?: string;
  }): Promise<MemoryEntry | undefined>;
  putConversation(payload: MnemosyneConversationPayload): Promise<void>;
  recall(params: {
    contactId: string;
    query: string;
    limit?: number;
    excludeConversation?: string;
    sourceReceptionistId?: string;
  }): Promise<readonly RecallPassage[]>;
  removeConversation(conversationId: string): Promise<boolean>;
  forget(contactId: string): Promise<MnemosyneForgetResponse>;
  upsertNode(node: KnowledgeNodeInput & { provenance: MemoryProvenance; level?: string }): Promise<KnowledgeNode>;
  getNode(id: string): Promise<KnowledgeNode | undefined>;
  removeNode(id: string): Promise<boolean>;
  listNodes(opts?: { kind?: string; limit?: number; after?: string }): Promise<readonly KnowledgeNode[]>;
  setKeys(id: string, keys: readonly KnowledgeKey[]): Promise<void>;
  lookup(kind: KnowledgeKeyKind, value: string): Promise<readonly KnowledgeNode[]>;
  link(edge: KnowledgeEdge): Promise<void>;
  unlink(from: string, to: string, rel: string): Promise<boolean>;
  neighbours(id: string, opts?: { rel?: string; depth?: 1 | 2 | 3; at?: string }): Promise<readonly KnowledgeNode[]>;
  searchNodes(query: string, opts?: { kinds?: readonly string[]; limit?: number }): Promise<readonly SearchHit[]>;
  exportAll(): Promise<readonly ExportRecord[]>;
  close(): Promise<void>;
}

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export interface MnemosyneHttpClientOptions {
  readonly baseUrl: string;
  readonly spaceId: string;
  readonly apiKey: string;
  readonly timeoutMs?: number;
  readonly fetchFn?: FetchLike;
}

export class MnemosyneHttpError extends Error {
  readonly status: number;
  constructor(status: number, path: string) {
    super(`Mnemosyne request failed (${status}) on ${path}`);
    this.name = 'MnemosyneHttpError';
    this.status = status;
  }
}

/** Probes whether a Mnemosyne server is running at `baseUrl` via `/health`. */
export async function probeMnemosyne(
  baseUrl: string = MNEMOSYNE_DEFAULT_URL,
  opts: { timeoutMs?: number; fetchFn?: FetchLike } = {},
): Promise<boolean> {
  const fetchFn = opts.fetchFn ?? globalThis.fetch;
  const timeoutMs = opts.timeoutMs ?? 500;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const cleanBase = baseUrl.replace(/\/+$/, '');
    const res = await fetchFn(`${cleanBase}/health`, {
      method: 'GET',
      signal: controller.signal,
    });
    return res.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Probes whether the Mnemosyne server at `baseUrl` has install spaces, which this adapter needs for
 * every call (PANT-2794). A server that answers `/health` is not enough: Mnemosyne without spaces
 * may require authentication even for unknown paths. Only trust a successful response or a key
 * challenge when the server distinguishes an unknown route from the spaces route.
 */
export async function probeMnemosyneSpaces(
  baseUrl: string = MNEMOSYNE_DEFAULT_URL,
  opts: { timeoutMs?: number; fetchFn?: FetchLike } = {},
): Promise<boolean> {
  if (!(await probeMnemosyne(baseUrl, opts))) return false;
  const fetchFn = opts.fetchFn ?? globalThis.fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 500);
  try {
    const base = baseUrl.replace(/\/+$/, '');
    const request = { method: 'GET', signal: controller.signal, redirect: 'error' } as const;
    const res = await fetchFn(`${base}/v1/spaces`, request);
    if (!res.ok && res.status !== 401 && res.status !== 403) return false;
    const missing = await fetchFn(`${base}/v1/cardea-probe-missing`, request);
    return missing.status === 404;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Whether the setup wizard may offer `memory.mnemosyne` on this machine: a Mnemosyne server with
 * install spaces answers at `CARDEA_MNEMOSYNE_URL`, else the default address. Under `CARDEA_TEST=1`
 * nothing is probed unless a test names the server with `CARDEA_MNEMOSYNE_URL`.
 * `CARDEA_MNEMOSYNE_PROBE_TIMEOUT_MS` overrides the probe's 500 ms deadline, for a slow host
 * (PANT-3260); an explicit `opts.timeoutMs` wins over it.
 */
export async function mnemosyneSpacesHere(
  env: NodeJS.ProcessEnv = process.env,
  opts: { timeoutMs?: number; fetchFn?: FetchLike } = {},
): Promise<boolean> {
  const url = env.CARDEA_MNEMOSYNE_URL;
  if (env.CARDEA_TEST === '1' && (url === undefined || url === '')) return false;
  const fromEnv = Number(env.CARDEA_MNEMOSYNE_PROBE_TIMEOUT_MS);
  const timeoutMs = opts.timeoutMs ?? (Number.isFinite(fromEnv) && fromEnv > 0 ? fromEnv : undefined);
  return probeMnemosyneSpaces(url === undefined || url === '' ? MNEMOSYNE_DEFAULT_URL : url, {
    ...opts,
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  });
}

/** Creates an HTTP client bound to one install's Mnemosyne space and one receptionist's key. */
export function createMnemosyneHttpClient(opts: MnemosyneHttpClientOptions): MnemosyneClient {
  const baseUrl = opts.baseUrl.replace(/\/+$/, '');
  const spacePath = `/v1/spaces/${encodeURIComponent(opts.spaceId)}`;
  const timeoutMs = opts.timeoutMs ?? MNEMOSYNE_DEFAULT_TIMEOUT_MS;
  const fetchFn = opts.fetchFn ?? globalThis.fetch;

  async function request<T>(method: string, subPath: string, body?: unknown): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const url = `${baseUrl}${spacePath}${subPath}`;
    try {
      const res = await fetchFn(url, {
        method,
        headers: {
          authorization: `Bearer ${opts.apiKey}`,
          ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        signal: controller.signal,
      });
      if (res.status === 404) {
        return undefined as T;
      }
      if (!res.ok) {
        throw new MnemosyneHttpError(res.status, subPath);
      }
      if (res.status === 204) {
        return undefined as T;
      }
      return (await res.json()) as T;
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    health: () => probeMnemosyne(baseUrl, { timeoutMs, fetchFn }),
    putRecord: async (payload) => {
      await request<void>('PUT', '/records', payload);
    },
    getRecord: async (params) => {
      const res = await request<{ entry?: MemoryEntry }>('POST', '/records/get', params);
      return res?.entry;
    },
    putConversation: async (payload) => {
      await request<void>('PUT', '/conversations', payload);
    },
    recall: async (params) => {
      const res = await request<{ passages?: readonly RecallPassage[] }>('POST', '/conversations/recall', params);
      return res?.passages ?? [];
    },
    removeConversation: async (conversationId) => {
      const res = await request<{ removed?: boolean }>(
        'DELETE',
        `/conversations/${encodeURIComponent(conversationId)}`,
      );
      return res?.removed === true;
    },
    forget: async (contactId) => {
      const res = await request<MnemosyneForgetResponse>('POST', '/forget', { contactId });
      return (
        res ?? {
          contactId,
          nodesRemoved: 0,
          keysRemoved: 0,
          edgesRemoved: 0,
          recordsRemoved: 0,
          conversationsRemoved: 0,
        }
      );
    },
    upsertNode: async (node) => {
      const res = await request<{ node: KnowledgeNode }>('PUT', '/graph/nodes', node);
      return res.node;
    },
    getNode: async (id) => {
      const res = await request<{ node?: KnowledgeNode }>('GET', `/graph/nodes/${encodeURIComponent(id)}`);
      return res?.node;
    },
    removeNode: async (id) => {
      const res = await request<{ removed?: boolean }>('DELETE', `/graph/nodes/${encodeURIComponent(id)}`);
      return res?.removed === true;
    },
    listNodes: async (listOpts) => {
      const res = await request<{ nodes?: readonly KnowledgeNode[] }>('POST', '/graph/nodes/list', listOpts ?? {});
      return res?.nodes ?? [];
    },
    setKeys: async (id, keys) => {
      await request<void>('PUT', `/graph/nodes/${encodeURIComponent(id)}/keys`, { keys });
    },
    lookup: async (kind, value) => {
      const res = await request<{ nodes?: readonly KnowledgeNode[] }>('POST', '/graph/lookup', { kind, value });
      return res?.nodes ?? [];
    },
    link: async (edge) => {
      await request<void>('POST', '/graph/edges', edge);
    },
    unlink: async (from, to, rel) => {
      const res = await request<{ removed?: boolean }>('DELETE', '/graph/edges', { from, to, rel });
      return res?.removed === true;
    },
    neighbours: async (id, nOpts) => {
      const res = await request<{ nodes?: readonly KnowledgeNode[] }>(
        'POST',
        `/graph/nodes/${encodeURIComponent(id)}/neighbours`,
        nOpts ?? {},
      );
      return res?.nodes ?? [];
    },
    searchNodes: async (query, sOpts) => {
      const res = await request<{ hits?: readonly SearchHit[] }>('POST', '/graph/search', {
        query,
        ...(sOpts ?? {}),
      });
      return res?.hits ?? [];
    },
    exportAll: async () => {
      const res = await request<{ records?: readonly ExportRecord[] }>('GET', '/export');
      return res?.records ?? [];
    },
    close: async () => {},
  };
}
