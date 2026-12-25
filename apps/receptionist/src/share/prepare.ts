// The lessons one receptionist could share (s23-restate, docs/plan.md sections 2 and 3.3 of
// cardea-s23-improve-for-others). For one receptionist (D10) it reads the candidates, the screening questions and
// `improve.budget_cents` from its own database, builds the install's private index and the scan rules, and runs
// `restateCandidates` with the restater it is given. It only reads: lessons are worked out on demand and stored
// nowhere.
import { version } from '../core/version.js';
import { DEFAULT_QUESTIONS } from '../screening/config.js';
import { RULES_VERSION } from '../screening/rules-text.js';
import { improveOf } from '../settings/improve.js';
import type { ScreeningSettingsDocument } from '../settings/screening-source.js';
import { readSettings } from '../settings/service.js';
import type { ReceptionistStore } from '../store/receptionist-store.js';
import type { HomePath } from '../store/slug.js';
import { readCandidates } from './candidate-source.js';
import { buildInstallIndex } from './install-index.js';
import { candidateFrom, type RestateResult, type Restater, restateCandidates } from './restate.js';
import { loadScanRules } from './rule-table.js';

/** The wording of each screening question by id, in the receptionist's order; the defaults when none are stored. */
function questionsOf(document: ScreeningSettingsDocument): Record<string, string> {
  const stored = document.response_rules?.screening?.questions;
  const list = Array.isArray(stored) ? (stored as unknown[]) : DEFAULT_QUESTIONS;
  const questions: Record<string, string> = {};
  for (const item of list) {
    const { id, ask } = (item ?? {}) as { id?: unknown; ask?: unknown };
    if (typeof id === 'string' && typeof ask === 'string') questions[id] = ask;
  }
  return questions;
}

/**
 * The lessons the receptionist of `store` could share, checked against the install at `home`. Writes nothing. A
 * candidate whose version or call is in `skip` (already in a share) is not restated, so nothing is spent on it again.
 */
export async function prepareLessons(
  home: HomePath,
  store: ReceptionistStore,
  restater: Restater,
  skip: ReadonlySet<string> = new Set(),
): Promise<RestateResult> {
  const candidates = (await readCandidates(store)).candidates.filter((c) => !skip.has(candidateFrom(c)));
  const document = (await readSettings(store)).document as ScreeningSettingsDocument;
  return restateCandidates(restater, candidates, {
    check: { scanRules: loadScanRules(), privateIndex: await buildInstallIndex(home) },
    budgetCents: improveOf(document).budget_cents,
    cardeaVersion: version,
    rulesVersion: RULES_VERSION,
    questions: questionsOf(document),
  });
}
