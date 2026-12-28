// The `memory.mnemosyne` descriptor (D58, M6-08): one Mnemosyne space per install, per-receptionist
// key limited to its knowledge levels, wizard discovery & space setup, and doctor queue/health check.
import type { AdapterDescriptor, DoctorFinding, ScopeStorage, WizardStep } from '@cardea/conversation';
import { z } from 'zod';
import {
  createMnemosyneMemoryAdapter,
  type MnemosyneAuditEvent,
  type MnemosyneMemoryInstance,
  readMnemosyneQueueStats,
} from './adapter.js';
import {
  createMnemosyneHttpClient,
  type FetchLike,
  MNEMOSYNE_DEFAULT_TIMEOUT_MS,
  MNEMOSYNE_DEFAULT_URL,
  type MnemosyneClient,
  probeMnemosyne,
} from './client.js';

import type { ScamReader } from './layers.js';

export const MEMORY_MNEMOSYNE_ID = 'memory.mnemosyne';

export const MnemosyneMemorySettingsSchema = z.strictObject({
  base_url: z.string().url().optional(),
  space_id: z.string().min(1).max(128).optional(),
  levels: z.array(z.string().min(1).max(64)).max(32).optional(),
  timeout_ms: z.number().int().min(100).max(60_000).optional(),
});

export type MnemosyneMemorySettings = z.infer<typeof MnemosyneMemorySettingsSchema>;

export interface MemoryMnemosyneDescriptorOptions {
  readonly scamReader?: (spaceId: string, scopeId: string) => ScamReader | undefined;
  /** Overrides how the Mnemosyne client connects (used by in-memory tests). */
  readonly createClient?: (opts: {
    baseUrl: string;
    spaceId: string;
    apiKey: string;
    scopeId: string;
    levels: readonly string[];
    timeoutMs: number;
  }) => MnemosyneClient | Promise<MnemosyneClient>;
  /** Custom fetch for health probes (used by tests). */
  readonly fetchFn?: FetchLike;
  /** Optional audit sink for outage / queue-drop events. */
  readonly onAudit?: (event: MnemosyneAuditEvent) => void;
  /** Optional storage reader for doctor to inspect persisted queue & dropped counts. */
  readonly doctorStorage?: () => ScopeStorage | undefined;
  /** Optional base URL for doctor health check. */
  readonly doctorBaseUrl?: () => string | undefined;
}

const MNEMOSYNE_STEP: WizardStep = {
  id: 'mnemosyne',
  title: 'Mnemosyne memory',
  help: [
    'Connects this receptionist to your local Mnemosyne server (one space per install, with a key per receptionist limited to its knowledge levels).',
    'Leave the URL at the default (http://127.0.0.1:8477) when Mnemosyne runs on this machine. The space key is stored in Cardea’s secret store.',
  ].join('\n'),
  fields: [
    { name: 'base_url', label: 'Mnemosyne URL', kind: 'text', required: false },
    { name: 'space_id', label: 'Install space ID', kind: 'text', required: false },
    { name: 'SPACE_KEY', label: 'Receptionist space key', kind: 'secret', required: true },
  ],
  check(answers) {
    const rawUrl = answers.base_url;
    if (typeof rawUrl === 'string' && rawUrl.trim().length > 0) {
      try {
        const parsed = new URL(rawUrl.trim());
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
          return 'Mnemosyne URL must use http:// or https://.';
        }
      } catch {
        return 'Enter a valid Mnemosyne URL (for example http://127.0.0.1:8477).';
      }
    }
    return undefined;
  },
};

/** Builds the `memory.mnemosyne` adapter descriptor. */
export function createMemoryMnemosyneDescriptor(
  opts: MemoryMnemosyneDescriptorOptions = {},
): AdapterDescriptor<'memory'> {
  const descriptor: AdapterDescriptor<'memory'> = {
    descriptorVersion: 1,
    id: MEMORY_MNEMOSYNE_ID,
    capability: 'memory',
    title: 'Mnemosyne',
    summary: 'Uses a local Mnemosyne install space with per-receptionist keys scoped to knowledge levels.',
    firstParty: true,
    needsStorage: true,
    settingsVersion: 1,
    settingsSchema: MnemosyneMemorySettingsSchema,
    secrets: [
      {
        name: 'SPACE_KEY',
        purpose: 'Per-receptionist bearer key for the install’s Mnemosyne space (limited to its knowledge levels).',
        required: true,
      },
    ],
    wizardSteps: [MNEMOSYNE_STEP],
    doctor: async () => {
      const findings: DoctorFinding[] = [];
      const stats = await readMnemosyneQueueStats(opts.doctorStorage?.());
      findings.push({
        level: stats.dropped > 0 ? 'warn' : stats.queued > 0 ? 'warn' : 'ok',
        message: `${MEMORY_MNEMOSYNE_ID} write queue: ${stats.queued} queued, ${stats.dropped} dropped.`,
      });
      const url = opts.doctorBaseUrl?.();
      if (url !== undefined) {
        const up = await probeMnemosyne(url, { ...(opts.fetchFn !== undefined ? { fetchFn: opts.fetchFn } : {}) });
        findings.push({
          level: up ? 'ok' : 'warn',
          message: up
            ? `${MEMORY_MNEMOSYNE_ID} server is reachable.`
            : `${MEMORY_MNEMOSYNE_ID} server is not answering; writes will queue in cardea.db until it returns.`,
        });
      }
      return findings;
    },
    create: async (scope, rawSettings): Promise<MnemosyneMemoryInstance> => {
      const settings = MnemosyneMemorySettingsSchema.parse(rawSettings ?? {});
      const baseUrl = settings.base_url ?? MNEMOSYNE_DEFAULT_URL;
      const spaceId = settings.space_id ?? 'default';
      const levels = settings.levels ?? ['company', `receptionist:${scope.id}`];
      const timeoutMs = settings.timeout_ms ?? MNEMOSYNE_DEFAULT_TIMEOUT_MS;
      const secret = await scope.secrets.get('SPACE_KEY');
      const apiKey = secret?.reveal() ?? '';

      const client = opts.createClient
        ? await opts.createClient({ baseUrl, spaceId, apiKey, scopeId: scope.id, levels, timeoutMs })
        : createMnemosyneHttpClient({
            baseUrl,
            spaceId,
            apiKey,
            timeoutMs,
            ...(opts.fetchFn !== undefined ? { fetchFn: opts.fetchFn } : {}),
          });

      const instance = createMnemosyneMemoryAdapter({
        scopeId: scope.id,
        client,
        spaceId,
        scamReader: opts.scamReader?.(spaceId, scope.id),
        defaultLevel: `receptionist:${scope.id}`,
        storage: scope.storage,
        onAudit: opts.onAudit,
      });
      await instance.flushQueue();
      return instance;
    },
  };
  return Object.freeze(descriptor);
}

/** The shipped `memory.mnemosyne` adapter descriptor. */
export const memoryMnemosyne: AdapterDescriptor<'memory'> = createMemoryMnemosyneDescriptor();
