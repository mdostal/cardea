// The install's desk rule revisions in the registry database (`instance.db`) (S13.16, PANT-3239, D103).
// Revisions are append-only. A new one is written only for an approved proposal whose base revision is
// still the active one, in one transaction with the check, so two proposals made against the same
// revision cannot both apply: the second is stale. The revision number is the primary key, so even two
// processes racing past the check cannot both write it.
import { join } from 'node:path';
import { AssistantsError, checkAllowedIn } from '../assistants/store.js';
import type { HomePath } from '../home/resolve.js';
import { migrate } from '../store/migrate.js';
import { openStore, type Store } from '../store/sqlite.js';
import { INSTANCE_DB, REGISTRY_APPLICATION_ID, REGISTRY_MIGRATIONS } from '../store/system-store.js';
import { checkDeskTargets, type DeskRule, type DeskRules, deskRulesSchema } from './rules.js';

export interface ActiveDeskRules {
  /** 0 before any revision is approved. */
  revision: number;
  rules: DeskRule[];
  default: string | null;
  /** When the active revision was approved (ISO), or null. */
  approvedAt: string | null;
}

/** Why a proposal did not apply. `stale` and `invalid` are the `approval_rejected` reasons. */
export class DeskRulesError extends Error {
  constructor(
    readonly code: 'stale' | 'missing_default' | 'foreign_destination' | 'assistant_not_allowed',
    message: string,
  ) {
    super(message);
    this.name = 'DeskRulesError';
  }
}

async function withRegistry<T>(home: HomePath, fn: (store: Store) => Promise<T>): Promise<T> {
  const store = await openStore(join(home, INSTANCE_DB), { applicationId: REGISTRY_APPLICATION_ID });
  try {
    await migrate(store, REGISTRY_MIGRATIONS);
    return await fn(store);
  } finally {
    await store.close();
  }
}

async function active(store: Store): Promise<ActiveDeskRules> {
  const row = await store.get<{ revision: number; rules_json: string; created_at: number }>(
    'select revision, rules_json, created_at from desk_rule_revisions order by revision desc limit 1',
  );
  if (row === undefined) return { revision: 0, rules: [], default: null, approvedAt: null };
  const stored = deskRulesSchema.parse(JSON.parse(row.rules_json));
  return {
    revision: Number(row.revision),
    rules: stored.rules,
    default: stored.default,
    approvedAt: new Date(Number(row.created_at)).toISOString(),
  };
}

/** Every assistant a rule names must be one its destination's role allows (PANT-3337, D108). */
async function checkRuleAssistants(home: HomePath, store: Store, rules: DeskRules): Promise<void> {
  try {
    await checkAllowedIn(
      home,
      store,
      rules.rules.flatMap((rule) =>
        rule.assistant === undefined
          ? []
          : [{ role: rule.to, assistant: rule.assistant, what: `desk rule "${rule.id}"` }],
      ),
    );
  } catch (error) {
    if (error instanceof AssistantsError) throw new DeskRulesError('assistant_not_allowed', error.message);
    throw error;
  }
}

async function receptionistStates(store: Store): Promise<Map<string, string>> {
  const rows = await store.all<{ slug: string; state: string }>('select slug, state from receptionists');
  return new Map(rows.map((row) => [row.slug, row.state]));
}

/** The active revision of this install's desk rules. */
export function readDeskRules(home: HomePath): Promise<ActiveDeskRules> {
  return withRegistry(home, active);
}

/**
 * Checks a proposal against what is stored now: its base must be the active revision, every
 * destination and the default a receptionist of this install, and every assistant a rule names one its
 * destination allows. Throws DeskRulesError; writes nothing.
 */
export function checkDeskProposal(home: HomePath, baseRevision: number, rules: DeskRules): Promise<void> {
  return withRegistry(home, async (store) => {
    const current = await active(store);
    if (current.revision !== baseRevision) throw staleError(baseRevision, current.revision);
    const problem = checkDeskTargets(rules, await receptionistStates(store));
    if (problem !== undefined) throw new DeskRulesError(problem.code, problem.message);
    await checkRuleAssistants(home, store, rules);
  });
}

/**
 * Applies an approved proposal: rechecks the base revision and the destinations, then writes the next
 * revision, all in one transaction. Throws DeskRulesError, writing nothing, when either check fails.
 */
export function applyDeskRules(
  home: HomePath,
  input: { baseRevision: number; rules: DeskRules; approvalId: string },
  now: () => number = () => Date.now(),
): Promise<ActiveDeskRules> {
  const parsed = deskRulesSchema.parse(input.rules);
  return withRegistry(home, async (store) => {
    try {
      return await store.transaction(async (tx) => {
        const current = await active(tx);
        if (current.revision !== input.baseRevision) throw staleError(input.baseRevision, current.revision);
        const problem = checkDeskTargets(parsed, await receptionistStates(tx));
        if (problem !== undefined) throw new DeskRulesError(problem.code, problem.message);
        await checkRuleAssistants(home, tx, parsed);
        const revision = current.revision + 1;
        const at = now();
        await tx.run(
          'insert into desk_rule_revisions (revision, rules_json, approval_id, created_at) values (?, ?, ?, ?)',
          [revision, JSON.stringify(parsed), input.approvalId, at],
        );
        return { revision, rules: parsed.rules, default: parsed.default, approvedAt: new Date(at).toISOString() };
      });
    } catch (error) {
      // Another process wrote the same revision between our check and our insert.
      if (!(error instanceof DeskRulesError) && /UNIQUE|PRIMARY KEY/i.test(String(error))) {
        throw staleError(input.baseRevision, input.baseRevision + 1);
      }
      throw error;
    }
  });
}

function staleError(base: number, current: number): DeskRulesError {
  return new DeskRulesError(
    'stale',
    `This proposal was made against desk rules revision ${base}, but revision ${current} is active now; nothing changed. Propose again from revision ${current}.`,
  );
}
