// Plain statement of what is erased and what is not (plan section 4.10, M5-11).
// Printed by both `receptionist.backup` and `receptionist.remove` and checked against
// `docs/receptionist-lifecycle.md` by `scripts/docs-check.mjs`.

export interface ErasureStatementInput {
  slug: string;
  providerRecordingsCount: number;
  /** Rows erased from the install contacts outbox; left out when not yet known (before the removal runs). */
  contactProposalsRemoved?: number;
  secretsPurged: readonly string[];
  secretsKept: readonly string[];
  hasExternalMemory?: boolean;
}

export interface ErasureStatement {
  erased: readonly string[];
  notErased: readonly string[];
  text: string;
}

/** Builds the plain-word statement of what removal erases and what it does not erase. */
export function buildErasureStatement(input: ErasureStatementInput): ErasureStatement {
  const erased = [
    `Database for ${input.slug} (knowledge, contacts, calls, transcripts, messages, settings)`,
    `Adapter files under receptionists/${input.slug}/`,
    'Route bindings in the instance registry',
    input.contactProposalsRemoved === undefined
      ? `Contact proposals ${input.slug} made, in the contacts outbox (install/memory.db), whatever their state`
      : `Contact proposals ${input.slug} made, in the contacts outbox (install/memory.db), whatever their state (${input.contactProposalsRemoved} erased)`,
  ];

  const recordingLine =
    input.providerRecordingsCount > 0
      ? `Recordings held by the carrier (${input.providerRecordingsCount} call(s) with provider recording IDs) — delete them in your carrier console.`
      : 'Recordings held by the carrier (0 recorded calls found) — any carrier-side copies must be deleted in your carrier console.';

  const secretsLine =
    input.secretsPurged.length > 0 && input.secretsKept.length === 0
      ? `Secrets purged (${input.secretsPurged.length}): ${input.secretsPurged.join(', ')}.`
      : input.secretsKept.length > 0
        ? `Secrets kept (${input.secretsKept.length}): ${input.secretsKept.join(', ')} (pass --purge-secrets to remove unshared secrets; shared secrets are always kept).`
        : 'Secrets in secrets.env (kept unless --purge-secrets is passed; shared secrets are always kept).';

  const notErased = [
    'Backups already made on disk',
    recordingLine,
    'Phone numbers rented from your carrier — they stay rented and billed until you release them in your carrier console',
    input.hasExternalMemory
      ? 'Data stored in an external memory system — erase it in that system directly'
      : 'Data in any external memory system',
    secretsLine,
    'Log files',
  ];

  const lines = [
    'What is erased:',
    ...erased.map((line) => `  - ${line}`),
    'What is NOT erased:',
    ...notErased.map((line) => `  - ${line}`),
  ];

  return {
    erased,
    notErased,
    text: lines.join('\n'),
  };
}
